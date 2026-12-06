// Cosmic background: a slowly turning 3D nebula of gas clouds and stars, drawn with the 2D canvas.
// Everything is placed from the seed, so the same seed always gives the same sky. Moving the pointer
// or a finger across it highlights the nearest constellation. Capped at 30 frames a second. The gas
// moves by at most two pixels a second, so it is drawn at half resolution, a 24th at a time so no
// single frame carries it, then sharpened (in a worker where the page allows one) onto its own
// canvas, which the browser scales up. The cloud sprites are marched at a lower resolution still,
// then enlarged and sharpened. A still field
// of faint distant stars has its own canvas, drawn only when the size changes, and the birth clouds
// have another, redrawn with the gas.
(() => {
  const FRAME_MS = 1000 / 30;
  const NEBULA_EVERY = 24;
  const NEBULA_SCALE = 0.5;
  const GAS_SCALE = 0.5;
  const NEAR_EVERY = 6;
  const FLIGHT_SCALE = 0.25;
  const OCCLUDE_CELL = 64;
  const MAX_PIXELS = 2200000;
  const TILT = 1.05;
  const CAMERA = 2.2;
  const TURN = (2 * Math.PI) / 1800 * 0.8;
  const BREATHE_SECONDS = 240;
  const HIGHLIGHT_PX = 120;
  const POINTER_IDLE_MS = 2500;
  // How strongly the enlarged gas is sharpened.
  const SHARPEN = 1.2;
  // The camera drifts slowly, so nearer clouds and stars slide past farther ones.
  const DRIFT = 0.06;
  // The opening: a singularity holds until the clouds are built, then collapses and bursts out. It
  // plays every time the script starts (each full page load). A galaxy mounted again while the script
  // is still running, as on a site that swaps pages in place, shows straight away. The galaxy's clock
  // is kept for the session, so it carries on turning from where the last page left it.
  const CLOCK_KEY = 'constellationbg:clock';
  let openingPlayed = false; // in this run of the script
  const session = {
    get: (key) => { try { return window.sessionStorage.getItem(key); } catch (e) { return null; } },
    set: (key, value) => { try { window.sessionStorage.setItem(key, value); } catch (e) { /* not allowed */ } },
  };
  const HOLD_MIN_MS = 1200; const HOLD_MAX_MS = 10000; const COLLAPSE_MS = 600; const BURST_MS = 2200;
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

  // Lets the page get on with other work between the slower steps of building the scene.
  const breathe = () => new Promise((resolve) => { setTimeout(resolve, 0); });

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

  // Doubles an image's size (n by n, with the given number of channels), filling in between pixels.
  const enlarge = (src, n, channels) => {
    const m = n * 2;
    const out = new Float32Array(m * m * channels);
    for (let y = 0; y < m; y++) {
      const sy = Math.min(n - 1, Math.max(0, (y - 0.5) / 2)); const y0 = Math.floor(sy); const y1 = Math.min(n - 1, y0 + 1); const fy = sy - y0;
      for (let x = 0; x < m; x++) {
        const sx = Math.min(n - 1, Math.max(0, (x - 0.5) / 2)); const x0 = Math.floor(sx); const x1 = Math.min(n - 1, x0 + 1); const fx = sx - x0;
        for (let c = 0; c < channels; c++) {
          const top = src[(y0 * n + x0) * channels + c] * (1 - fx) + src[(y0 * n + x1) * channels + c] * fx;
          const bottom = src[(y1 * n + x0) * channels + c] * (1 - fx) + src[(y1 * n + x1) * channels + c] * fx;
          out[(y * m + x) * channels + c] = top + (bottom - top) * fy;
        }
      }
    }
    return out;
  };

  // An unsharp mask: each pixel pushed away from the blur of its neighbours, by the given amount,
  // which brings back crisp edges after enlarging.
  const sharpen = (img, n, channels, amount = 1) => {
    const blur = new Float32Array(img.length);
    const tmp = new Float32Array(img.length);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const l = Math.max(0, x - 1); const r = Math.min(n - 1, x + 1);
        for (let c = 0; c < channels; c++) {
          tmp[(y * n + x) * channels + c] = (img[(y * n + l) * channels + c] + 2 * img[(y * n + x) * channels + c] + img[(y * n + r) * channels + c]) / 4;
        }
      }
    }
    for (let y = 0; y < n; y++) {
      const u = Math.max(0, y - 1); const d = Math.min(n - 1, y + 1);
      for (let x = 0; x < n; x++) {
        for (let c = 0; c < channels; c++) {
          blur[(y * n + x) * channels + c] = (tmp[(u * n + x) * channels + c] + 2 * tmp[(y * n + x) * channels + c] + tmp[(d * n + x) * channels + c]) / 4;
        }
      }
    }
    for (let i = 0; i < img.length; i++) img[i] = Math.max(0, img[i] + (img[i] - blur[i]) * amount);
    return img;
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
  // Returns the pixels of two sprites: the absorbing body (its alpha; its colour is look.dark), drawn
  // over what is behind, and the glow (RGBA), added on top; and the cover map. It needs no page, so it
  // runs in a worker too; pause() lets the page breathe when it runs on the page's own thread.
  const volumePixels = async (n3, rand, look, pause) => {
    const N = look.size; const D = look.depth;
    const px = 2 / N; const dz = 2 / D; const plane = N * N;
    const { shape, warp, bump } = look;
    const ox = rand() * 100; const oy = rand() * 100; const oz = rand() * 100;
    const reach = (warp + bump) * 0.35 + 0.05;
    // The push is smooth, so it is worked out on a grid four times coarser across and filled in
    // between, which saves most of the cost.
    const G = 4; const M = Math.ceil(N / G) + 1;
    const push = new Float32Array(M * M * D * 3);
    for (let z = 0; z < D; z++) {
      const w = (z + 0.5) * dz - 1;
      for (let gy = 0; gy < M; gy++) {
        const v = (gy * G + 0.5) * px - 1;
        for (let gx = 0; gx < M; gx++) {
          const u = (gx * G + 0.5) * px - 1;
          const k = ((z * M + gy) * M + gx) * 3;
          push[k] = (n3(ox + u * 1.4, oy + v * 1.4, oz + w * 1.4, 2) - 0.47) * warp;
          push[k + 1] = (n3(ox + 7.1 + u * 1.4, oy + 3.4 + v * 1.4, oz + 1.9 + w * 1.4, 2) - 0.47) * warp;
          push[k + 2] = (n3(ox + 2.3 + u * 1.4, oy + 9.6 + v * 1.4, oz + 5.2 + w * 1.4, 2) - 0.47) * warp;
        }
      }
    }
    const rho = new Float32Array(plane * D);
    const halo = new Float32Array(plane * D);
    for (let z = 0; z < D; z++) {
      const w = (z + 0.5) * dz - 1;
      for (let y = 0; y < N; y++) {
        const v = (y + 0.5) * px - 1;
        const gy = Math.floor(y / G); const fy = (y - gy * G) / G;
        for (let x = 0; x < N; x++) {
          const u = (x + 0.5) * px - 1;
          if (shape(u, v, w) < -reach) continue;
          const gx = Math.floor(x / G); const fx = (x - gx * G) / G;
          const k00 = ((z * M + gy) * M + gx) * 3; const k10 = k00 + 3; const k01 = k00 + M * 3; const k11 = k01 + 3;
          const a00 = (1 - fx) * (1 - fy); const a10 = fx * (1 - fy); const a01 = (1 - fx) * fy; const a11 = fx * fy;
          const wu = u + push[k00] * a00 + push[k10] * a10 + push[k01] * a01 + push[k11] * a11;
          const wv = v + push[k00 + 1] * a00 + push[k10 + 1] * a10 + push[k01 + 1] * a01 + push[k11 + 1] * a11;
          const ww = w + push[k00 + 2] * a00 + push[k10 + 2] * a10 + push[k01 + 2] * a01 + push[k11 + 2] * a11;
          let s = shape(wu, wv, ww) + (n3(ox + 40 + wu * 3, oy + wv * 3, oz + ww * 3, 4) - 0.47) * bump;
          // Striations along the flow: the gas boiled off the lit face streams away from the light
          // (Mizuta et al. 2006), so the fine structure is drawn out along it. Noise stretched along
          // that direction, its ridges sharpened, lays strands through the gas and frays its edge a little.
          let strands = 1;
          if (look.streak && s > -0.1) {
            const ridge = clamp(1 - Math.abs(n3(ox + 80 + wu * 1.1, oy + wv * 7, oz + ww * 7, 3) - 0.47) * 4);
            s += (ridge ** 6 - 0.15) * look.streak * 0.12;
            strands = 1 - look.streak * (1 - ridge ** 3);
          }
          const edge = clamp((1 - Math.max(Math.abs(u), Math.abs(v))) * 7) * clamp((u + 1.05) * 2.2);
          const i = z * plane + y * N + x;
          if (s > 0) rho[i] = clamp(s / look.soft) ** 0.8 * strands * edge;
          // Just outside: a thin halo of gas boiling off the surface, which glows where the light reaches it.
          else if (look.haloGain) halo[i] = Math.exp(s / 0.05) * edge;
        }
      }
      if (z % 3 === 2) await pause();
    }
    // The core's light at each point, after the gas between it and the core has taken its share.
    const light = new Float32Array(plane * D);
    for (let z = 0; z < D; z++) {
      for (let y = 0; y < N; y++) {
        let depth = 0;
        for (let x = N - 1; x >= 0; x--) {
          const i = z * plane + y * N + x;
          light[i] = Math.exp(-depth);
          depth += rho[i] * px * look.sigmaLight;
        }
      }
    }
    const { rim, body, dark } = look;
    const cool = look.halo || rim;
    // Light added (red, green, blue) and light let through, per pixel.
    const glow = new Float32Array(plane * 3);
    const cover = new Float32Array(plane);
    for (let i = 0; i < plane; i++) {
      let through = 1; let lit = 0; let own = 0; let boil = 0;
      for (let z = 0; z < D; z++) {
        const k = z * plane + i;
        const r = rho[k];
        if (halo[k]) boil += through * halo[k] * light[k] * dz;
        if (!r) continue;
        lit += through * r * light[k] * look.sigmaLight * dz;
        own += through * r * (0.3 + 0.7 * light[k]) * dz;
        through *= Math.exp(-look.sigmaView * r * dz);
      }
      const fl = 1 - Math.exp(-lit * look.rimGain);
      const fo = 1 - Math.exp(-own * look.bodyGain);
      const fh = 1 - Math.exp(-boil * (look.haloGain || 0));
      for (let c = 0; c < 3; c++) glow[i * 3 + c] = rim[c] * fl + body[c] * fo + cool[c] * fh;
      cover[i] = 1 - through;
    }
    // The volume is marched at a lower resolution, which costs far less, then enlarged and sharpened.
    const S = N * 2;
    const big = sharpen(enlarge(glow, N, 3), S, 3, look.sharpen);
    const bigCover = sharpen(enlarge(cover, N, 1), S, 1, look.sharpen);
    const emit = new Uint8ClampedArray(S * S * 4); const absorb = new Uint8ClampedArray(S * S);
    for (let i = 0; i < S * S; i++) {
      const cr = big[i * 3]; const cg = big[i * 3 + 1]; const cb = big[i * 3 + 2];
      const a = Math.min(1, Math.max(cr, cg, cb) / 255);
      const j = i * 4;
      if (a > 0) { emit[j] = cr / a; emit[j + 1] = cg / a; emit[j + 2] = cb / a; emit[j + 3] = a * 255; }
      absorb[i] = clamp(bigCover[i]) * 255;
    }
    // What the cloud covers, kept so the stars behind it can be dimmed.
    for (let i = 0; i < plane; i++) cover[i] = clamp(cover[i]);
    return { absorb, emit, cover, N, dark: dark.slice() };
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

  // The brightness of each pixel of an RGBA image.
  const brightness = (px, w, h) => {
    const luma = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) luma[i] = px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11;
    return luma;
  };

  // An unsharp mask on rows from..to of an RGBA image, in place: each pixel's brightness is pushed
  // away from the blur of its neighbours', and the difference added to each colour. The brightness is
  // read from a copy taken before any change, so the result doesn't feed back into itself.
  // The 3x3 blur is [1, 2, 1] across, then down: each brightness row is blurred across once, and the
  // last three are kept and blurred down. The sums are exact, so this matches the full 3x3 kernel.
  const unsharp = (px, w, h, amount, luma, from = 0, to = h) => {
    const across = (y, out) => {
      const row = Math.min(h - 1, Math.max(0, y)) * w;
      if (w === 1) { out[0] = 4 * luma[row]; return out; }
      out[0] = 3 * luma[row] + luma[row + 1];
      for (let x = 1; x < w - 1; x++) out[x] = luma[row + x - 1] + 2 * luma[row + x] + luma[row + x + 1];
      out[w - 1] = luma[row + w - 2] + 3 * luma[row + w - 1];
      return out;
    };
    let up = across(from - 1, new Float64Array(w));
    let mid = across(from, new Float64Array(w));
    let down = new Float64Array(w);
    for (let y = from; y < to; y++) {
      across(y + 1, down);
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const lift = (luma[row + x] - (up[x] + 2 * mid[x] + down[x]) / 16) * amount;
        const i = (row + x) * 4;
        px[i] += lift; px[i + 1] += lift; px[i + 2] += lift;
      }
      const spare = up; up = mid; mid = down; down = spare;
    }
  };

  // A worker that runs the unsharp mask off the page's own thread. Returns null where workers
  // can't be made, as on sites whose security policy forbids them.
  const sharpenWorker = () => {
    try {
      const code = `const brightness = ${brightness.toString()};
        const unsharp = ${unsharp.toString()};
        onmessage = (e) => {
          const { data, w, h, amount } = e.data;
          const px = new Uint8ClampedArray(data);
          unsharp(px, w, h, amount, brightness(px, w, h));
          postMessage({ data: px.buffer, w, h }, [px.buffer]);
        };`;
      return new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
    } catch (e) {
      return null;
    }
  };

  // The galaxy, in world units: a disc of radius about 1 in the x-z plane, with two spiral arms.
  // Everything is placed at once; the volume clouds are slow to build, so their sprites are filled
  // in afterwards (see growClouds), and each cloud shows as soon as its sprite is ready.
  const buildScene = () => {
    const rand = random(settings.seed);
    // The noise draws on its own stream of the seed, so changing it doesn't move the rest of the sky.
    const fbm = noiseField(random(settings.seed ^ 0x85ebca6b));
    // So do the turns of the clouds.
    const flipRand = random(settings.seed ^ 0x165667b1);
    const gauss = () => (rand() + rand() + rand() - 1.5) / 1.5;
    const armAngle = (r) => Math.floor(rand() * 2) * Math.PI + r * 2.6 + gauss() * 0.35;
    const c = settings.colors;

    // Sprites for each kind of cloud; the volume ones start empty.
    const sprites = { old: Array(5).fill(null), young: Array(5).fill(null), forming: Array(4).fill(null), dust: Array(4).fill(null), nova: Array(3).fill(null) };
    // A wispy haze behind everything.
    sprites.diffusing = [cloudSprite(fbm, rand, c.diffusing, 192), cloudSprite(fbm, rand, c.diffusing, 192)];
    sprites.birth = glowSprite(c.star_birth, 48, 0.12);
    sprites.stars = SPECTRAL.map(([hex]) => glowSprite(hex));
    sprites.spikes = SPECTRAL.map(([hex]) => [spikeSprite(hex), spikeSprite(hex, 128, true)]);

    const clouds = [];
    // The haze adds light; each volume cloud dims what is behind it by its depth, then adds its glow.
    const cloud = (role, r, a, y, size, alpha, shade) => clouds.push({
      r, a, y, size, alpha: alpha * (0.7 + rand() * 0.3), shade,
      role, pick: Math.floor(rand() * sprites[role].length), haze: role === 'diffusing',
      flip: flipRand() < 0.5 ? -1 : 1,
    });
    for (let i = 0; i < 12; i++) {
      cloud('diffusing', 0.3 + rand() * 0.9, rand() * Math.PI * 2, gauss() * 0.08, 0.9 + rand() * 0.5, 0.18, 0);
    }
    // The volume clouds come in complexes: clumps gathered round a centre on an arm, clumps within
    // clumps (Combes 1998). Many small clouds rather than a few large ones keep their detail near the
    // screen's own.
    const complexes = (role, count, members, rMin, rMax, spread, sMin, sMax, alpha, shade) => {
      for (let i = 0; i < count; i++) {
        const r0 = rMin + rand() * (rMax - rMin); const a0 = armAngle(r0); const y0 = gauss() * 0.06;
        for (let j = 0; j < members; j++) {
          const r = Math.max(0.08, r0 + gauss() * spread);
          cloud(role, r, a0 + (gauss() * spread) / r0, y0 + gauss() * spread * 0.4, sMin + rand() * (sMax - sMin), alpha, shade);
        }
      }
    };
    complexes('old', 14, 7, 0.45, 1.0, 0.09, 0.13, 0.24, 0.45, 0.5);
    complexes('young', 16, 7, 0.12, 0.7, 0.08, 0.11, 0.21, 0.5, 0.5);
    complexes('dust', 6, 3, 0.2, 0.9, 0.06, 0.14, 0.26, 0.9, 0.95);
    complexes('forming', 10, 3, 0.15, 0.75, 0.04, 0.07, 0.13, 0.6, 0.4);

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
        r, a: (i / 4) * Math.PI * 2 + rand() * 0.9, y: gauss() * 0.05, size: 0.15 + rand() * 0.1,
        alpha: 0.8 + rand() * 0.2, role: 'nova', pick: Math.floor(rand() * 3), flip: rand() < 0.5 ? -1 : 1,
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
    // The nearest are picked by keeping the closest few in order while passing over the stars once
    // (ties go to the earlier star), on squared distances between positions worked out once.
    const constellations = [];
    const taken = new Uint8Array(stars.length);
    const xs = new Float64Array(stars.length); const ys = new Float64Array(stars.length); const zs = new Float64Array(stars.length);
    stars.forEach((s, i) => { xs[i] = s.r * Math.cos(s.a); ys[i] = s.y; zs[i] = s.r * Math.sin(s.a); });
    const gap2 = (i, j) => {
      const dx = xs[i] - xs[j]; const dy = ys[i] - ys[j]; const dz = zs[i] - zs[j];
      return dx * dx + dy * dy + dz * dz;
    };
    const best = new Int32Array(6); const bestGap = new Float64Array(6);
    stars.forEach((anchor, index) => {
      if (taken[index] || rand() > 0.12) return;
      const want = 4 + Math.floor(rand() * 3);
      let count = 0;
      for (let i = 0; i < stars.length; i++) {
        if (taken[i]) continue;
        const d = gap2(index, i);
        if (count === want && d >= bestGap[count - 1]) continue;
        let k = count < want ? count++ : count - 1;
        while (k > 0 && bestGap[k - 1] > d) { best[k] = best[k - 1]; bestGap[k] = bestGap[k - 1]; k--; }
        best[k] = i; bestGap[k] = d;
      }
      const near = Array.from(best.subarray(0, count));
      if (near.length < 3) return;
      near.forEach((i) => { taken[i] = 1; });
      const edges = [];
      const joined = [near[0]];
      while (joined.length < near.length) {
        let link = null;
        joined.forEach((i) => near.forEach((j) => {
          if (joined.includes(j)) return;
          const d = gap2(i, j);
          if (!link || d < link[2]) link = [i, j, d];
        }));
        edges.push([link[0], link[1]]);
        joined.push(link[1]);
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

  // The volume clouds' jobs, in order, birth clouds first, each with its look, from the seed and the
  // colours; and the noise and random stream they share.
  const cloudPlan = (seed, colors, counts) => {
    const n3 = noiseField3(random(seed ^ 0x27d4eb2f));
    const shapeRand = random(seed ^ 0x9e3779b9);
    const c = colors;
    // The core's light, which the clouds' glowing skins take on, and the cool glow of the gas boiling
    // off them.
    const starlight = mix(rgb(c.star_birth), [255, 240, 220], 0.4);
    const boiling = mix(rgb(c.young), [200, 228, 255], 0.45);
    const dark = mix(rgb(c.glow), rgb(c.star_birth), 0.06).map((v) => Math.round(v * 0.6));
    const birthColor = rgb(c.star_birth);
    const jobs = [];
    // Birth clouds: pillars and globules of gas in the Star Birth colour, their skins a pale gold.
    for (let i = 0; i < 3; i++) {
      jobs.push(['nova', i, {
        size: 144, depth: 16, sharpen: 1.2, warp: 0.5, bump: 0.4, streak: 0.3, soft: 0.1, sigmaLight: 22, sigmaView: 4,
        rimGain: 1.2, bodyGain: 0.6, haloGain: 1.6, rim: mix(birthColor, [255, 244, 200], 0.7),
        body: birthColor.map((v) => v * 0.45), halo: boiling, dark: birthColor.map((v) => Math.round(v * 0.2)),
        shape: pillarShape(shapeRand),
      }]);
    }
    // Dust lanes: dark, thick with dust, lit in the Star Birth colour where the core's light reaches them.
    for (let i = 0; i < 4; i++) {
      jobs.push(['dust', i, {
        size: 96, depth: 12, sharpen: 1.2, warp: 0.5, bump: 0.45, streak: 0.4, soft: 0.08, sigmaLight: 30, sigmaView: 10,
        rimGain: 0.5, bodyGain: 0.3, haloGain: 0.6, rim: mix(birthColor, [255, 236, 200], 0.25), body: dark,
        halo: birthColor, dark, shape: laneShape(shapeRand),
      }]);
    }
    for (const [role, warmth] of [['young', 0.4], ['old', 0.45], ['forming', 0.55]]) {
      for (let i = 0; i < counts[role]; i++) {
        jobs.push([role, i, {
          size: 88, depth: 12, sharpen: 1.2, warp: 0.6, bump: 0.5, streak: 0.4, soft: 0.1, sigmaLight: 20, sigmaView: 4,
          rimGain: 0.6, bodyGain: 0.35, haloGain: 0.9, rim: mix(rgb(c[role]), starlight, warmth), body: rgb(c[role]),
          halo: mix(rgb(c[role]), [200, 228, 255], 0.35), dark, shape: clumpShape(shapeRand),
        }]);
      }
    }
    return { n3, shapeRand, jobs };
  };

  // Builds the volume clouds in order, handing each one's pixels to done(role, index, pixels). Jobs in
  // skip ("role:index") are passed over, though their draws on the random stream are still made, so
  // the rest come out as they would have.
  const generateClouds = async (seed, colors, counts, skip, pause, done) => {
    const { n3, shapeRand, jobs } = cloudPlan(seed, colors, counts);
    for (const [role, i, look] of jobs) {
      if (skip.has(`${role}:${i}`)) { shapeRand(); shapeRand(); shapeRand(); continue; }
      await done(role, i, await volumePixels(n3, shapeRand, look, pause));
      await pause();
    }
  };

  // The source of everything the cloud builder runs, for the worker. Its hash names the cache, so a
  // change to the builder leaves the old clouds behind.
  const CLOUD_CODE = `const NOISE3_SCALE = ${NOISE3_SCALE};
    const random = ${random}; const rgb = ${rgb}; const mix = ${mix}; const clamp = ${clamp};
    const noiseField3 = ${noiseField3}; const clumpShape = ${clumpShape}; const tubes = ${tubes};
    const laneShape = ${laneShape}; const pillarShape = ${pillarShape}; const enlarge = ${enlarge};
    const sharpen = ${sharpen}; const volumePixels = ${volumePixels}; const cloudPlan = ${cloudPlan};
    const generateClouds = ${generateClouds};`;
  const cloudCodeHash = (() => {
    let h = 0x811c9dc5;
    for (let i = 0; i < CLOUD_CODE.length; i++) { h ^= CLOUD_CODE.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return h.toString(36);
  })();

  // A worker that builds the clouds off the page's own thread, posting each as it is done. Null where
  // workers can't be made.
  const cloudWorker = () => {
    try {
      const code = `${CLOUD_CODE}
        onmessage = async (e) => {
          const { seed, colors, counts, skip } = e.data;
          await generateClouds(seed, colors, counts, new Set(skip), () => null, (role, i, px) => {
            postMessage({ role, i, px }, [px.absorb.buffer, px.emit.buffer, px.cover.buffer]);
          });
          postMessage({ done: true });
        };`;
      return new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
    } catch (e) {
      return null;
    }
  };

  // Clouds kept between visits, in IndexedDB, under the builder's hash, the seed and the colours.
  // Anything kept under another name is cleared out. Every step gives up quietly where storage isn't
  // allowed, and the whole of it after CACHE_WAIT_MS, so a stuck database never holds up the clouds.
  const CACHE_WAIT_MS = 1500;
  const cloudCache = (name) => Promise.race([
    openCloudCache(name),
    new Promise((resolve) => { setTimeout(() => resolve({ kept: new Map(), put: () => {} }), CACHE_WAIT_MS); }),
  ]);
  const openCloudCache = async (name) => {
    const ask = (request) => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    try {
      const open = indexedDB.open('constellationbg', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('clouds');
      const db = await ask(open);
      const store = (mode) => db.transaction('clouds', mode).objectStore('clouds');
      const keys = await ask(store('readonly').getAllKeys());
      const stale = keys.filter((k) => !String(k).startsWith(`${name}|`));
      if (stale.length) { const st = store('readwrite'); stale.forEach((k) => st.delete(k)); }
      const kept = new Map();
      await Promise.all(keys.filter((k) => String(k).startsWith(`${name}|`)).map(async (k) => {
        kept.set(String(k).slice(name.length + 1), await ask(store('readonly').get(k)));
      }));
      return { kept, put: (job, px) => { try { store('readwrite').put(px, `${name}|${job}`); } catch (e) { /* full or closed */ } } };
    } catch (e) {
      return { kept: new Map(), put: () => {} };
    }
  };

  // The sprites for a cloud's pixels.
  const spritesFor = (px) => {
    const S = px.N * 2;
    const absorb = canvas(S, S); const emit = canvas(S, S);
    const body = new ImageData(S, S);
    for (let i = 0; i < S * S; i++) {
      body.data[i * 4] = px.dark[0]; body.data[i * 4 + 1] = px.dark[1]; body.data[i * 4 + 2] = px.dark[2];
      body.data[i * 4 + 3] = px.absorb[i];
    }
    absorb.getContext('2d').putImageData(body, 0, 0);
    emit.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px.emit), S, S), 0, 0);
    return { absorb, emit, cover: px.cover, N: px.N };
  };

  // Fills the volume clouds' sprite slots: those kept from an earlier visit at once, the rest built
  // in a worker (or, failing that, in short steps on the page's own thread), birth clouds first. Each
  // cloud appears as soon as its sprite is ready.
  const growClouds = async (sprites) => {
    const roles = ['nova', 'dust', 'young', 'old', 'forming'];
    const counts = Object.fromEntries(roles.map((r) => [r, sprites[r].length]));
    const { seed, colors } = settings;
    const cache = await cloudCache(`${cloudCodeHash}|${seed}|${JSON.stringify(colors)}`);
    const have = new Set();
    const place = (role, i, px) => {
      const sprite = spritesFor(px);
      sprite.born = performance.now();
      sprites[role][i] = sprite;
      have.add(`${role}:${i}`);
    };
    roles.forEach((role) => sprites[role].forEach((_, i) => {
      const px = cache.kept.get(`${role}:${i}`);
      if (px && px.absorb && px.emit && px.cover) place(role, i, px);
    }));
    const total = roles.reduce((n, r) => n + counts[r], 0);
    if (have.size === total) return;
    const made = (role, i, px) => { cache.put(`${role}:${i}`, px); place(role, i, px); };
    const onPage = () => generateClouds(seed, colors, counts, new Set(have), breathe, made);
    const worker = cloudWorker();
    if (!worker) { await onPage(); return; }
    await new Promise((resolve) => {
      worker.onmessage = (e) => {
        if (e.data.done) { worker.terminate(); resolve(); return; }
        made(e.data.role, e.data.i, e.data.px);
      };
      // If the worker fails, the page builds whatever it hadn't finished.
      worker.onerror = (e) => { e.preventDefault(); worker.terminate(); onPage().then(resolve); };
      worker.postMessage({ seed, colors, counts, skip: [...have] });
    });
  };

  let scene = null;

  const start = (layer) => {
    const view = layer.querySelector('canvas.constellation');
    const gas = layer.querySelector('canvas.constellation-gas');
    const field = layer.querySelector('canvas.constellation-field');
    const near = layer.querySelector('canvas.constellation-near');
    if (!view || !gas || !field || !near) return;
    if (!scene) {
      scene = buildScene();
      scene.ready = growClouds(scene.sprites);
    }
    const ctx = view.getContext('2d');
    // Each gas redraw fades in over the last, so the clouds glide rather than step. Three gas canvases
    // take turns: the upper one fades in over the lower one by its CSS opacity, which the browser blends
    // more finely than a canvas can, and the spare one, hidden, takes the next redraw whenever it is
    // ready. Once the upper one is fully in, the three swap roles by CSS alone, so no frame ever shows a
    // canvas being written or the swap half done, and the gas moves the same amount every frame.
    const gasBox = document.createElement('div');
    gasBox.style.cssText = 'position:absolute;inset:0;isolation:isolate';
    gas.before(gasBox);
    const extra = () => { const c = document.createElement('canvas'); c.className = gas.className; return c; };
    const gctx2 = (c) => c.getContext('2d');
    let lower = gas; let upper = extra(); let spare = extra();
    gasBox.append(lower, upper, spare);
    const gasCanvases = [lower, upper, spare];
    let fadeFrom = -Infinity;   // the frame the upper canvas began to fade in
    let spareFrom = null;       // the frame the spare canvas was given the next redraw
    const opacity = new Map();
    const setOpacity = (el, value) => {
      const shown = value >= 1 ? '' : String(Math.round(value * 10000) / 10000);
      if (opacity.get(el) !== shown) { el.style.opacity = shown; opacity.set(el, shown); }
    };
    const stack = () => {
      lower.style.zIndex = '0'; upper.style.zIndex = '1'; spare.style.zIndex = '-1';
      setOpacity(lower, 1); setOpacity(spare, 0);
    };
    stack();
    const swapGas = () => {
      [lower, upper, spare] = [upper, spare, lower];
      stack();
      fadeFrom = frame; spareFrom = null;
    };
    const nebula = canvas(1, 1);
    const nctx = nebula.getContext('2d');
    // The gas, copied to the gas canvas's size, then sharpened, in a worker where the page allows
    // one, so the drawing never waits for it; otherwise a band of rows each frame.
    const big = canvas(1, 1);
    const bctx = big.getContext('2d', { willReadFrequently: true });
    let ready = null; let soft = null; let softLuma = null; let sharpRow = 0; let busy = false;
    const worker = sharpenWorker();
    if (worker) {
      worker.onmessage = (e) => { ready = new ImageData(new Uint8ClampedArray(e.data.data), e.data.w, e.data.h); busy = false; };
      worker.onerror = () => { worker.terminate(); workerFailed = true; busy = false; };
    }
    let workerFailed = !worker;
    const sharpenGas = () => {
      // A worker still busy with the last one would drop this, so don't read the gas back for it.
      if (!workerFailed && busy) return;
      const w = big.width; const h = big.height;
      bctx.drawImage(nebula, 0, 0, w, h);
      const image = bctx.getImageData(0, 0, w, h);
      if (!workerFailed) {
        busy = true;
        worker.postMessage({ data: image.data.buffer, w, h, amount: SHARPEN }, [image.data.buffer]);
      } else {
        soft = image; softLuma = brightness(image.data, w, h); sharpRow = 0;
      }
    };
    const sharpenRows = (count) => {
      if (!soft || sharpRow >= soft.height) return;
      const end = Math.min(soft.height, sharpRow + count);
      unsharp(soft.data, soft.width, soft.height, SHARPEN, softLuma, sharpRow, end);
      sharpRow = end;
      if (end === soft.height) { ready = soft; soft = null; }
    };
    const fctx = field.getContext('2d');
    const glow = rgb(settings.colors.glow);

    let width = 0; let height = 0; let ratio = 1; let focal = 1;
    let frame = 0; let last = 0; let begun = 0; let onScreen = true;
    const pointer = { x: 0, y: 0, at: -Infinity };

    const resize = () => {
      const box = view.getBoundingClientRect();
      width = box.width; height = box.height;
      // A hidden layer (such as one in a closed product view) has no size: nothing is drawn until it has.
      if (width < 1 || height < 1) return;
      ratio = Math.min(window.devicePixelRatio || 1, 1.5);
      if (width * height * ratio * ratio > MAX_PIXELS) ratio = Math.sqrt(MAX_PIXELS / (width * height));
      view.width = Math.max(1, Math.round(width * ratio));
      view.height = Math.max(1, Math.round(height * ratio));
      nebula.width = Math.max(1, Math.round(view.width * NEBULA_SCALE));
      nebula.height = Math.max(1, Math.round(view.height * NEBULA_SCALE));
      const gw = Math.max(1, Math.round(view.width * GAS_SCALE)); const gh = Math.max(1, Math.round(view.height * GAS_SCALE));
      big.width = gw; big.height = gh;
      gasCanvases.forEach((c) => { c.width = gw; c.height = gh; });
      soft = null; ready = null;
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
      redrawAll();
    };

    const redrawAll = () => {
      if (width < 1 || height < 1) return;
      const t = (performance.now() - begun) / 1000;
      for (let part = 0; part < NEBULA_EVERY; part++) drawNebula(t, part);
      [lower, upper].forEach((c) => gctx2(c).drawImage(nebula, 0, 0, c.width, c.height));
      fadeFrom = -Infinity; spareFrom = null; ready = null;
      setOpacity(upper, (NEBULA_EVERY - 0.5) / NEBULA_EVERY);
      drawNear(t);
      frame = 0;
    };

    // World position after the turn and breathing, tilted towards the viewer and projected.
    // During the burst (burst < 1) everything flies out from the core to its place, swirling a little,
    // the inner parts settling first.
    let burst = 1;
    const project = (r, a, y, t) => {
      let grow = 1;
      if (burst < 1) {
        const f = 1 - (1 - clamp((burst - 0.3 * Math.min(1, r / 1.2)) / 0.7)) ** 3;
        a -= (1 - f) * 1.4; r *= f; y *= f; grow = 0.3 + 0.7 * f;
      }
      const breathe = 1 + 0.04 * Math.sin((2 * Math.PI * t) / BREATHE_SECONDS);
      const angle = a + (TURN / (0.3 + r)) * t;
      const x = r * breathe * Math.cos(angle);
      const z = r * breathe * Math.sin(angle);
      const ty = y * Math.cos(TILT) - z * Math.sin(TILT);
      const tz = y * Math.sin(TILT) + z * Math.cos(TILT);
      const depth = CAMERA - tz;
      if (depth < 0.2) return null;
      const scale = focal / depth;
      const camX = DRIFT * Math.sin((2 * Math.PI * t) / 97);
      const camY = DRIFT * 0.7 * Math.sin((2 * Math.PI * t) / 131 + 1);
      return [width / 2 + (x - camX) * scale, height / 2 - (ty - camY) * scale, scale * grow];
    };

    // Whether a sprite of side s centred on p, turned any way, reaches the screen: half its diagonal,
    // and a pixel or two for smoothing, from the edges.
    const reaches = (p, s) => {
      const reach = s * 0.71 + 2;
      return p[0] + reach >= 0 && p[0] - reach <= width && p[1] + reach >= 0 && p[1] - reach <= height;
    };

    // One sixth of a gas redraw: the first part clears, lays the glow and sorts the clouds far to
    // near, so each dims only what lies behind it; the last part shows the result.
    let gasTime = 0;
    let order = [];
    let gasCore = [0, 0];
    const drawNebula = (t, part, direct = false) => {
      const w = nebula.width; const h = nebula.height; const k = w / width;
      if (part === 0) {
        gasTime = t;
        gasCore = project(0, 0, 0, t);
        order = [];
        scene.clouds.forEach((c) => {
          const p = project(c.r, c.a, c.y, t);
          if (p && reaches(p, c.size * p[2] * 2)) order.push({ c, p, key: c.haze ? 0 : p[2] });
        });
        order.sort((x, y) => x.key - y.key);
      }
      const from = Math.floor((order.length * part) / NEBULA_EVERY);
      const to = Math.floor((order.length * (part + 1)) / NEBULA_EVERY);
      if (part > 0) {
        drawClouds(from, to, k);
        if (part === NEBULA_EVERY - 1 && !direct) {
          // This redraw is done: sharpen it (it goes to the spare canvas once it is ready).
          sharpenGas();
        }
        return;
      }
      nctx.globalCompositeOperation = 'source-over';
      nctx.fillStyle = '#000';
      nctx.fillRect(0, 0, w, h);
      const gx = gasCore[0] * k; const gy = gasCore[1] * k;
      const grad = nctx.createRadialGradient(gx, gy, 0, gx, gy, Math.max(w, h) * 0.75);
      grad.addColorStop(0, `rgba(${glow[0]},${glow[1]},${glow[2]},1)`);
      grad.addColorStop(1, `rgba(${glow[0]},${glow[1]},${glow[2]},0)`);
      nctx.fillStyle = grad;
      nctx.fillRect(0, 0, w, h);
      drawClouds(from, to, k);
    };

    // A volume cloud is turned so the side its light comes from faces the bright core.
    const drawVolume = (g, sprite, x, y, s, flip, alpha, shade, scale, core) => {
      // A cloud whose sprite has just been built fades in.
      const fresh = clamp((performance.now() - sprite.born) / 1500);
      alpha *= fresh; shade *= fresh;
      const turn = Math.atan2(core[1] - y / scale, core[0] - x / scale);
      // While the clouds fly, one drawn much smaller than its sprite is drawn from a half-size copy,
      // which costs far less.
      if (burst < 1 && s < sprite.absorb.width * 0.6) {
        if (!sprite.half) {
          const h = Math.ceil(sprite.absorb.width / 2);
          const absorb = canvas(h, h); const emit = canvas(h, h);
          absorb.getContext('2d').drawImage(sprite.absorb, 0, 0, h, h);
          emit.getContext('2d').drawImage(sprite.emit, 0, 0, h, h);
          sprite.half = { absorb, emit };
        }
        sprite = { absorb: sprite.half.absorb, emit: sprite.half.emit };
      }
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
        // Clouds the camera is passing through fade away, rather than filling the view with a blur.
        const near = clamp((focal / p[2] - 1.15) / 0.45);
        if (near <= 0) continue;
        const sprite = scene.sprites[c.role][c.pick];
        if (!sprite) continue;
        if (c.haze) {
          nctx.globalCompositeOperation = 'lighter';
          nctx.globalAlpha = c.alpha * near;
          nctx.drawImage(sprite, p[0] * k - s / 2, p[1] * k - s / 2, s, s);
        } else {
          drawVolume(nctx, sprite, p[0] * k, p[1] * k, s, c.flip, c.alpha * near, c.shade * near, k, gasCore);
          nctx.setTransform(1, 0, 0, 1, 0, 0);
        }
      }
      nctx.globalAlpha = 1;
      nctx.globalCompositeOperation = 'lighter';
    };

    // Birth clouds, at full resolution so their fronts stay sharp, on their own canvas. They move by
    // less than a pixel in the time the gas takes to redraw, so they are redrawn only as often.
    // The birth clouds are elements of their own over the near canvas, each holding its sprite drawn
    // once, moved every frame by a CSS transform alone. Nothing is repainted to move them, so they glide
    // at the full frame rate for next to nothing.
    const novaBox = document.createElement('div');
    novaBox.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none';
    near.after(novaBox);
    const novaShown = new Map();
    const drawNear = (t) => {
      const core = project(0, 0, 0, t);
      scene.novas.forEach((n) => {
        const sprite = scene.sprites.nova[n.pick];
        const p = sprite ? project(n.r, n.a, n.y, t) : null;
        let shown = novaShown.get(n);
        const s = p ? n.size * p[2] * 2 : 0;
        if (!p || !reaches(p, s)) {
          if (shown && shown.visible) { shown.el.style.visibility = 'hidden'; shown.visible = false; }
          return;
        }
        if (!shown || shown.sprite !== sprite) {
          // The sprite as drawVolume lays it down: what it absorbs, then the light it gives off added.
          const S = sprite.absorb.width;
          const el = canvas(S, S);
          const g = el.getContext('2d');
          g.drawImage(sprite.absorb, 0, 0);
          g.globalCompositeOperation = 'lighter';
          g.drawImage(sprite.emit, 0, 0);
          el.style.cssText = `position:absolute;left:0;top:0;width:${S}px;height:${S}px;transform-origin:0 0;will-change:transform,opacity`;
          if (shown) shown.el.replaceWith(el); else novaBox.append(el);
          shown = { el, sprite, S, visible: true, opacity: '' };
          novaShown.set(n, shown);
        }
        // Turned to face the core, flipped and scaled about its centre, which sits on the projected point.
        const turn = Math.atan2(core[1] - p[1], core[0] - p[0]);
        const k = s / shown.S; const cos = Math.cos(turn) * k; const sin = Math.sin(turn) * k;
        const a = cos; const b = sin; const c = -sin * n.flip; const d = cos * n.flip;
        const half = shown.S / 2;
        shown.el.style.transform = `matrix(${a},${b},${c},${d},${p[0] - (a + c) * half},${p[1] - (b + d) * half})`;
        // A birth cloud whose sprite has just been built fades in.
        const opacity = String(Math.round(n.alpha * clamp((performance.now() - sprite.born) / 1500) * 1000) / 1000);
        if (opacity !== shown.opacity) { shown.el.style.opacity = opacity; shown.opacity = opacity; }
        if (!shown.visible) { shown.el.style.visibility = ''; shown.visible = true; }
      });
    };

    // The stars are drawn over the gas, so each is dimmed by the clouds in front of it, by how much of
    // the light behind them each cloud stops where the star lies.
    const occlude = (t) => {
      const core = project(0, 0, 0, t);
      const now = performance.now();
      const covers = [];
      const add = (sprite, p, size, flip, shade) => {
        if (!sprite || !sprite.cover || shade <= 0.01) return;
        const s = size * p[2] * 2;
        const turn = Math.atan2(core[1] - p[1], core[0] - p[0]);
        covers.push({
          x: p[0], y: p[1], s, reach: s * 0.71, depth: p[2], cos: Math.cos(turn), sin: Math.sin(turn), flip,
          cover: sprite.cover, N: sprite.N, shade: shade * clamp((now - sprite.born) / 1500),
        });
      };
      scene.clouds.forEach((c) => {
        if (c.haze) return;
        const p = project(c.r, c.a, c.y, t);
        if (!p) return;
        add(scene.sprites[c.role][c.pick], p, c.size, c.flip, c.shade * clamp((focal / p[2] - 1.15) / 0.45));
      });
      scene.novas.forEach((n) => {
        const p = project(n.r, n.a, n.y, t);
        if (p) add(scene.sprites.nova[n.pick], p, n.size, n.flip, n.alpha);
      });
      // The clouds are filed in a grid of screen cells by the square each can cover, in their order, so
      // a point is tested only against the clouds filed in its cell. A point off the grid, which reaches
      // a quarter of the screen past each edge, is tested against them all.
      const left = -width * 0.25; const top = -height * 0.25;
      const cols = Math.max(1, Math.ceil((width * 1.5) / OCCLUDE_CELL));
      const rows = Math.max(1, Math.ceil((height * 1.5) / OCCLUDE_CELL));
      const cells = new Array(cols * rows);
      const cellOf = (v, start, count) => Math.min(count - 1, Math.max(0, Math.floor((v - start) / OCCLUDE_CELL)));
      covers.forEach((o) => {
        if (o.x + o.reach < left || o.y + o.reach < top) return;
        if (o.x - o.reach >= left + cols * OCCLUDE_CELL || o.y - o.reach >= top + rows * OCCLUDE_CELL) return;
        const c0 = cellOf(o.x - o.reach, left, cols); const c1 = cellOf(o.x + o.reach, left, cols);
        const r0 = cellOf(o.y - o.reach, top, rows); const r1 = cellOf(o.y + o.reach, top, rows);
        for (let r = r0; r <= r1; r++) {
          for (let c = c0; c <= c1; c++) (cells[r * cols + c] ||= []).push(o);
        }
      });
      const none = [];
      const dim = (r, a, y) => {
        const p = project(r, a, y, t);
        if (!p) return 1;
        const col = Math.floor((p[0] - left) / OCCLUDE_CELL); const row = Math.floor((p[1] - top) / OCCLUDE_CELL);
        const near = col < 0 || row < 0 || col >= cols || row >= rows ? covers : (cells[row * cols + col] || none);
        let through = 1;
        for (const o of near) {
          if (o.depth <= p[2]) continue;
          const dx = p[0] - o.x; const dy = p[1] - o.y;
          if (dx > o.reach || dx < -o.reach || dy > o.reach || dy < -o.reach) continue;
          const u = o.cos * dx + o.sin * dy;
          const v = o.flip * (o.cos * dy - o.sin * dx);
          const i = Math.floor((u / o.s + 0.5) * o.N); const j = Math.floor((v / o.s + 0.5) * o.N);
          if (i < 0 || j < 0 || i >= o.N || j >= o.N) continue;
          through *= 1 - o.shade * o.cover[j * o.N + i];
        }
        return through;
      };
      scene.stars.forEach((s) => { s.through = dim(s.r, s.a, s.y); });
      scene.births.forEach((b) => { b.through = dim(b.r, b.a, b.y); });
      scene.constellations.forEach((c) => (c.mids || []).forEach((m) => { m.through = dim(m.r, m.a, m.y); }));
    };
    const seen = (o) => {
      if (o.seen === undefined) o.seen = o.through ?? 1;
      o.seen += ((o.through ?? 1) - o.seen) * 0.25;
      return o.seen;
    };

    // The opening. The singularity holds until the clouds are built (or for at most HOLD_MAX_MS),
    // collapses to a point, and the galaxy bursts out of it. With reduced motion the galaxy fades in.
    const still = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const collapseMs = still ? 0 : COLLAPSE_MS; const burstMs = still ? 1000 : BURST_MS;
    const galaxy = [gasBox, field, near, novaBox];
    let loadedAt = null; let collapseAt = null; let opened = false;
    Promise.race([scene.ready, new Promise((resolve) => { setTimeout(resolve, HOLD_MAX_MS); })])
      .then(() => { loadedAt = performance.now(); });
    // A galaxy mounted again after the opening has played in this run of the script: no opening. The
    // galaxy shows at once, and the clouds are drawn in full the moment they are ready.
    const returning = openingPlayed;
    let marked = returning;
    if (returning) {
      collapseAt = -Infinity;
      scene.ready.then(() => {
        ['old', 'young', 'forming', 'dust', 'nova'].forEach((role) => scene.sprites[role].forEach((s) => {
          if (s) s.born = -Infinity;
        }));
        if (width >= 1 && height >= 1) redrawAll();
      });
    }
    const birthRgb = rgb(settings.colors.star_birth);
    const hot = mix(birthRgb, [255, 248, 230], 0.6);
    const motes = Array.from({ length: 48 }, (_, i) => ({
      phase: (i * 0.618) % 1, angle: i * 2.39996, rate: 0.22 + ((i * 37) % 11) / 40,
    }));
    const ease = (x) => 1 - (1 - x) ** 3;

    // A black hole: a glow, a tilted disc of gas turning round it, specks falling in, the dark core
    // and its bright ring. As it collapses (c from 0 to 1) it shrinks to a point and brightens.
    const drawSingularity = (t, c, cx, cy) => {
      const base = Math.min(width, height) * 0.035;
      const R = base * (1 - 0.97 * c ** 3);
      const spin = 1 + 8 * c * c;
      const [r, g, b] = birthRgb;
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 1;
      const G = base * 7 * (1 + 0.1 * Math.sin(t * 2.4)) * (1 - 0.6 * c * c);
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, G);
      grad.addColorStop(0, `rgba(${hot[0]},${hot[1]},${hot[2]},${0.55 + 0.45 * c})`);
      grad.addColorStop(0.18, `rgba(${r},${g},${b},${0.4 + 0.4 * c})`);
      grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
      ctx.fillStyle = grad;
      ctx.fillRect(cx - G, cy - G, G * 2, G * 2);
      const disc = () => {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(1, 0.3);
        for (let i = 0; i < 5; i++) {
          const rr = R * (1.5 + i * 0.55);
          const turn = t * (2.2 / (1 + i * 0.5)) * spin + i * 1.3;
          ctx.lineWidth = Math.max(0.5, R * (0.32 - i * 0.05));
          ctx.strokeStyle = `rgba(${hot[0]},${hot[1]},${hot[2]},${0.55 - i * 0.08})`;
          ctx.beginPath(); ctx.arc(0, 0, rr, turn, turn + 2.4); ctx.stroke();
          ctx.beginPath(); ctx.arc(0, 0, rr, turn + Math.PI, turn + Math.PI + 1.2); ctx.stroke();
        }
        ctx.fillStyle = `rgb(${hot[0]},${hot[1]},${hot[2]})`;
        motes.forEach((m) => {
          const f = (m.phase + t * m.rate * spin) % 1;
          const rr = R * (1.2 + 5 * (1 - f));
          const a = m.angle + t * spin * 3 * (R / rr);
          ctx.globalAlpha = 4 * f * (1 - f) * 0.8;
          ctx.fillRect(Math.cos(a) * rr - 1, Math.sin(a) * rr - 3, 2, 6);
        });
        ctx.globalAlpha = 1;
        ctx.restore();
      };
      disc();
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = '#000';
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill();
      ctx.globalCompositeOperation = 'lighter';
      // The near half of the disc passes in front of the core.
      ctx.save();
      ctx.beginPath(); ctx.rect(cx - G, cy, G * 2, G); ctx.clip();
      disc();
      ctx.restore();
      ctx.strokeStyle = `rgba(${hot[0]},${hot[1]},${hot[2]},0.9)`;
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(cx, cy, R * 1.06, 0, Math.PI * 2); ctx.stroke();
    };

    // The vignette the burst is seen through: dark beyond a soft edge that boils with fractal noise and
    // widens past the corners as the clouds fly out. Worked out at a low resolution and drawn
    // enlarged, which blurs it. Dropped once the burst is over.
    const vnoise = noiseField(random(settings.seed ^ 0x5bd1e995));
    let vignette = null;
    // The noise only slides across the mask as the burst goes on, so it is worked out once, on a tile
    // VIGNETTE_DETAIL times finer than the mask and wide enough for the slide, and read back with
    // bilinear interpolation each frame.
    const VIGNETTE_DETAIL = 2; const SLIDE_X = 16; const SLIDE_Y = 10;
    // Builds the tile, during the collapse, where frames are light, rather than in the burst's first.
    const prepareVignette = () => {
      const w = 160; const h = Math.max(2, Math.round((160 * height) / width));
      if (!vignette || vignette.h !== h) {
        vignette = { c: canvas(w, h), w, h };
        vignette.g = vignette.c.getContext('2d');
        vignette.image = vignette.g.createImageData(w, h);
        const D = VIGNETTE_DETAIL;
        const tw = (w + SLIDE_X) * D + 2; const th = (h + SLIDE_Y) * D + 2;
        const tile = new Float32Array(tw * th);
        for (let y = 0; y < th; y++) {
          for (let x = 0; x < tw; x++) tile[y * tw + x] = (vnoise((x / D) * 0.05, (y / D - SLIDE_Y) * 0.05, 4) - 0.47) / 0.12;
        }
        Object.assign(vignette, { tile, tw });
      }
    };
    const drawVignette = (b, core) => {
      prepareVignette();
      const { w, h, image, tile, tw } = vignette;
      const D = VIGNETTE_DETAIL;
      const corner = Math.hypot(Math.max(core[0], width - core[0]), Math.max(core[1], height - core[1]));
      const reach = -0.3 + 2.1 * ease(b);
      const cx = (core[0] / width) * w; const cy = (core[1] / height) * h; const unit = (corner / width) * w;
      // Where the mask's first pixel falls on the tile this frame, and the interpolation weights.
      const ox = SLIDE_X * b * D; const oy = (SLIDE_Y - SLIDE_Y * b) * D;
      const bx = Math.floor(ox); const by = Math.floor(oy);
      const fx = ox - bx; const fy = oy - by;
      for (let j = 0; j < h; j++) {
        const row = (j * D + by) * tw + bx;
        const dy = j - cy;
        for (let i = 0; i < w; i++) {
          const k = row + i * D;
          const n = (tile[k] * (1 - fx) + tile[k + 1] * fx) * (1 - fy) + (tile[k + tw] * (1 - fx) + tile[k + tw + 1] * fx) * fy;
          const dx = i - cx;
          const d = Math.sqrt(dx * dx + dy * dy) / unit;
          const e = clamp((d + n * 0.14 - reach + 0.45) / 0.5);
          image.data[(j * w + i) * 4 + 3] = e * e * (3 - 2 * e) * 255;
        }
      }
      vignette.g.putImageData(image, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(vignette.c, 0, 0, width, height);
      ctx.imageSmoothingQuality = 'low';
    };

    // Shows the galaxy's canvases: the gas fading in over itself is handled per frame.
    let galaxyShown = null;
    const showGalaxy = (alpha) => {
      const value = alpha < 1 ? String(alpha) : '';
      if (value === galaxyShown) return;
      galaxyShown = value;
      galaxy.forEach((el) => { el.style.opacity = value; });
    };
    galaxy.forEach((el) => { el.style.opacity = '0'; });

    const rgba = (hex, a) => { const [r, g, b] = rgb(hex); return `rgba(${r},${g},${b},${a})`; };
    // The middle of each constellation line, so a line passing behind a cloud dims there too.
    const middle = (a, b) => {
      const x = (a.r * Math.cos(a.a) + b.r * Math.cos(b.a)) / 2;
      const z = (a.r * Math.sin(a.a) + b.r * Math.sin(b.a)) / 2;
      return { r: Math.hypot(x, z), a: Math.atan2(z, x), y: (a.y + b.y) / 2 };
    };
    scene.constellations.forEach((c) => {
      if (!c.mids) c.mids = c.edges.map(([i, j]) => middle(scene.stars[i], scene.stars[j]));
    });

    const draw = (now) => {
      const t = (now - begun) / 1000;
      const core = project(0, 0, 0, t);
      if (collapseAt === null && loadedAt !== null) collapseAt = Math.max(loadedAt, begun + HOLD_MIN_MS);
      const since = collapseAt === null ? -1 : now - collapseAt;

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, view.width, view.height);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);

      // Waiting and collapsing: only the singularity, while the clouds are built.
      if (since < collapseMs) {
        if (!still) {
          if (since >= 0) prepareVignette();
          drawSingularity(t, since < 0 ? 0 : since / collapseMs, core[0], core[1]);
        }
        ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
        return;
      }
      if (!opened) {
        // Everything built so far shows at once, with no clouds still fading in.
        opened = true;
        ['old', 'young', 'forming', 'dust', 'nova'].forEach((role) => scene.sprites[role].forEach((s) => {
          if (s) s.born = -Infinity;
        }));
        if (still) redrawAll();
        else {
          // While they fly the clouds are a blur of motion, so the gas is drawn at a lower resolution.
          burst = 0;
          nebula.width = Math.max(1, Math.round(view.width * FLIGHT_SCALE));
          nebula.height = Math.max(1, Math.round(view.height * FLIGHT_SCALE));
        }
      }
      const b = clamp((since - collapseMs) / burstMs);
      if (b >= 1 && !marked) { marked = true; openingPlayed = true; }
      const flying = !still && b < 1;
      if (still) showGalaxy(b);
      if (flying) {
        // The clouds are on their way out: the whole gas is drawn every frame, unsharpened.
        burst = b;
        showGalaxy(1);
        for (let part = 0; part < NEBULA_EVERY; part++) drawNebula(t, part, true);
        gctx2(lower).drawImage(nebula, 0, 0, lower.width, lower.height);
        setOpacity(upper, 0);
        drawNear(t);
        if (frame % NEAR_EVERY === 0) occlude(t);
        frame++;
      } else {
        if (!still) showGalaxy(1);
        if (burst < 1) {
          // Settled: back to the steady redraw, and the vignette is gone for good.
          burst = 1; vignette = null;
          nebula.width = Math.max(1, Math.round(view.width * NEBULA_SCALE));
          nebula.height = Math.max(1, Math.round(view.height * NEBULA_SCALE));
          redrawAll();
        }
        drawNear(t);
        if (frame % NEAR_EVERY === 0) occlude(t);
        drawNebula(t, frame % NEBULA_EVERY);
        // A sharpened redraw goes to the hidden spare canvas. Once the upper canvas is fully in and the
        // spare was written on an earlier frame, they swap; the new upper one gains 1/24 a frame.
        // Without a redraw ready in time, the upper one simply stays (almost) fully in.
        if (ready && spareFrom === null && ready.width === spare.width && ready.height === spare.height) {
          gctx2(spare).putImageData(ready, 0, 0);
          spareFrom = frame; ready = null;
        }
        // The first swap after a reset waits half a cycle past the write, so later redraws, which come
        // about as late in each cycle, arrive with that much to spare before their swap.
        const due = fadeFrom === -Infinity ? spareFrom !== null && frame - spareFrom >= NEBULA_EVERY / 2
          : frame - fadeFrom >= NEBULA_EVERY && spareFrom !== null && spareFrom < frame;
        if (due) swapGas();
        // Half steps (0.5/24 to 23.5/24): at exactly 1 the browser composites the canvas another way,
        // which comes out a touch different, so that frame would flicker. Every frame is blended alike.
        setOpacity(upper, Math.min(frame - fadeFrom + 0.5, NEBULA_EVERY - 0.5) / NEBULA_EVERY);
        sharpenRows(Math.ceil(big.height / (NEBULA_EVERY - 1)));
        frame++;
      }
      const bright = still ? b : 1;

      const R = ratio; const ox = 0; const oy = 0;
      ctx.setTransform(R, 0, 0, R, ox, oy);
      ctx.globalCompositeOperation = 'lighter';

      // Star-birth regions: a steady glow; with Star Birth on, each also flares up now and then.
      scene.births.forEach((bi) => {
        const p = project(bi.r, bi.a, bi.y, t);
        const behind = seen(bi);
        if (!p) return;
        let flare = 0;
        if (settings.star_birth) {
          const phase = (t + bi.offset) % bi.period;
          if (phase < 1.5) flare = phase / 1.5;
          else if (phase < 10) flare = Math.exp(-(phase - 1.5) / 2);
        }
        const s = bi.size * p[2] * (1 + flare * 1.5);
        ctx.globalAlpha = Math.min(1, 0.3 + flare * 0.7) * behind * bright;
        ctx.drawImage(scene.sprites.birth, p[0] - s / 2, p[1] - s / 2, s, s);
      });

      // Each star is dimmed by the clouds in front of it.
      scene.stars.forEach((s) => {
        const p = project(s.r, s.a, s.y, t);
        const behind = seen(s);
        s.shown = Boolean(p);
        if (!p) return;
        [s.sx, s.sy, s.scale] = p;
        const size = s.size * Math.max(2, Math.min(7, p[2] / 140));
        ctx.globalAlpha = (0.75 + 0.25 * Math.sin(s.twinkle + t * s.twinkleRate)) * behind * bright;
        ctx.drawImage(scene.sprites.stars[s.type], s.sx - size / 2, s.sy - size / 2, size, size);
        if (s.spike) {
          const turned = s.a + (TURN / (0.3 + s.r)) * t;
          const swell = 0.5 + 0.5 * Math.sin(2 * turned + s.twinkle);
          const reach = size * (4 + 3 * swell);
          const [across, up] = scene.sprites.spikes[s.type];
          const cos = Math.cos(turned) * R; const sin = Math.sin(turned) * R;
          ctx.globalAlpha *= 0.25 + 0.25 * swell;
          ctx.setTransform(cos, sin, -sin, cos, s.sx * R + ox, s.sy * R + oy);
          ctx.drawImage(across, -reach / 2, -1.5, reach, 3);
          ctx.drawImage(up, -1.5, -reach / 2, 3, reach);
          ctx.setTransform(R, 0, 0, R, ox, oy);
        }
      });

      // The constellation nearest the pointer fades in: its connecting lines and a glow on its stars.
      const active = b >= 1 && now - pointer.at < POINTER_IDLE_MS;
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
        c.edges.forEach(([i, j], e) => {
          const a = scene.stars[i]; const bs = scene.stars[j];
          if (!a.shown || !bs.shown) return;
          const mid = c.mids[e];
          const midSeen = seen(mid);
          const line = ctx.createLinearGradient(a.sx, a.sy, bs.sx, bs.sy);
          line.addColorStop(0, rgba(SPECTRAL[a.type][0], a.seen));
          line.addColorStop(0.5, rgba(SPECTRAL[a.type][0], midSeen));
          line.addColorStop(1, rgba(SPECTRAL[bs.type][0], bs.seen));
          ctx.globalAlpha = c.level * 0.45;
          ctx.strokeStyle = line;
          ctx.beginPath();
          ctx.moveTo(a.sx, a.sy);
          ctx.lineTo(bs.sx, bs.sy);
          ctx.stroke();
        });
        c.members.forEach((i) => {
          const s = scene.stars[i];
          if (!s.shown) return;
          const size = s.size * Math.max(2, Math.min(7, s.scale / 140)) * 3;
          ctx.globalAlpha = c.level * 0.6 * s.seen;
          ctx.drawImage(scene.sprites.stars[s.type], s.sx - size / 2, s.sy - size / 2, size, size);
        });
      });

      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      if (flying) drawVignette(b, core);
      ctx.globalAlpha = 1;
    };

    let stopped = false;
    const loop = (now) => {
      // A site that swaps pages in place may take the layer out; the galaxy then stops for good.
      if (!layer.isConnected) { stop(); return; }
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
    const onPointer = (e) => track(e.clientX, e.clientY);
    const onTouch = (e) => {
      if (e.touches[0]) track(e.touches[0].clientX, e.touches[0].clientY);
    };
    window.addEventListener('pointermove', onPointer, { passive: true });
    window.addEventListener('touchmove', onTouch, { passive: true });

    const sizes = new ResizeObserver(resize);
    sizes.observe(view);
    const sight = new IntersectionObserver((entries) => { onScreen = entries[entries.length - 1].isIntersecting; });
    sight.observe(view);
    // The clock carries on from the last page, as if the galaxy had kept turning in between.
    let carried = 0;
    try {
      const kept = JSON.parse(session.get(CLOCK_KEY) || 'null');
      if (kept && Number.isFinite(kept.t) && Number.isFinite(kept.wall)) carried = Math.max(0, kept.t + (Date.now() - kept.wall) / 1000);
    } catch (e) { carried = 0; }
    begun = performance.now() - carried * 1000;
    const keepClock = () => {
      session.set(CLOCK_KEY, JSON.stringify({ t: (performance.now() - begun) / 1000, wall: Date.now() }));
    };
    window.addEventListener('pagehide', keepClock);
    // Saves the clock (so a galaxy mounted later carries on from here) and lets go of the page.
    const stop = () => {
      if (stopped) return;
      stopped = true;
      keepClock();
      window.removeEventListener('pointermove', onPointer);
      window.removeEventListener('touchmove', onTouch);
      window.removeEventListener('pagehide', keepClock);
      sizes.disconnect();
      sight.disconnect();
    };
    resize();
    requestAnimationFrame(loop);
  };

  document.addEventListener('constellationbg:mount', (event) => start(event.target));
  // Tells the loader the renderer is already listening, should it be on the page some other way.
  window.ConstellationBGRenderer = true;
})();
