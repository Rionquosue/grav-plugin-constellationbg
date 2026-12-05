// Cosmic background: a slowly turning 3D nebula of gas clouds and stars, drawn with the 2D canvas.
// Everything is placed from the seed, so the same seed always gives the same sky. Moving the pointer
// or a finger across it highlights the nearest constellation. Capped at 30 frames a second. The gas
// changes over minutes, so it is drawn at quarter resolution on its own canvas, which the browser
// scales up, and each redraw is spread over six frames so no single frame carries it. A still field
// of faint distant stars has its own canvas, drawn only when the size changes.
(() => {
  const FRAME_MS = 1000 / 30;
  const NEBULA_EVERY = 6;
  const NEBULA_SCALE = 0.25;
  const MAX_PIXELS = 2200000;
  const TILT = 1.05;
  const CAMERA = 2.2;
  const TURN = (2 * Math.PI) / 1800 * 0.8;
  const BREATHE_SECONDS = 240;
  const HIGHLIGHT_PX = 120;
  const POINTER_IDLE_MS = 2500;

  // Proto-star colours by spectral class, with how common each is here and its size.
  const SPECTRAL = [
    ['#9bb0ff', 0.03, 1.9], // O
    ['#aabfff', 0.09, 1.6], // B
    ['#cad7ff', 0.13, 1.35], // A
    ['#f8f7ff', 0.16, 1.2], // F
    ['#fff4ea', 0.19, 1.1], // G
    ['#ffb877', 0.2, 1.0], // K
    ['#ff9f55', 0.2, 0.9], // M
  ];

  const DEFAULTS = {
    seed: 1,
    star_birth: false,
    colors: {
      star_birth: '#E4985F', forming: '#B1B2A4', diffusing: '#496C70',
      young: '#468997', old: '#709E9F', glow: '#121A1E',
    },
  };

  const given = (window.ConstellationBG && window.ConstellationBG.settings) || {};
  const settings = {
    seed: Number.isFinite(given.seed) ? given.seed : DEFAULTS.seed,
    star_birth: Boolean(given.star_birth),
    colors: { ...DEFAULTS.colors, ...(given.colors || {}) },
  };

  // Seeded random numbers (mulberry32).
  const random = (seed) => {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const mix = (a, b, k) => a.map((v, i) => Math.round(v + (b[i] - v) * k));
  const clamp = (v) => Math.min(1, Math.max(0, v));

  // Colours of the faint distant stars: warm and cool whites, with clear blues and oranges.
  const FIELD_COLORS = ['#ffffff', '#fff3e6', '#ffe6cc', '#ffd9c2', '#e0e8ff', '#a8c8ff', '#9fbfff', '#ffb27a', '#ffc58f'];

  // Seeded fractal Perlin noise, for every shape in the sky: gradient noise summed over six octaves,
  // each 2.1 times finer than the last and 0.62 times as strong. That fade sets how rough the
  // outlines are: it gives contours a fractal dimension of about 1.36, the value measured for the
  // edges of real molecular clouds at every scale (Combes 1998; Sanchez, Alfaro & Perez 2008).
  // It returns values centred on about 0.47, spread by about 0.12.
  const noiseField = (rand) => {
    const order = Array.from({ length: 256 }, (_, i) => i);
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const perm = Uint8Array.from({ length: 512 }, (_, i) => order[i & 255]);
    const grad = (h, x, y) => {
      switch (h & 7) {
        case 0: return x + y;
        case 1: return -x + y;
        case 2: return x - y;
        case 3: return -x - y;
        case 4: return x;
        case 5: return -x;
        case 6: return y;
        default: return -y;
      }
    };
    const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
    const perlin = (x, y) => {
      const xi = Math.floor(x); const yi = Math.floor(y);
      const X = xi & 255; const Y = yi & 255;
      const xf = x - xi; const yf = y - yi;
      const u = fade(xf); const v = fade(yf);
      const aa = perm[perm[X] + Y]; const ab = perm[perm[X] + Y + 1];
      const ba = perm[perm[X + 1] + Y]; const bb = perm[perm[X + 1] + Y + 1];
      const top = grad(aa, xf, yf) + (grad(ba, xf - 1, yf) - grad(aa, xf, yf)) * u;
      const bottom = grad(ab, xf, yf - 1) + (grad(bb, xf - 1, yf - 1) - grad(ab, xf, yf - 1)) * u;
      return top + (bottom - top) * v;
    };
    return (x, y, octaves = 6) => {
      let sum = 0; let amp = 0.5;
      for (let i = 0; i < octaves; i++) {
        sum += amp * perlin(x, y);
        x = x * 2.1 + 17.3; y = y * 2.1 + 9.1; amp *= 0.62;
      }
      return 0.47 + sum * 0.72;
    };
  };

  // Domain warping (Quilez): the noise is sampled at a point pushed about by two more noise fields,
  // which drags its blobs out into the folded sheets and filaments seen in turbulent gas. The push
  // uses only the three broadest octaves; finer ones would fold the field into static.
  const warped = (fbm, k = 2.5, octaves = 6) => (x, y) => fbm(x + k * (fbm(x, y, 3) - 0.47), y + k * (fbm(x + 5.2, y + 1.3, 3) - 0.47), octaves);

  const canvas = (w, h) => {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  };

  // A wispy cloud texture in one colour: a ragged body of warped noise, threaded with bright
  // filaments along the ridges of a second noise field, where it crosses its middle value.
  const cloudSprite = (fbm, rand, hex, size = 128) => {
    // The gas is drawn at a quarter of the screen's resolution, where octaves past the fourth are
    // finer than a pixel, so they are left out.
    const wf = warped(fbm, 1.2, 4);
    const c = canvas(size, size);
    const g = c.getContext('2d');
    const image = g.createImageData(size, size);
    const [r, gr, b] = rgb(hex);
    const ox = rand() * 200; const oy = rand() * 200;
    const fx = rand() * 200; const fy = rand() * 200;
    const f = 5.8 / size;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = (x + 0.5) / size * 2 - 1; const dy = (y + 0.5) / size * 2 - 1;
        const n = wf(ox + x * f, oy + y * f);
        const fall = clamp(1 - Math.sqrt(dx * dx + dy * dy) + (n - 0.47) * 0.9);
        const body = clamp((n - 0.32) * 2.4);
        const ridge = 1 - Math.abs(2 * fbm(fx + x * f * 1.7, fy + y * f * 1.7, 4) - 1);
        const a = clamp(body * 0.55 + ridge ** 4 * 0.8 * Math.sqrt(body)) * fall ** 1.5;
        const i = (y * size + x) * 4;
        image.data[i] = r; image.data[i + 1] = gr; image.data[i + 2] = b; image.data[i + 3] = a * 255;
      }
    }
    g.putImageData(image, 0, 0);
    return c;
  };

  // A dark dust column, stretched along a random direction, with its edges facing a random light
  // lit in the rim colour, as on the sculpted clouds where young stars light the dust.
  const dustSprite = (fbm, rand, dark, rim, size = 160) => {
    const c = canvas(size, size);
    const g = c.getContext('2d');
    const image = g.createImageData(size, size);
    const ox = rand() * 200; const oy = rand() * 200;
    const turn = rand() * Math.PI; const cos = Math.cos(turn); const sin = Math.sin(turn);
    const light = rand() * Math.PI * 2; const lx = Math.cos(light); const ly = Math.sin(light);
    const f = 2.8 / size;
    const mask = new Float32Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = (x + 0.5) / size * 2 - 1; const dy = (y + 0.5) / size * 2 - 1;
        const u = dx * cos - dy * sin; const v = (dx * sin + dy * cos) * 0.55;
        const n = fbm(ox + x * f, oy + y * f, 4);
        const fall = clamp(1 - Math.sqrt(u * u + v * v) * 1.3 + (n - 0.47) * 0.8);
        const edgeFade = clamp((1 - Math.sqrt(dx * dx + dy * dy)) * 4);
        mask[y * size + x] = clamp((n - 0.37) * 3.4) * clamp(fall * 1.8) * edgeFade;
      }
    }
    const at = (x, y) => mask[Math.min(size - 1, Math.max(0, y)) * size + Math.min(size - 1, Math.max(0, x))];
    const step = Math.max(2, Math.round(size / 50));
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const m = mask[y * size + x];
        const toward = at(Math.round(x + lx * step), Math.round(y + ly * step));
        // Only the outer boundary is lit: where the dust gives way to open sky on its light side.
        const edge = clamp((m - toward) * 4) * clamp(m * 3) * clamp(1 - toward * 2.5);
        const [r, gr, b] = mix(dark, rim, edge);
        const i = (y * size + x) * 4;
        image.data[i] = r; image.data[i + 1] = gr; image.data[i + 2] = b;
        // Light through dust falls off exponentially with its depth (Beer-Lambert), so thin dust shows
        // what is behind it and only the thick cores go dark.
        image.data[i + 3] = Math.max(1 - Math.exp(-2.6 * m), edge) * 255;
      }
    }
    g.putImageData(image, 0, 0);
    return c;
  };

  // A birth cloud, shaped the way the pillars and globules of star-forming regions are: cold dense gas
  // carved by the light of a hot young star (Tremblin et al. 2013). The star lies off the +x side.
  // - Pillars are fingers, wide at the far end and narrowing to a tip that points at the star; globules
  //   are the cometary kind, a round head towards the star and a tail streaming away from it.
  // - Their outlines are warped fractal noise, with the sample point itself pushed about, which gives
  //   better bumps than adding noise to the density (Levine & Luong, Rendering a Nebula).
  // - The side facing the star is a sharp, thin, bright ionization front (Mizuta et al. 2006); the far
  //   side has less of an edge and fades away softly.
  // - The fronts are traced at several depths, each with its own noisy outline, so the cloud reads as
  //   lumps stacked over one another, each lit on its star side.
  // - The body absorbs light as real gas does, exponentially with its depth (Beer-Lambert), so thin
  //   parts let the sky glow through; the fronts and a faint inner glow are added light.
  // Returns two sprites: the absorbing body, drawn over what is behind, and the glow, added on top.
  const birthCloud = (fbm, rand, hex, size = 192) => {
    const base = rgb(hex);
    const pale = mix(base, [255, 244, 200], 0.85);
    const dim = base.map((v) => v * 0.2);
    const ox = rand() * 200; const oy = rand() * 200;

    const fingers = [];
    if (rand() < 0.4) {
      fingers.push({ x0: -0.85, y0: (rand() - 0.5) * 0.3, x1: 0.25, y1: (rand() - 0.5) * 0.1, r0: 0.05, r1: 0.24 + rand() * 0.06 });
    } else {
      const n = 1 + Math.floor(rand() * 3);
      for (let i = 0; i < n; i++) {
        const y = (n === 1 ? 0 : (i / (n - 1) - 0.5) * 0.7) + (rand() - 0.5) * 0.1;
        fingers.push({ x0: -1.25, y0: y * 1.3, x1: -0.05 + rand() * 0.45, y1: y * 0.8, r0: 0.27 + rand() * 0.1, r1: 0.1 + rand() * 0.06 });
      }
    }
    // Signed distance into the nearest finger, as a tapered capsule: positive inside.
    const depth = (u, v) => {
      let best = -9;
      fingers.forEach((q) => {
        const ax = q.x1 - q.x0; const ay = q.y1 - q.y0;
        const t = clamp(((u - q.x0) * ax + (v - q.y0) * ay) / (ax * ax + ay * ay));
        const d = q.r0 + (q.r1 - q.r0) * t - Math.hypot(u - q.x0 - ax * t, v - q.y0 - ay * t);
        if (d > best) best = d;
      });
      return best;
    };

    // The surfaces: the outer one, then two more inside it, each with its own noisy outline.
    const TIERS = [[0, 0, 1], [0.08, 0.12, 0.9], [0.18, 0.12, 0.8]];
    const n2 = size * size;
    const surf = TIERS.map(() => new Float32Array(n2));
    const px = 2 / size;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = (x + 0.5) * px - 1; const v = (y + 0.5) * px - 1;
        const wu = u + (fbm(ox + u * 1.6, oy + v * 1.6, 3) - 0.47) * 0.6;
        const wv = v + (fbm(ox + 7.1 + u * 1.6, oy + 3.4 + v * 1.6, 3) - 0.47) * 0.6;
        const d = depth(wu, wv) + (fbm(ox + 40 + wu * 2.2, oy + wv * 2.2, 4) - 0.47) * 0.4;
        const i = y * size + x;
        TIERS.forEach(([level, bump], k) => {
          surf[k][i] = k === 0 ? d : d - level + (fbm(ox + 60 + k * 23 + wu * 2.2, oy + wv * 2.2, 3) - 0.47) * bump;
        });
      }
    }
    // How squarely a surface faces the star: its outward normal against the direction to the star.
    const facing = (field, x, y) => {
      const at = (xx, yy) => field[Math.min(size - 1, Math.max(0, yy)) * size + Math.min(size - 1, Math.max(0, xx))];
      const gx = at(x + 1, y) - at(x - 1, y); const gy = at(x, y + 1) - at(x, y - 1);
      const g = Math.hypot(gx, gy) || 1;
      const u = (x + 0.5) * px - 1; const v = (y + 0.5) * px - 1;
      const lx = 2.4 - u; const ly = -v; const l = Math.hypot(lx, ly);
      return clamp((-gx * lx - gy * ly) / (g * l));
    };

    // Density: steep on the star side, a long soft fall on the far side.
    const rho = new Float32Array(n2);
    const fade = new Float32Array(n2);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = y * size + x;
        const u = (x + 0.5) * px - 1; const v = (y + 0.5) * px - 1;
        fade[i] = clamp((1 - Math.max(Math.abs(u), Math.abs(v))) * 7) * clamp((u + 1.05) * 2.2);
        const sd = surf[0][i];
        rho[i] = (sd >= 0 ? 0.3 + 0.7 * clamp(sd / 0.25) : 0.3 * Math.exp(sd / (0.14 + (0.012 - 0.14) * facing(surf[0], x, y)))) * fade[i];
      }
    }

    const absorb = canvas(size, size); const emit = canvas(size, size);
    const ga = absorb.getContext('2d'); const ge = emit.getContext('2d');
    const ia = ga.createImageData(size, size); const ie = ge.createImageData(size, size);
    for (let y = 0; y < size; y++) {
      // The star's light reaching each point, after the gas between it and the star has taken its
      // share (Beer-Lambert again): only the first surfaces it meets are lit, deeper ones lie in shadow.
      let depthToStar = 0;
      for (let x = size - 1; x >= 0; x--) {
        const i = y * size + x;
        const u = (x + 0.5) * px - 1;
        const light = Math.exp(-depthToStar);
        depthToStar += rho[i] * px * 12;
        // Fronts: bright where each surface faces the star, very sharp outside, fading inwards.
        let front = 0;
        TIERS.forEach(([, , strength], k) => {
          const sk = surf[k][i];
          const band = sk >= 0 ? Math.exp(-sk / 0.055) : Math.exp(sk / 0.006);
          if (band > 0.01) front += band * facing(surf[k], x, y) ** 2 * strength;
        });
        front *= fade[i] * light;
        const r = rho[i];
        const glow = (0.06 * r + 0.7 * r * (1 - r) * light) * fade[i];
        const j = i * 4;
        const [ar, ag, ab] = mix(dim, base.map((c) => c * 0.45), clamp(0.5 + 0.6 * u) * 0.35);
        ia.data[j] = ar; ia.data[j + 1] = ag; ia.data[j + 2] = ab;
        ia.data[j + 3] = (1 - Math.exp(-1.6 * r)) * 255;
        const [er, eg, eb] = mix(base, pale, clamp(front) ** 0.7);
        ie.data[j] = er; ie.data[j + 1] = eg; ie.data[j + 2] = eb;
        ie.data[j + 3] = clamp(front * 1.8 + glow) * 255;
      }
    }
    ga.putImageData(ia, 0, 0); ge.putImageData(ie, 0, 0);
    return { absorb, emit };
  };

  // A round glow: a bright core fading out through the colour.
  const glowSprite = (hex, size = 32, core = 0.25) => {
    const c = canvas(size, size);
    const g = c.getContext('2d');
    const [r, gr, b] = rgb(hex);
    const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(core, `rgba(${r},${gr},${b},0.9)`);
    grad.addColorStop(1, `rgba(${r},${gr},${b},0)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
    return c;
  };

  // Lens-flare spikes for the brightest stars: a thin bright line fading out both ways, drawn twice
  // through the star for a four-point cross. The cross turns with the star as the galaxy turns, and
  // grows and fades with that turn. Kept to thin strips so the cost stays small.
  const spikeSprite = (hex, length = 128, vertical = false) => {
    const c = vertical ? canvas(3, length) : canvas(length, 3);
    const g = c.getContext('2d');
    const [r, gr, b] = rgb(hex);
    const line = vertical ? g.createLinearGradient(0, 0, 0, length) : g.createLinearGradient(0, 0, length, 0);
    line.addColorStop(0, `rgba(${r},${gr},${b},0)`);
    line.addColorStop(0.5, 'rgba(255,255,255,1)');
    line.addColorStop(1, `rgba(${r},${gr},${b},0)`);
    g.fillStyle = line;
    if (vertical) g.fillRect(1, 0, 1, length); else g.fillRect(0, 1, length, 1);
    return c;
  };

  // The galaxy, in world units: a disc of radius about 1 in the x-z plane, with two spiral arms.
  const buildScene = () => {
    const rand = random(settings.seed);
    // The noise draws on its own stream of the seed, so changing it doesn't move the rest of the sky.
    const fbm = noiseField(random(settings.seed ^ 0x85ebca6b));
    const gauss = () => (rand() + rand() + rand() - 1.5) / 1.5;
    const armAngle = (r) => Math.floor(rand() * 2) * Math.PI + r * 2.6 + gauss() * 0.35;
    const c = settings.colors;

    const sprites = {};
    ['diffusing', 'old', 'young', 'forming'].forEach((role) => {
      sprites[role] = [cloudSprite(fbm, rand, c[role]), cloudSprite(fbm, rand, c[role])];
    });
    sprites.backlight = [cloudSprite(fbm, rand, c.star_birth), cloudSprite(fbm, rand, c.star_birth)];
    const dark = mix(rgb(c.glow), rgb(c.star_birth), 0.06).map((v) => Math.round(v * 0.6));
    sprites.dust = [0, 1, 2].map(() => dustSprite(fbm, rand, dark, rgb(c.star_birth)));
    sprites.birth = glowSprite(c.star_birth, 48, 0.12);
    // The birth clouds draw on their own stream of the seed, so their shapes don't move the rest of the sky.
    const novaRand = random(settings.seed ^ 0x9e3779b9);
    sprites.nova = [0, 1, 2].map(() => birthCloud(fbm, novaRand, c.star_birth));
    sprites.stars = SPECTRAL.map(([hex]) => glowSprite(hex));
    sprites.spikes = SPECTRAL.map(([hex]) => [spikeSprite(hex), spikeSprite(hex, 128, true)]);

    const clouds = [];
    // Gas glows (added light); dust hides what is behind it.
    const addClouds = (role, count, rMin, rMax, sMin, sMax, alpha, onArm) => {
      const list = sprites[role];
      for (let i = 0; i < count; i++) {
        const r = rMin + rand() * (rMax - rMin);
        clouds.push({
          r, a: onArm ? armAngle(r) : rand() * Math.PI * 2, y: gauss() * 0.08,
          size: sMin + rand() * (sMax - sMin), alpha: alpha * (0.7 + rand() * 0.3),
          sprite: list[Math.floor(rand() * list.length)],
          mode: role === 'dust' ? 'source-over' : 'lighter',
        });
      }
    };
    addClouds('diffusing', 12, 0.3, 1.2, 0.9, 1.4, 0.18, false);
    addClouds('old', 16, 0.45, 1.0, 0.45, 0.75, 0.2, true);
    addClouds('young', 18, 0.12, 0.7, 0.35, 0.6, 0.22, true);
    // Dark dust lanes, each with a warm glow in the Star Birth colour behind it that shows round its edges.
    const before = clouds.length;
    addClouds('dust', 9, 0.2, 0.9, 0.3, 0.6, 0.95, true);
    const dust = clouds.splice(before);
    dust.forEach((d) => clouds.push({
      ...d, size: d.size * 1.12, alpha: 0.2,
      sprite: sprites.backlight[Math.floor(rand() * 2)], mode: 'lighter',
    }));
    clouds.push(...dust);
    addClouds('forming', 12, 0.15, 0.75, 0.15, 0.3, 0.5, true);

    const births = Array.from({ length: 6 }, () => {
      const r = 0.2 + rand() * 0.5;
      return {
        r, a: armAngle(r), y: gauss() * 0.04, size: 0.04 + rand() * 0.03,
        period: 60 + rand() * 90, offset: rand() * 150,
      };
    });

    // A few birth clouds: sparse, on the arms, sharp-edged and bright.
    const novas = Array.from({ length: 4 }, () => {
      const r = 0.2 + rand() * 0.6;
      return {
        r, a: armAngle(r), y: gauss() * 0.05, size: 0.1 + rand() * 0.08,
        alpha: 0.8 + rand() * 0.2, sprite: sprites.nova[Math.floor(rand() * 3)], flip: rand() < 0.5 ? -1 : 1,
      };
    });

    const stars = Array.from({ length: 420 }, () => {
      const inDisc = rand() < 0.7;
      const r = inDisc ? 0.05 + rand() * 1.05 : 0.1 + rand() * 1.1;
      let pick = rand(); let type = 0;
      while (type < SPECTRAL.length - 1 && pick > SPECTRAL[type][1]) { pick -= SPECTRAL[type][1]; type++; }
      return {
        r, a: inDisc ? armAngle(r) : rand() * Math.PI * 2,
        y: inDisc ? gauss() * 0.06 : gauss() * 0.5,
        type, size: SPECTRAL[type][2] * (0.7 + rand() * 0.6),
        spike: type === 0 || rand() < 0.08,
        twinkle: rand() * Math.PI * 2, twinkleRate: 0.5 + rand() * 0.6,
        sx: 0, sy: 0, scale: 0, shown: false,
      };
    });

    // Constellations: a star and its nearest neighbours, joined by their shortest connecting lines.
    const constellations = [];
    const taken = new Set();
    const position = (s) => [s.r * Math.cos(s.a), s.y, s.r * Math.sin(s.a)];
    const gap = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    stars.forEach((anchor, index) => {
      if (taken.has(index) || rand() > 0.12) return;
      const p = position(anchor);
      const near = stars.map((s, i) => [i, gap(p, position(s))])
        .filter(([i]) => !taken.has(i))
        .sort((x, y) => x[1] - y[1])
        .slice(0, 4 + Math.floor(rand() * 3))
        .map(([i]) => i);
      if (near.length < 3) return;
      near.forEach((i) => taken.add(i));
      const edges = [];
      const joined = [near[0]];
      while (joined.length < near.length) {
        let best = null;
        joined.forEach((i) => near.forEach((j) => {
          if (joined.includes(j)) return;
          const d = gap(position(stars[i]), position(stars[j]));
          if (!best || d < best[2]) best = [i, j, d];
        }));
        edges.push([best[0], best[1]]);
        joined.push(best[1]);
      }
      constellations.push({ members: near, edges, level: 0 });
    });

    // Faint distant stars, in screen fractions, thicker where the noise says the gas is.
    const field = [];
    while (field.length < 2600) {
      const x = rand(); const y = rand();
      if (rand() > 0.35 + 0.65 * clamp((fbm(x * 6, y * 6) - 0.3) * 2)) continue;
      field.push({
        x, y, size: 0.8 + rand() ** 3 * 1.4, alpha: 0.35 + rand() * 0.6,
        color: FIELD_COLORS[Math.floor(rand() * FIELD_COLORS.length)],
      });
    }

    return { sprites, clouds, births, novas, stars, constellations, field };
  };

  let scene = null;

  const start = (layer) => {
    const view = layer.querySelector('canvas.constellation');
    const gas = layer.querySelector('canvas.constellation-gas');
    const field = layer.querySelector('canvas.constellation-field');
    if (!view || !gas || !field) return;
    scene = scene || buildScene();
    const ctx = view.getContext('2d');
    const gctx = gas.getContext('2d');
    const nebula = canvas(1, 1);
    const nctx = nebula.getContext('2d');
    const fctx = field.getContext('2d');
    const glow = rgb(settings.colors.glow);

    let width = 0; let height = 0; let ratio = 1; let focal = 1;
    let frame = 0; let last = 0; let begun = 0; let onScreen = true;
    const pointer = { x: 0, y: 0, at: -Infinity };

    const resize = () => {
      const box = view.getBoundingClientRect();
      width = box.width; height = box.height;
      ratio = Math.min(window.devicePixelRatio || 1, 1.5);
      if (width * height * ratio * ratio > MAX_PIXELS) ratio = Math.sqrt(MAX_PIXELS / (width * height));
      view.width = Math.max(1, Math.round(width * ratio));
      view.height = Math.max(1, Math.round(height * ratio));
      nebula.width = gas.width = Math.max(1, Math.round(view.width * NEBULA_SCALE));
      nebula.height = gas.height = Math.max(1, Math.round(view.height * NEBULA_SCALE));
      focal = Math.max(width, height) * 0.6 * CAMERA;
      field.width = view.width; field.height = view.height;
      fctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      scene.field.forEach((s) => {
        fctx.globalAlpha = s.alpha;
        fctx.fillStyle = s.color;
        fctx.beginPath();
        fctx.arc(s.x * width, s.y * height, s.size / 2, 0, Math.PI * 2);
        fctx.fill();
      });
      // A new size clears the gas canvas, so the whole gas is redrawn at once.
      const t = (performance.now() - begun) / 1000;
      for (let part = 0; part < NEBULA_EVERY; part++) drawNebula(t, part);
      frame = 0;
    };

    // World position after the turn and breathing, tilted towards the viewer and projected.
    const project = (r, a, y, t) => {
      const breathe = 1 + 0.04 * Math.sin((2 * Math.PI * t) / BREATHE_SECONDS);
      const angle = a + (TURN / (0.3 + r)) * t;
      const x = r * breathe * Math.cos(angle);
      const z = r * breathe * Math.sin(angle);
      const ty = y * Math.cos(TILT) - z * Math.sin(TILT);
      const tz = y * Math.sin(TILT) + z * Math.cos(TILT);
      const depth = CAMERA - tz;
      if (depth < 0.2) return null;
      const scale = focal / depth;
      return [width / 2 + x * scale, height / 2 - ty * scale, scale];
    };

    // One sixth of a gas redraw: the first part clears and lays the glow, the last shows the result.
    let gasTime = 0;
    const drawNebula = (t, part) => {
      const w = nebula.width; const h = nebula.height; const k = w / width;
      if (part === 0) gasTime = t;
      const count = scene.clouds.length;
      const from = Math.floor((count * part) / NEBULA_EVERY);
      const to = Math.floor((count * (part + 1)) / NEBULA_EVERY);
      if (part > 0) {
        drawClouds(from, to, k);
        if (part === NEBULA_EVERY - 1) gctx.drawImage(nebula, 0, 0);
        return;
      }
      nctx.globalCompositeOperation = 'source-over';
      nctx.fillStyle = '#000';
      nctx.fillRect(0, 0, w, h);
      const grad = nctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.75);
      grad.addColorStop(0, `rgba(${glow[0]},${glow[1]},${glow[2]},1)`);
      grad.addColorStop(1, `rgba(${glow[0]},${glow[1]},${glow[2]},0)`);
      nctx.fillStyle = grad;
      nctx.fillRect(0, 0, w, h);
      nctx.globalCompositeOperation = 'lighter';
      drawClouds(from, to, k);
    };

    const drawClouds = (from, to, k) => {
      for (let i = from; i < to; i++) {
        const c = scene.clouds[i];
        const p = project(c.r, c.a, c.y, gasTime);
        if (!p) continue;
        const s = c.size * p[2] * 2 * k;
        nctx.globalCompositeOperation = c.mode;
        nctx.globalAlpha = c.alpha;
        nctx.drawImage(c.sprite, p[0] * k - s / 2, p[1] * k - s / 2, s, s);
      }
      nctx.globalAlpha = 1;
      nctx.globalCompositeOperation = 'lighter';
    };

    const draw = (now) => {
      const t = (now - begun) / 1000;
      drawNebula(t, frame % NEBULA_EVERY);
      frame++;

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, view.width, view.height);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.globalCompositeOperation = 'lighter';

      // Birth clouds, at full resolution so their fronts stay sharp. Each is turned so its star side
      // faces the bright core as it goes round. The body dims what is behind it, by its depth, and the
      // fronts and inner glow are added over it.
      scene.novas.forEach((n) => {
        const p = project(n.r, n.a, n.y, t);
        if (!p) return;
        const s = n.size * p[2] * 2;
        const turn = Math.atan2(height / 2 - p[1], width / 2 - p[0]);
        const cos = Math.cos(turn) * ratio; const sin = Math.sin(turn) * ratio;
        ctx.setTransform(cos, sin, -sin * n.flip, cos * n.flip, p[0] * ratio, p[1] * ratio);
        ctx.globalAlpha = n.alpha;
        ctx.globalCompositeOperation = 'source-over';
        ctx.drawImage(n.sprite.absorb, -s / 2, -s / 2, s, s);
        ctx.globalCompositeOperation = 'lighter';
        ctx.drawImage(n.sprite.emit, -s / 2, -s / 2, s, s);
      });
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

      // Star-birth regions: a steady glow; with Star Birth on, each also flares up now and then.
      scene.births.forEach((b) => {
        const p = project(b.r, b.a, b.y, t);
        if (!p) return;
        let flare = 0;
        if (settings.star_birth) {
          const phase = (t + b.offset) % b.period;
          if (phase < 1.5) flare = phase / 1.5;
          else if (phase < 10) flare = Math.exp(-(phase - 1.5) / 2);
        }
        const s = b.size * p[2] * (1 + flare * 1.5);
        ctx.globalAlpha = Math.min(1, 0.3 + flare * 0.7);
        ctx.drawImage(scene.sprites.birth, p[0] - s / 2, p[1] - s / 2, s, s);
      });

      scene.stars.forEach((s) => {
        const p = project(s.r, s.a, s.y, t);
        s.shown = Boolean(p);
        if (!p) return;
        [s.sx, s.sy, s.scale] = p;
        const size = s.size * Math.max(2, Math.min(7, p[2] / 140));
        ctx.globalAlpha = 0.75 + 0.25 * Math.sin(s.twinkle + t * s.twinkleRate);
        ctx.drawImage(scene.sprites.stars[s.type], s.sx - size / 2, s.sy - size / 2, size, size);
        if (s.spike) {
          const turned = s.a + (TURN / (0.3 + s.r)) * t;
          const swell = 0.5 + 0.5 * Math.sin(2 * turned + s.twinkle);
          const reach = size * (4 + 3 * swell);
          const [across, up] = scene.sprites.spikes[s.type];
          const cos = Math.cos(turned) * ratio; const sin = Math.sin(turned) * ratio;
          ctx.globalAlpha *= 0.25 + 0.25 * swell;
          ctx.setTransform(cos, sin, -sin, cos, s.sx * ratio, s.sy * ratio);
          ctx.drawImage(across, -reach / 2, -1.5, reach, 3);
          ctx.drawImage(up, -1.5, -reach / 2, 3, reach);
          ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        }
      });

      // The constellation nearest the pointer fades in: its connecting lines and a glow on its stars.
      const active = now - pointer.at < POINTER_IDLE_MS;
      let nearest = null; let nearestGap = HIGHLIGHT_PX;
      if (active) {
        scene.constellations.forEach((c) => {
          c.members.forEach((i) => {
            const s = scene.stars[i];
            if (!s.shown) return;
            const d = Math.hypot(s.sx - pointer.x, s.sy - pointer.y);
            if (d < nearestGap) { nearestGap = d; nearest = c; }
          });
        });
      }
      ctx.lineWidth = 1;
      scene.constellations.forEach((c) => {
        c.level += ((c === nearest ? 1 : 0) - c.level) * 0.08;
        if (c.level < 0.01) return;
        c.edges.forEach(([i, j]) => {
          const a = scene.stars[i]; const b = scene.stars[j];
          if (!a.shown || !b.shown) return;
          const line = ctx.createLinearGradient(a.sx, a.sy, b.sx, b.sy);
          line.addColorStop(0, SPECTRAL[a.type][0]);
          line.addColorStop(1, SPECTRAL[b.type][0]);
          ctx.globalAlpha = c.level * 0.45;
          ctx.strokeStyle = line;
          ctx.beginPath();
          ctx.moveTo(a.sx, a.sy);
          ctx.lineTo(b.sx, b.sy);
          ctx.stroke();
        });
        c.members.forEach((i) => {
          const s = scene.stars[i];
          if (!s.shown) return;
          const size = s.size * Math.max(2, Math.min(7, s.scale / 140)) * 3;
          ctx.globalAlpha = c.level * 0.6;
          ctx.drawImage(scene.sprites.stars[s.type], s.sx - size / 2, s.sy - size / 2, size, size);
        });
      });
      ctx.globalAlpha = 1;
    };

    const loop = (now) => {
      requestAnimationFrame(loop);
      if (!onScreen || document.hidden || width < 1 || height < 1) return;
      if (now - last < FRAME_MS - 1) return;
      last = now;
      draw(now);
    };

    const track = (x, y) => {
      const box = view.getBoundingClientRect();
      pointer.x = x - box.left; pointer.y = y - box.top; pointer.at = performance.now();
    };
    window.addEventListener('pointermove', (e) => track(e.clientX, e.clientY), { passive: true });
    window.addEventListener('touchmove', (e) => {
      if (e.touches[0]) track(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: true });

    new ResizeObserver(resize).observe(view);
    new IntersectionObserver((entries) => { onScreen = entries[entries.length - 1].isIntersecting; }).observe(view);
    begun = performance.now();
    resize();
    requestAnimationFrame(loop);
  };

  document.addEventListener('constellationbg:mount', (event) => start(event.target));
})();
