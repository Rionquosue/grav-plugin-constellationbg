// Cosmic background: a slowly turning 3D nebula of gas clouds and stars, drawn with the 2D canvas.
// Everything is placed from the seed, so the same seed always gives the same sky. Moving the pointer
// or a finger across it highlights the nearest constellation. Capped at 30 frames a second. The gas
// changes over minutes, so it is drawn at quarter resolution on its own canvas, which the browser
// scales up, and each redraw is spread over six frames so no single frame carries it. A still field
// of faint distant stars has its own canvas, drawn only when the size changes, and the birth clouds
// have another, redrawn with the gas.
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
  // Brings the 3D noise to the same spread as the flat noise (measured).
  const NOISE3_SCALE = 0.72;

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

  // The same fractal noise in three dimensions, for the clouds that are built as volumes: Perlin's
  // improved gradient noise, with the octaves fading as in the flat noise above.
  const noiseField3 = (rand) => {
    const order = Array.from({ length: 256 }, (_, i) => i);
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const perm = Uint8Array.from({ length: 512 }, (_, i) => order[i & 255]);
    const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
    const lerp = (a, b, t) => a + (b - a) * t;
    const grad = (h, x, y, z) => {
      const u = h < 8 ? x : y;
      const v = h < 4 ? y : (h === 12 || h === 14 ? x : z);
      return ((h & 1) ? -u : u) + ((h & 2) ? -v : v);
    };
    const perlin = (x, y, z) => {
      const xi = Math.floor(x); const yi = Math.floor(y); const zi = Math.floor(z);
      const X = xi & 255; const Y = yi & 255; const Z = zi & 255;
      x -= xi; y -= yi; z -= zi;
      const u = fade(x); const v = fade(y); const w = fade(z);
      const A = perm[X] + Y; const AA = perm[A] + Z; const AB = perm[A + 1] + Z;
      const B = perm[X + 1] + Y; const BA = perm[B] + Z; const BB = perm[B + 1] + Z;
      return lerp(
        lerp(lerp(grad(perm[AA] & 15, x, y, z), grad(perm[BA] & 15, x - 1, y, z), u),
          lerp(grad(perm[AB] & 15, x, y - 1, z), grad(perm[BB] & 15, x - 1, y - 1, z), u), v),
        lerp(lerp(grad(perm[AA + 1] & 15, x, y, z - 1), grad(perm[BA + 1] & 15, x - 1, y, z - 1), u),
          lerp(grad(perm[AB + 1] & 15, x, y - 1, z - 1), grad(perm[BB + 1] & 15, x - 1, y - 1, z - 1), u), v),
        w,
      );
    };
    return (x, y, z, octaves = 6) => {
      let sum = 0; let amp = 0.5;
      for (let i = 0; i < octaves; i++) {
        sum += amp * perlin(x, y, z);
        x = x * 2.1 + 17.3; y = y * 2.1 + 9.1; z = z * 2.1 + 5.7; amp *= 0.62;
      }
      return 0.47 + sum * NOISE3_SCALE;
    };
  };

  // Shapes for the volume clouds, in a box from -1 to 1 on each side, the light coming from +x. Each
  // gives how far a point lies inside the shape: positive inside, negative outside.

  // Clumps within clumps (Combes 1998): a few round lumps of different sizes run together; the noise
  // then breaks each into smaller lumps of its own.
  const clumpShape = (rand) => {
    const lumps = Array.from({ length: 3 + Math.floor(rand() * 4) }, () => {
      const r = 0.16 + rand() * 0.2;
      const a = rand() * Math.PI * 2; const d = rand() * (0.6 - r);
      return [Math.cos(a) * d, Math.sin(a) * d, (rand() - 0.5) * 0.3, r];
    });
    return (u, v, w) => {
      let best = -9;
      for (let k = 0; k < lumps.length; k++) {
        const [x, y, z, r] = lumps[k];
        const s = r - Math.sqrt((u - x) ** 2 + (v - y) ** 2 + (w - z) ** 2);
        if (s > best) best = s;
      }
      return best;
    };
  };

  // Tapered tubes: each runs from (x0, y0) with radius r0 to (x1, y1) with radius r1, in the middle plane.
  const tubes = (list) => (u, v, w) => {
    let best = -9;
    for (let k = 0; k < list.length; k++) {
      const q = list[k];
      const ax = q.x1 - q.x0; const ay = q.y1 - q.y0;
      const t = clamp(((u - q.x0) * ax + (v - q.y0) * ay) / (ax * ax + ay * ay));
      const dx = u - q.x0 - ax * t; const dy = v - q.y0 - ay * t;
      const s = q.r0 + (q.r1 - q.r0) * t - Math.sqrt(dx * dx + dy * dy + w * w);
      if (s > best) best = s;
    }
    return best;
  };

  // A dust lane: a long, bent band across the box, at any angle to the light.
  const laneShape = (rand) => {
    const a = rand() * Math.PI; const c = Math.cos(a) * 0.72; const s = Math.sin(a) * 0.72;
    const bend = (rand() - 0.5) * 0.4;
    const mx = -s * bend; const my = c * bend;
    const r = 0.13 + rand() * 0.08;
    return tubes([
      { x0: -c, y0: -s, x1: mx, y1: my, r0: r * 0.7, r1: r },
      { x0: mx, y0: my, x1: c, y1: s, r0: r, r1: r * (0.6 + rand() * 0.5) },
    ]);
  };

  // Pillars and globules, as at the edges of star-forming regions (Tremblin et al. 2013). Pillars are
  // fingers, wide at the far end and narrowing to a tip that points at the star; globules are the
  // cometary kind, a round head towards the star and a tail streaming away from it.
  const pillarShape = (rand) => {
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
    return tubes(fingers);
  };

  // A cloud built as a volume and lit by the bright core, which lies off the +x side.
  // - Density: the shape, with each sample point pushed about by 3D fractal noise and its depth
  //   roughened by more, which gives better bumps than adding noise to the density alone (Levine &
  //   Luong, Rendering a Nebula).
  // - Light: the core's light is absorbed as it crosses the gas, exponentially with the depth crossed
  //   (Beer-Lambert). The gas glows where it absorbs that light, as the gas at an ionization front
  //   does, so the glow gathers in a thin, sharp skin on the side facing the core (Mizuta et al.
  //   2006), on every lump the light reaches, while lumps behind lie in shadow.
  // - View: each pixel looks through the volume, the glow of each step dimmed by the gas in front of
  //   it (Scratchapixel, volume rendering). What lies behind shows through as much as the gas lets it.
  // Returns two sprites: the absorbing body, drawn over what is behind, and the glow, added on top.
  const volumeCloud = (n3, rand, look) => {
    const N = look.size; const D = look.depth;
    const px = 2 / N; const dz = 2 / D; const plane = N * N;
    const { shape, warp, bump } = look;
    const ox = rand() * 100; const oy = rand() * 100; const oz = rand() * 100;
    const reach = (warp + bump) * 0.35 + 0.05;
    const rho = new Float32Array(plane * D);
    for (let z = 0; z < D; z++) {
      const w = (z + 0.5) * dz - 1;
      for (let y = 0; y < N; y++) {
        const v = (y + 0.5) * px - 1;
        for (let x = 0; x < N; x++) {
          const u = (x + 0.5) * px - 1;
          if (shape(u, v, w) < -reach) continue;
          const wu = u + (n3(ox + u * 1.4, oy + v * 1.4, oz + w * 1.4, 2) - 0.47) * warp;
          const wv = v + (n3(ox + 7.1 + u * 1.4, oy + 3.4 + v * 1.4, oz + 1.9 + w * 1.4, 2) - 0.47) * warp;
          const ww = w + (n3(ox + 2.3 + u * 1.4, oy + 9.6 + v * 1.4, oz + 5.2 + w * 1.4, 2) - 0.47) * warp;
          const s = shape(wu, wv, ww) + (n3(ox + 40 + wu * 3, oy + wv * 3, oz + ww * 3, 5) - 0.47) * bump;
          if (s <= 0) continue;
          const edge = clamp((1 - Math.max(Math.abs(u), Math.abs(v))) * 7) * clamp((u + 1.05) * 2.2);
          rho[z * plane + y * N + x] = clamp(s / look.soft) ** 0.8 * edge;
        }
      }
    }
    // The core's light at each point, after the gas between it and the core has taken its share.
    const light = new Float32Array(plane * D);
    for (let z = 0; z < D; z++) {
      for (let y = 0; y < N; y++) {
        let depth = 0;
        for (let x = N - 1; x >= 0; x--) {
          const i = z * plane + y * N + x;
          if (!rho[i]) continue;
          light[i] = Math.exp(-depth);
          depth += rho[i] * px * look.sigmaLight;
        }
      }
    }
    const absorb = canvas(N, N); const emit = canvas(N, N);
    const ga = absorb.getContext('2d'); const ge = emit.getContext('2d');
    const ia = ga.createImageData(N, N); const ie = ge.createImageData(N, N);
    const { rim, body, dark } = look;
    for (let i = 0; i < plane; i++) {
      let through = 1; let lit = 0; let own = 0;
      for (let z = 0; z < D; z++) {
        const k = z * plane + i;
        const r = rho[k];
        if (!r) continue;
        lit += through * r * light[k] * look.sigmaLight * dz;
        own += through * r * dz;
        through *= Math.exp(-look.sigmaView * r * dz);
      }
      const fl = 1 - Math.exp(-lit * look.rimGain);
      const fo = 1 - Math.exp(-own * look.bodyGain);
      const cr = rim[0] * fl + body[0] * fo; const cg = rim[1] * fl + body[1] * fo; const cb = rim[2] * fl + body[2] * fo;
      const a = Math.min(1, Math.max(cr, cg, cb) / 255);
      const j = i * 4;
      if (a > 0) { ie.data[j] = cr / a; ie.data[j + 1] = cg / a; ie.data[j + 2] = cb / a; ie.data[j + 3] = a * 255; }
      ia.data[j] = dark[0]; ia.data[j + 1] = dark[1]; ia.data[j + 2] = dark[2];
      ia.data[j + 3] = (1 - through) * 255;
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

  // Lets the page get on with other work between the slower steps of building the scene.
  const breathe = () => new Promise((resolve) => { setTimeout(resolve, 0); });

  // The galaxy, in world units: a disc of radius about 1 in the x-z plane, with two spiral arms.
  const buildScene = async () => {
    const rand = random(settings.seed);
    // The noise draws on its own stream of the seed, so changing it doesn't move the rest of the sky.
    const fbm = noiseField(random(settings.seed ^ 0x85ebca6b));
    const n3 = noiseField3(random(settings.seed ^ 0x27d4eb2f));
    // So do the shapes of the volume clouds.
    const shapeRand = random(settings.seed ^ 0x9e3779b9);
    const gauss = () => (rand() + rand() + rand() - 1.5) / 1.5;
    const armAngle = (r) => Math.floor(rand() * 2) * Math.PI + r * 2.6 + gauss() * 0.35;
    const c = settings.colors;

    const sprites = {};
    // A wispy haze behind everything.
    sprites.diffusing = [cloudSprite(fbm, rand, c.diffusing), cloudSprite(fbm, rand, c.diffusing)];
    // The clouds are volumes lit by the core. Their glowing skins take on its warm light.
    const starlight = mix(rgb(c.star_birth), [255, 240, 220], 0.4);
    const dark = mix(rgb(c.glow), rgb(c.star_birth), 0.06).map((v) => Math.round(v * 0.6));
    const gas = (hex, warmth) => ({
      size: 96, depth: 12, warp: 0.6, bump: 0.5, soft: 0.1, sigmaLight: 20, sigmaView: 4,
      rimGain: 0.6, bodyGain: 0.35, rim: mix(rgb(hex), starlight, warmth), body: rgb(hex), dark,
    });
    for (const [role, warmth] of [['old', 0.45], ['young', 0.4], ['forming', 0.55]]) {
      sprites[role] = [];
      for (let i = 0; i < 2; i++) {
        sprites[role].push(volumeCloud(n3, shapeRand, { ...gas(c[role], warmth), shape: clumpShape(shapeRand) }));
        await breathe();
      }
    }
    // Dust lanes: dark, thick with dust, lit in the Star Birth colour where the core's light reaches them.
    sprites.dust = [];
    for (let i = 0; i < 3; i++) {
      sprites.dust.push(volumeCloud(n3, shapeRand, {
        size: 96, depth: 12, warp: 0.5, bump: 0.45, soft: 0.08, sigmaLight: 30, sigmaView: 10,
        rimGain: 0.5, bodyGain: 0.3, rim: mix(rgb(c.star_birth), [255, 236, 200], 0.25), body: dark, dark,
        shape: laneShape(shapeRand),
      }));
      await breathe();
    }
    // Birth clouds: pillars and globules of gas in the Star Birth colour, their skins a pale gold.
    const birthColor = rgb(c.star_birth);
    sprites.nova = [];
    for (let i = 0; i < 3; i++) {
      sprites.nova.push(volumeCloud(n3, shapeRand, {
        size: 176, depth: 14, warp: 0.5, bump: 0.4, soft: 0.1, sigmaLight: 22, sigmaView: 5,
        rimGain: 1.2, bodyGain: 0.4, rim: mix(birthColor, [255, 244, 200], 0.7),
        body: birthColor.map((v) => v * 0.35), dark: birthColor.map((v) => Math.round(v * 0.2)),
        shape: pillarShape(shapeRand),
      }));
      await breathe();
    }
    sprites.birth = glowSprite(c.star_birth, 48, 0.12);
    sprites.stars = SPECTRAL.map(([hex]) => glowSprite(hex));
    sprites.spikes = SPECTRAL.map(([hex]) => [spikeSprite(hex), spikeSprite(hex, 128, true)]);

    const clouds = [];
    // The haze adds light; each volume cloud dims what is behind it by its depth, then adds its glow.
    const addClouds = (role, count, rMin, rMax, sMin, sMax, alpha, onArm, shade = 0) => {
      const list = sprites[role];
      for (let i = 0; i < count; i++) {
        const r = rMin + rand() * (rMax - rMin);
        clouds.push({
          r, a: onArm ? armAngle(r) : rand() * Math.PI * 2, y: gauss() * 0.08,
          size: sMin + rand() * (sMax - sMin), alpha: alpha * (0.7 + rand() * 0.3), shade,
          sprite: list[Math.floor(rand() * list.length)], haze: role === 'diffusing',
          flip: shapeRand() < 0.5 ? -1 : 1,
        });
      }
    };
    addClouds('diffusing', 12, 0.3, 1.2, 0.9, 1.4, 0.18, false);
    addClouds('old', 16, 0.45, 1.0, 0.45, 0.75, 0.4, true, 0.5);
    addClouds('young', 18, 0.12, 0.7, 0.35, 0.6, 0.45, true, 0.5);
    addClouds('dust', 9, 0.2, 0.9, 0.3, 0.6, 0.9, true, 0.95);
    addClouds('forming', 12, 0.15, 0.75, 0.15, 0.3, 0.6, true, 0.4);

    const births = Array.from({ length: 6 }, () => {
      const r = 0.2 + rand() * 0.5;
      return {
        r, a: armAngle(r), y: gauss() * 0.04, size: 0.04 + rand() * 0.03,
        period: 60 + rand() * 90, offset: rand() * 150,
      };
    });

    // A few birth clouds: sparse, spaced round the galaxy so some are always in view.
    const novas = Array.from({ length: 4 }, (_, i) => {
      const r = 0.25 + rand() * 0.35;
      return {
        r, a: (i / 4) * Math.PI * 2 + rand() * 0.9, y: gauss() * 0.05, size: 0.1 + rand() * 0.08,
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
  let building = null;

  const start = async (layer) => {
    const view = layer.querySelector('canvas.constellation');
    const gas = layer.querySelector('canvas.constellation-gas');
    const field = layer.querySelector('canvas.constellation-field');
    const near = layer.querySelector('canvas.constellation-near');
    if (!view || !gas || !field || !near) return;
    building = building || buildScene();
    scene = await building;
    const ctx = view.getContext('2d');
    const gctx = gas.getContext('2d');
    const nebula = canvas(1, 1);
    const nctx = nebula.getContext('2d');
    const fctx = field.getContext('2d');
    const cctx = near.getContext('2d');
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
      field.width = near.width = view.width; field.height = near.height = view.height;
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
      drawNear(t);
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

    // One sixth of a gas redraw: the first part clears, lays the glow and sorts the clouds far to
    // near, so each dims only what lies behind it; the last part shows the result.
    let gasTime = 0;
    let order = [];
    const drawNebula = (t, part) => {
      const w = nebula.width; const h = nebula.height; const k = w / width;
      if (part === 0) {
        gasTime = t;
        order = [];
        scene.clouds.forEach((c) => {
          const p = project(c.r, c.a, c.y, t);
          if (p) order.push({ c, p, key: c.haze ? 0 : p[2] });
        });
        order.sort((x, y) => x.key - y.key);
      }
      const from = Math.floor((order.length * part) / NEBULA_EVERY);
      const to = Math.floor((order.length * (part + 1)) / NEBULA_EVERY);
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
      drawClouds(from, to, k);
    };

    // A volume cloud is turned so the side its light comes from faces the bright core.
    const drawVolume = (g, sprite, x, y, s, flip, alpha, shade, scale) => {
      const turn = Math.atan2(height / 2 - y / scale, width / 2 - x / scale);
      const cos = Math.cos(turn); const sin = Math.sin(turn);
      g.setTransform(cos, sin, -sin * flip, cos * flip, x, y);
      g.globalCompositeOperation = 'source-over';
      g.globalAlpha = shade;
      g.drawImage(sprite.absorb, -s / 2, -s / 2, s, s);
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = alpha;
      g.drawImage(sprite.emit, -s / 2, -s / 2, s, s);
    };

    const drawClouds = (from, to, k) => {
      for (let i = from; i < to; i++) {
        const { c, p } = order[i];
        const s = c.size * p[2] * 2 * k;
        if (c.haze) {
          nctx.globalCompositeOperation = 'lighter';
          nctx.globalAlpha = c.alpha;
          nctx.drawImage(c.sprite, p[0] * k - s / 2, p[1] * k - s / 2, s, s);
        } else {
          drawVolume(nctx, c.sprite, p[0] * k, p[1] * k, s, c.flip, c.alpha, c.shade, k);
          nctx.setTransform(1, 0, 0, 1, 0, 0);
        }
      }
      nctx.globalAlpha = 1;
      nctx.globalCompositeOperation = 'lighter';
    };

    // Birth clouds, at full resolution so their fronts stay sharp, on their own canvas. They move by
    // less than a pixel in the time the gas takes to redraw, so they are redrawn only as often.
    const drawNear = (t) => {
      cctx.setTransform(1, 0, 0, 1, 0, 0);
      cctx.clearRect(0, 0, near.width, near.height);
      scene.novas.forEach((n) => {
        const p = project(n.r, n.a, n.y, t);
        if (!p) return;
        drawVolume(cctx, n.sprite, p[0] * ratio, p[1] * ratio, n.size * p[2] * 2 * ratio, n.flip, n.alpha, n.alpha, ratio);
      });
    };

    const draw = (now) => {
      const t = (now - begun) / 1000;
      if (frame % NEBULA_EVERY === 3) drawNear(t);
      drawNebula(t, frame % NEBULA_EVERY);
      frame++;

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, view.width, view.height);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.globalCompositeOperation = 'lighter';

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
