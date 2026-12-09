// Seeded, interactive galaxy at 30 fps. Workers build and cache cloud sprites in IndexedDB.
// WebGL reuses the slowly moving gas between frames. Canvas redraws it in slices
// and crossfades completed images. Both backends animate foreground stars every frame.
(() => {
  const FRAME_MS = 1000 / 30;
  // While the window is being resized, the camera keeps its current size, centred in the layer (shrinking
  // only clips it), and is resized to the window once the size has stayed put this long. Browsers don't
  // say when the window's resize handle is let go, so a pause in size changes stands for it.
  const RESIZE_DELAY_MS = 200;
  // If the window grows past the camera while resizing, the camera is resized at once to this much
  // larger than the window (each side), so it can keep growing without black showing at the edges.
  const GROW_BUFFER = 0.5;
  const NEBULA_EVERY = 24;
  const NEBULA_SCALE = 0.5;
  const NEAR_EVERY = 6;
  const FLIGHT_SCALE = 0.25;
  const OCCLUDE_CELL = 64;
  const MAX_PIXELS = 2200000;
  const SIN_TILT = Math.sin(1.05);
  const COS_TILT = Math.cos(1.05);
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
    // 'auto': WebGL2 where the browser runs it on a GPU, else canvas; 'webgl': WebGL2 wherever it is
    // available; 'canvas': always the canvas renderer.
    renderer: ['auto', 'webgl', 'canvas'].includes(given.renderer) ? given.renderer : 'auto',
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
  const permutation = (rand) => {
    const order = Array.from({ length: 256 }, (_, i) => i);
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    return Uint8Array.from({ length: 512 }, (_, i) => order[i & 255]);
  };

  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  const lerp = (a, b, t) => a + (b - a) * t;

  const noiseField = (rand) => {
    const perm = permutation(rand);
    const gx = [1, -1, 1, -1, 1, -1, 0, 0];
    const gy = [1, 1, -1, -1, 0, 0, 1, -1];
    const grad = (h, x, y) => gx[h & 7] * x + gy[h & 7] * y;
    const perlin = (x, y) => {
      const xi = Math.floor(x); const yi = Math.floor(y);
      const X = xi & 255; const Y = yi & 255;
      const xf = x - xi; const yf = y - yi;
      const u = fade(xf); const v = fade(yf);
      const aa = perm[perm[X] + Y]; const ab = perm[perm[X] + Y + 1];
      const ba = perm[perm[X + 1] + Y]; const bb = perm[perm[X + 1] + Y + 1];
      const top = lerp(grad(aa, xf, yf), grad(ba, xf - 1, yf), u);
      const bottom = lerp(grad(ab, xf, yf - 1), grad(bb, xf - 1, yf - 1), u);
      return lerp(top, bottom, v);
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

  // Writing either dimension clears the backing buffer, even if the value is unchanged.
  const sizeCanvas = (c, w, h) => {
    if (c.width !== w) c.width = w;
    if (c.height !== h) c.height = h;
  };

  const sizeScaled = (c, w, h, scale) => {
    sizeCanvas(c, Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
  };

  const canvas = (w, h) => {
    const c = document.createElement('canvas');
    sizeCanvas(c, w, h);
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
    const perm = permutation(rand);
    // Coefficients of the 16 improved Perlin gradients, indexed by the lattice hash.
    const gx = [1, -1, 1, -1, 1, -1, 1, -1, 0, 0, 0, 0, 1, 0, -1, 0];
    const gy = [1, 1, -1, -1, 0, 0, 0, 0, 1, -1, 1, -1, 1, -1, 1, -1];
    const gz = [0, 0, 0, 0, 1, 1, -1, -1, 1, 1, -1, -1, 0, 1, 0, -1];
    const grad = (h, x, y, z) => gx[h] * x + gy[h] * y + gz[h] * z;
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
    const shape = (u, v, w) => {
      let best = -9;
      for (let k = 0; k < lumps.length; k++) {
        const [x, y, z, r] = lumps[k];
        const s = r - Math.sqrt((u - x) ** 2 + (v - y) ** 2 + (w - z) ** 2);
        if (s > best) best = s;
      }
      return best;
    };
    shape.depth = Math.max(...lumps.map(([, , z, radius]) => Math.abs(z) + radius));
    return shape;
  };

  // Tapered tubes: each runs from (x0, y0) with radius r0 to (x1, y1) with radius r1, in the middle plane.
  const tubes = (list) => {
    const shape = (u, v, w) => {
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
    shape.depth = Math.max(...list.map(q => Math.max(q.r0, q.r1)));
    return shape;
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
    const across = new Float32Array(img.length);
    const row = n * channels;
    for (let i = 0; i < img.length; i++) {
      const col = i % row;
      const left = col < channels ? i : i - channels;
      const right = col + channels >= row ? i : i + channels;
      across[i] = (img[left] + 2 * img[i] + img[right]) / 4;
    }
    for (let i = 0; i < img.length; i++) {
      const up = i < row ? i : i - row;
      const down = i + row >= img.length ? i : i + row;
      const blur = Math.fround((across[up] + 2 * across[i] + across[down]) / 4);
      img[i] = Math.max(0, img[i] + (img[i] - blur) * amount);
    }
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
  const volumePixels = async (n3, offsets, look, pause) => {
    const N = look.size; const D = look.depth;
    const px = 2 / N; const dz = 2 / D; const plane = N * N;
    const { shape, warp, bump } = look;
    const [ox, oy, oz] = offsets;
    const reach = (warp + bump) * 0.35 + 0.05;
    // The push is smooth, so it is worked out on a grid four times coarser across and filled in
    // between, which saves most of the cost.
    const G = 4; const M = Math.ceil(N / G) + 1;
    const push = new Float32Array(M * M * 3);
    const positions = Array.from({ length: N }, (_, i) => (i + 0.5) * px - 1);
    const tiles = positions.map((_, i) => Math.floor(i / G));
    const fractions = tiles.map((tile, i) => (i - tile * G) / G);
    const rho = new Float32Array(plane);
    const halo = new Float32Array(plane);
    const transmission = new Float64Array(plane).fill(1);
    const lit = new Float64Array(plane), own = new Float64Array(plane), boil = new Float64Array(plane);
    for (let z = 0; z < D; z++) {
      const w = (z + 0.5) * dz - 1;
      if (Math.abs(w) > shape.depth + reach) continue;
      rho.fill(0);
      halo.fill(0);
      for (let gy = 0; gy < M; gy++) {
        const v = (gy * G + 0.5) * px - 1;
        for (let gx = 0; gx < M; gx++) {
          const u = (gx * G + 0.5) * px - 1;
          const k = (gy * M + gx) * 3;
          push[k] = (n3(ox + u * 1.4, oy + v * 1.4, oz + w * 1.4, 2) - 0.47) * warp;
          push[k + 1] = (n3(ox + 7.1 + u * 1.4, oy + 3.4 + v * 1.4, oz + 1.9 + w * 1.4, 2) - 0.47) * warp;
          push[k + 2] = (n3(ox + 2.3 + u * 1.4, oy + 9.6 + v * 1.4, oz + 5.2 + w * 1.4, 2) - 0.47) * warp;
        }
      }
      for (let y = 0; y < N; y++) {
        const v = positions[y];
        const gy = tiles[y]; const fy = fractions[y];
        for (let x = 0; x < N; x++) {
          const u = positions[x];
          if (shape(u, v, w) < -reach) continue;
          const gx = tiles[x]; const fx = fractions[x];
          const k00 = (gy * M + gx) * 3; const k10 = k00 + 3; const k01 = k00 + M * 3; const k11 = k01 + 3;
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
          const i = y * N + x;
          if (s > 0) rho[i] = clamp(s / look.soft) ** 0.8 * strands * edge;
          // Just outside: a thin halo of gas boiling off the surface, which glows where the light reaches it.
          else if (look.haloGain) halo[i] = Math.exp(s / 0.05) * edge;
        }
      }
      // Sweep from the light and integrate into the view ray while this slice is hot.
      for (let y = 0; y < N; y++) {
        let depth = 0;
        for (let x = N - 1; x >= 0; x--) {
          const i = y * N + x, r = rho[i];
          if (!r && !halo[i]) continue;
          const light = Math.fround(Math.exp(-depth)), through = transmission[i];
          if (halo[i]) boil[i] += through * halo[i] * light * dz;
          if (!r) continue;
          depth += r * px * look.sigmaLight;
          lit[i] += through * r * light * look.sigmaLight * dz;
          own[i] += through * r * (0.3 + 0.7 * light) * dz;
          transmission[i] *= Math.exp(-look.sigmaView * r * dz);
        }
      }
      if (z % 3 === 2) await pause();
    }
    const { rim, body, dark } = look;
    const cool = look.halo || rim;
    const glow = new Float32Array(plane * 3);
    const cover = new Float32Array(plane);
    for (let i = 0; i < plane; i++) {
      const fl = 1 - Math.exp(-lit[i] * look.rimGain);
      const fo = 1 - Math.exp(-own[i] * look.bodyGain);
      const fh = 1 - Math.exp(-boil[i] * (look.haloGain || 0));
      for (let c = 0; c < 3; c++) glow[i * 3 + c] = rim[c] * fl + body[c] * fo + cool[c] * fh;
      cover[i] = 1 - transmission[i];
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

  // Both worker paths use generated source so the page can run the identical math if blocked.
  const workersFor = (code, count) => {
    const workers = [];
    let url;
    try {
      url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      for (let i = 0; i < count; i++) workers.push(new Worker(url));
    } catch (e) {
      workers.splice(0).forEach((worker) => worker.terminate());
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
    return workers;
  };

  // A worker that runs the unsharp mask off the page's own thread. Returns null where workers
  // can't be made, as on sites whose security policy forbids them.
  const sharpenWorker = () => workersFor(`
    const brightness = ${brightness}; const unsharp = ${unsharp};
    let stage;
    const readBitmap = (bitmap) => {
      const { width: w, height: h } = bitmap;
      if (!stage) stage = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
      if (stage.canvas.width !== w) stage.canvas.width = w;
      if (stage.canvas.height !== h) stage.canvas.height = h;
      stage.globalCompositeOperation = 'copy';
      stage.drawImage(bitmap, 0, 0);
      bitmap.close();
      return stage.getImageData(0, 0, w, h).data;
    };
    onmessage = ({ data: { pixels, w, h, amount } }) => {
      const px = pixels instanceof ArrayBuffer ? new Uint8ClampedArray(pixels) : readBitmap(pixels);
      unsharp(px, w, h, amount, brightness(px, w, h));
      postMessage({ data: px.buffer, w, h }, [px.buffer]);
    };
  `, 1)[0] ?? null;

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
  const cloudPlan = (seed, colors, counts, detail = 1) => {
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
        size: Math.round(144 * detail), depth: 16, sharpen: 1.2, warp: 0.5, bump: 0.4, streak: 0.3, soft: 0.1, sigmaLight: 22, sigmaView: 4,
        rimGain: 1.2, bodyGain: 0.6, haloGain: 1.6, rim: mix(birthColor, [255, 244, 200], 0.7),
        body: birthColor.map((v) => v * 0.45), halo: boiling, dark: birthColor.map((v) => Math.round(v * 0.2)),
        shape: pillarShape(shapeRand),
      }]);
    }
    // Dust lanes: dark, thick with dust, lit in the Star Birth colour where the core's light reaches them.
    for (let i = 0; i < 4; i++) {
      jobs.push(['dust', i, {
        size: Math.round(96 * detail), depth: 12, sharpen: 1.2, warp: 0.5, bump: 0.45, streak: 0.4, soft: 0.08, sigmaLight: 30, sigmaView: 10,
        rimGain: 0.5, bodyGain: 0.3, haloGain: 0.6, rim: mix(birthColor, [255, 236, 200], 0.25), body: dark,
        halo: birthColor, dark, shape: laneShape(shapeRand),
      }]);
    }
    for (const [role, warmth] of [['young', 0.4], ['old', 0.45], ['forming', 0.55]]) {
      for (let i = 0; i < counts[role]; i++) {
        jobs.push([role, i, {
          size: Math.round(88 * detail), depth: 12, sharpen: 1.2, warp: 0.6, bump: 0.5, streak: 0.4, soft: 0.1, sigmaLight: 20, sigmaView: 4,
          rimGain: 0.6, bodyGain: 0.35, haloGain: 0.9, rim: mix(rgb(c[role]), starlight, warmth), body: rgb(c[role]),
          halo: mix(rgb(c[role]), [200, 228, 255], 0.35), dark, shape: clumpShape(shapeRand),
        }]);
      }
    }
    jobs.forEach((job) => job.push([shapeRand() * 100, shapeRand() * 100, shapeRand() * 100]));
    return { n3, jobs };
  };

  // Builds the volume clouds in order, handing each one's pixels to done(role, index, pixels). Jobs in
  // skip ("role:index") are passed over, though their draws on the random stream are still made, so
  // the rest come out as they would have.
  const generateClouds = async (seed, colors, counts, detail, skip, pause, done) => {
    const { n3, jobs } = cloudPlan(seed, colors, counts, detail);
    for (const [role, i, look, offsets] of jobs) {
      if (skip.has(`${role}:${i}`)) continue;
      await done(role, i, await volumePixels(n3, offsets, look, pause));
      await pause();
    }
  };

  // The source of everything the cloud builder runs, for the worker. Its hash names the cache, so a
  // change to the builder leaves the old clouds behind.
  const CLOUD_CODE = `const NOISE3_SCALE = ${NOISE3_SCALE};
    const random = ${random}; const rgb = ${rgb}; const mix = ${mix}; const clamp = ${clamp};
    const permutation = ${permutation}; const fade = ${fade}; const lerp = ${lerp};
    const noiseField3 = ${noiseField3}; const clumpShape = ${clumpShape}; const tubes = ${tubes};
    const laneShape = ${laneShape}; const pillarShape = ${pillarShape}; const enlarge = ${enlarge};
    const sharpen = ${sharpen}; const volumePixels = ${volumePixels}; const cloudPlan = ${cloudPlan};`;
  const cloudCodeHash = (() => {
    let h = 0x811c9dc5;
    for (let i = 0; i < CLOUD_CODE.length; i++) { h ^= CLOUD_CODE.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return h.toString(36);
  })();

  const cloudWorkers = (count) => workersFor(`${CLOUD_CODE}
    let plan;
    onmessage = async ({ data }) => {
      if (data.plan) {
        plan = cloudPlan(data.seed, data.colors, data.counts, data.detail);
        postMessage({ keys: plan.jobs.map(([role, i]) => role + ':' + i) });
        return;
      }
      const [role, i, look, offsets] = plan.jobs[data.job];
      const px = await volumePixels(plan.n3, offsets, look, () => null);
      postMessage({ role, i, px }, [px.absorb.buffer, px.emit.buffer, px.cover.buffer]);
    };
  `, count);

  // Clouds kept between visits, in IndexedDB, under the builder's hash, the seed and the colours.
  // Anything kept under another name is cleared out. Every step gives up quietly where storage isn't
  // allowed, and the whole of it after CACHE_WAIT_MS, so a stuck database never holds up the clouds.
  const CACHE_WAIT_MS = 1500;
  const cloudCache = (scene, detail) => Promise.race([
    openCloudCache(scene, detail),
    new Promise((resolve) => { setTimeout(() => resolve({ kept: new Map(), put: () => {} }), CACHE_WAIT_MS); }),
  ]);
  const openCloudCache = async (scene, detail) => {
    const name = `${scene}|${detail}`;
    const ask = (request) => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    try {
      const open = indexedDB.open('constellationbg', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('clouds');
      const db = await ask(open);
      const store = (mode) => db.transaction('clouds', mode).objectStore('clouds');
      // This scene's clouds at this detail, read in one transaction. Other details of the same scene
      // (the canvas and WebGL renderers' sets) are kept; anything else is cleared afterwards.
      const range = IDBKeyRange.bound(`${name}|`, `${name}|\uffff`);
      const read = store('readonly');
      const [keys, values] = await Promise.all([ask(read.getAllKeys(range)), ask(read.getAll(range))]);
      const kept = new Map(keys.map((k, i) => [String(k).slice(name.length + 1), values[i]]));
      ask(store('readonly').getAllKeys()).then((all) => {
        const stale = all.filter((k) => !String(k).startsWith(`${scene}|`));
        if (stale.length) { const st = store('readwrite'); stale.forEach((k) => st.delete(k)); }
      }).catch(() => {});
      return { kept, put: (job, px) => { try { store('readwrite').put(px, `${name}|${job}`); } catch (e) { /* full or closed */ } } };
    } catch (e) {
      return { kept: new Map(), put: () => {} };
    }
  };

  // The sprites for a cloud's pixels. Their canvases are made the first time the canvas renderer
  // asks for them; WebGL uploads the pixels themselves and never does.
  const spritesFor = (px) => {
    const S = px.N * 2;
    let made = null;
    const make = () => {
      if (made) return made;
      const absorb = canvas(S, S); const emit = canvas(S, S);
      const body = new ImageData(S, S);
      for (let i = 0; i < S * S; i++) {
        body.data[i * 4] = px.dark[0]; body.data[i * 4 + 1] = px.dark[1]; body.data[i * 4 + 2] = px.dark[2];
        body.data[i * 4 + 3] = px.absorb[i];
      }
      absorb.getContext('2d').putImageData(body, 0, 0);
      emit.getContext('2d').putImageData(new ImageData(px.emit, S, S), 0, 0);
      made = { absorb, emit };
      return made;
    };
    return {
      get absorb() { return make().absorb; },
      get emit() { return make().emit; },
      cover: px.cover, N: px.N, px,
    };
  };

  // Fills the volume clouds' sprite slots: those kept from an earlier visit at once, the rest built
  // in a worker (or, failing that, in short steps on the page's own thread), birth clouds first. Each
  // cloud appears as soon as its sprite is ready.
  const volumeRoles = ['nova', 'dust', 'young', 'old', 'forming'];
  const growClouds = async (sprites, detail) => {
    const roles = volumeRoles;
    const counts = Object.fromEntries(roles.map((r) => [r, sprites[r].length]));
    const { seed, colors } = settings;
    const cache = await cloudCache(`${cloudCodeHash}|${seed}|${JSON.stringify(colors)}`, detail);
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
    const onPage = () => generateClouds(seed, colors, counts, detail, new Set(have), breathe, made);
    // A few workers, leaving a core for the page; the clouds missing are handed out in the plan's order
    // (birth clouds first), each to the next worker free.
    const cores = navigator.hardwareConcurrency || 2;
    const workers = cloudWorkers(Math.max(1, Math.min(4, cores - 1, total - have.size)));
    if (!workers.length) { await onPage(); return; }
    await new Promise((resolve) => {
      let queue = null; let busy = 0; let failed = false;
      const finish = () => { workers.forEach((w) => w.terminate()); resolve(); };
      const next = (w) => {
        const job = queue.shift();
        if (job === undefined) { if (busy === 0) finish(); return; }
        busy += 1;
        w.postMessage({ job });
      };
      workers.forEach((w) => {
        w.onmessage = (e) => {
          if (failed) return;
          if (e.data.keys) {
            // The plan's jobs, from the first worker to make it: those not kept, in order.
            if (!queue) {
              queue = e.data.keys.map((key, k) => [key, k]).filter(([key]) => !have.has(key)).map(([, k]) => k);
              workers.forEach(next);
            }
            return;
          }
          busy -= 1;
          made(e.data.role, e.data.i, e.data.px);
          next(w);
        };
        // If a worker fails, the page builds whatever isn't finished.
        w.onerror = (e) => {
          e.preventDefault();
          if (failed) return;
          failed = true;
          workers.forEach((x) => x.terminate());
          onPage().then(resolve);
        };
        w.postMessage({ plan: true, seed, colors, counts, detail });
      });
    });
  };

  // WebGL draws the gas into a reusable framebuffer, sharpens it under the distant field,
  // then draws birth clouds in depth order and adds stars directly to the output.
  const GL_DETAIL = 2;   // the clouds' resolution for WebGL, against the canvas renderer's
  const GL_GAS_SCALE = 1; // the gas's resolution for WebGL, against the screen's
  const GL_SIDE = 96 * 2 * GL_DETAIL; // the side of each gas sprite's layer in the texture array (the largest)
  const glRenderer = (el, force, layerCount) => {
    let gl = null;
    try {
      gl = el.getContext('webgl2', {
        alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: true,
        preserveDrawingBuffer: false, failIfMajorPerformanceCaveat: !force,
      });
    } catch (e) { gl = null; }
    if (!gl) return null;
    // Some browsers hand out a software WebGL without calling it slow; on automatic, that is the
    // canvas renderer's job.
    if (!force) {
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
      if (/swiftshader|llvmpipe|softpipe|software|basic render/i.test(name)) {
        const lose = gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext();
        return null;
      }
    }

    const head = '#version 300 es\nprecision highp float;\nprecision highp sampler2DArray;\n';
    // A quad per instance: its centre, the half-vectors of its two sides, and what to draw it with.
    const QUAD_VS = `${head}
layout(location = 0) in vec2 corner;
layout(location = 1) in vec4 i0;
layout(location = 2) in vec4 i1;
layout(location = 3) in vec4 i2;
layout(location = 4) in vec4 i3;
uniform vec2 uSize;
out vec2 vUv; out float vLayer; out vec4 vP; out vec3 vDark;
void main() {
  vec2 pos = i0.xy + corner.x * i0.zw + corner.y * i1.xy;
  gl_Position = vec4(pos.x / uSize.x * 2.0 - 1.0, 1.0 - pos.y / uSize.y * 2.0, 0.0, 1.0);
  vUv = (corner * 0.5 + 0.5) * i1.z;
  vLayer = i1.w; vP = i2; vDark = i3.rgb;
}`;
    // A gas cloud: the texture holds its light (premultiplied) and, in alpha, how much it absorbs.
    // Over what is behind it, it dims by shade × absorb towards its dark colour and adds alpha × light.
    const GAS_FS = `${head}
uniform sampler2DArray uTex;
in vec2 vUv; in float vLayer; in vec4 vP; in vec3 vDark;
out vec4 o;
void main() {
  vec4 t = texture(uTex, vec3(vUv, vLayer), -0.5);
  float a = vP.y * t.a;
  o = vec4(a * vDark + vP.x * t.rgb, a);
}`;
    const SPRITE_FS = `${head}
uniform sampler2D uTex;
in vec2 vUv; in float vLayer; in vec4 vP; in vec3 vDark;
out vec4 o;
void main() { o = texture(uTex, vUv) * vP.x; }`;
    // A constellation line, a pixel wide and smoothed, its colour running end to middle to end.
    const LINE_VS = `${head}
layout(location = 0) in vec2 corner;
layout(location = 1) in vec4 i0;
layout(location = 2) in vec4 i1;
layout(location = 3) in vec4 i2;
layout(location = 4) in vec4 i3;
uniform vec2 uSize;
out float vAlong; out float vSide; flat out vec4 vFrom; flat out vec4 vTo; flat out vec2 vMid;
void main() {
  vec2 d = i0.zw - i0.xy;
  vec2 n = vec2(-d.y, d.x) / max(length(d), 1e-4);
  float along = corner.x * 0.5 + 0.5;
  vec2 pos = i0.xy + d * along + n * corner.y;
  gl_Position = vec4(pos.x / uSize.x * 2.0 - 1.0, 1.0 - pos.y / uSize.y * 2.0, 0.0, 1.0);
  vAlong = along; vSide = corner.y; vFrom = i1; vTo = i2; vMid = i3.xy;
}`;
    const LINE_FS = `${head}
in float vAlong; in float vSide; flat in vec4 vFrom; flat in vec4 vTo; flat in vec2 vMid;
out vec4 o;
void main() {
  vec4 c = vAlong < 0.5 ? vec4(vFrom.rgb, mix(vFrom.a, vMid.x, vAlong * 2.0))
    : vec4(mix(vFrom.rgb, vTo.rgb, vAlong * 2.0 - 1.0), mix(vMid.x, vTo.a, vAlong * 2.0 - 1.0));
  float a = c.a * clamp(1.0 - abs(vSide), 0.0, 1.0) * vMid.y;
  o = vec4(c.rgb * a, a);
}`;
    const FULL_VS = `${head}
layout(location = 0) in vec2 corner;
out vec2 vUv;
void main() { vUv = corner * 0.5 + 0.5; gl_Position = vec4(corner, 0.0, 1.0); }`;
    // The glow behind the gas: the glow colour at the core, fading out over three quarters of the
    // larger side, on black.
    const GLOW_FS = `${head}
uniform vec3 uGlow; uniform vec2 uCore; uniform float uReach; uniform float uHeight;
out vec4 o;
void main() {
  vec2 p = vec2(gl_FragCoord.x, uHeight - gl_FragCoord.y);
  o = vec4(uGlow * clamp(1.0 - distance(p, uCore) / uReach, 0.0, 1.0), 1.0);
}`;
    // The gas enlarged with an unsharp mask (its brightness pushed away from the [1 2 1] blur of its
    // neighbours', as the canvas renderer does before enlarging), then the distant stars over it.
    const COMPOSE_FS = `${head}
uniform sampler2D uGas; uniform sampler2D uField; uniform vec2 uTexel; uniform float uAmount;
in vec2 vUv;
out vec4 o;
float luma(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }
void main() {
  vec3 c = texture(uGas, vUv).rgb;
  if (uAmount > 0.0) {
    // The [1 2 1] x [1 2 1] / 16 blur in four filtered samples: each, half a texel off the centre
    // diagonally, averages four texels, and together they weigh the centre 4, the sides 2 and the
    // corners 1. Exact while the gas is drawn at the screen's size, so pixels sit on texel centres.
    vec2 h = 0.5 * uTexel;
    vec3 blur = texture(uGas, vUv + vec2(-h.x, -h.y)).rgb + texture(uGas, vUv + vec2(h.x, -h.y)).rgb
      + texture(uGas, vUv + vec2(-h.x, h.y)).rgb + texture(uGas, vUv + h).rgb;
    c = clamp(c + (luma(c) - luma(blur) * 0.25) * uAmount, 0.0, 1.0);
  }
  vec4 f = texture(uField, vUv);
  o = vec4(c * (1.0 - f.a) + f.rgb, 1.0);
}`;
    const SOLID_FS = `${head}
uniform vec4 uColor;
out vec4 o;
void main() { o = uColor; }`;
    // The stars' layer laid over the galaxy, each star covering what is behind it by its own alpha.
    const COPY_FS = `${head}
uniform sampler2D uTex;
in vec2 vUv;
out vec4 o;
void main() { o = texture(uTex, vUv); }`;

    const shader = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const program = (vertex, fragmentSource) => {
      const p = gl.createProgram();
      const fragment = shader(gl.FRAGMENT_SHADER, fragmentSource);
      gl.attachShader(p, vertex);
      gl.attachShader(p, fragment);
      gl.linkProgram(p);
      gl.deleteShader(fragment);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p));
      const u = {};
      const count = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0;
      for (let i = 0; i < count; i++) {
        const { name } = gl.getActiveUniform(p, i);
        u[name] = gl.getUniformLocation(p, name);
      }
      return { p, u };
    };
    const smooth = (target, mips) => {
      gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
      gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    };

    // Everything on the GPU, made again if the browser takes the context away and gives it back.
    let res = null;
    const build = () => {
      const quad = shader(gl.VERTEX_SHADER, QUAD_VS);
      const line = shader(gl.VERTEX_SHADER, LINE_VS);
      const full = shader(gl.VERTEX_SHADER, FULL_VS);
      const r = {
        gas: program(quad, GAS_FS), sprite: program(quad, SPRITE_FS), line: program(line, LINE_FS),
        glow: program(full, GLOW_FS), compose: program(full, COMPOSE_FS),
        solid: program(full, SOLID_FS), copy: program(full, COPY_FS),
        // Half floats for the gas where the browser can draw to them, so its faint gradients don't band.
        float: Boolean(gl.getExtension('EXT_color_buffer_float')),
        textures: new Map(), layers: new Map(), mips: false,
        gasTarget: null, overlay: null, field: null,
      };
      [quad, line, full].forEach((vertex) => gl.deleteShader(vertex));
      r.vao = gl.createVertexArray();
      gl.bindVertexArray(r.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      r.instances = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, r.instances);
      for (let i = 1; i <= 4; i++) {
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 64, (i - 1) * 16);
        gl.vertexAttribDivisor(i, 1);
      }
      r.array = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, r.array);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.floor(Math.log2(GL_SIDE)) + 1, gl.RGBA8, GL_SIDE, GL_SIDE, Math.max(1, layerCount));
      smooth(gl.TEXTURE_2D_ARRAY, true);
      r.field = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, r.field);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      smooth(gl.TEXTURE_2D, false);
      return r;
    };

    // A texture to draw into, with its framebuffer.
    const target = (w, h, float) => {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      const make = (f) => gl.texImage2D(gl.TEXTURE_2D, 0, f ? gl.RGBA16F : gl.RGBA8, w, h, 0, gl.RGBA, f ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
      make(float);
      smooth(gl.TEXTURE_2D, false);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      if (float && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) make(false);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return { tex, fb, w, h };
    };
    const drop = (t) => { if (t) { gl.deleteFramebuffer(t.fb); gl.deleteTexture(t.tex); } };

    // A texture for a canvas sprite, or for pixels ({ w, h, data }, already premultiplied).
    const texture = (source) => {
      let t = res.textures.get(source);
      if (t) return t;
      t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      if (source.data) {
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, source.w, source.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, source.data);
      } else {
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
      }
      gl.generateMipmap(gl.TEXTURE_2D);
      smooth(gl.TEXTURE_2D, true);
      res.textures.set(source, t);
      return t;
    };

    // A gas sprite's layer in the texture array, uploaded the first time it is drawn. A volume cloud's
    // pixels become one texture: its light, premultiplied, in colour, and what it absorbs in alpha.
    const layerOf = (sprite, layer) => {
      let at = res.layers.get(sprite);
      if (at) return at;
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, res.array);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      let side;
      if (sprite.px) {
        const { px } = sprite;
        side = px.N * 2;
        const data = new Uint8Array(side * side * 4);
        for (let i = 0; i < side * side; i++) {
          const j = i * 4; const a = px.emit[j + 3] / 255;
          data[j] = Math.round(px.emit[j] * a); data[j + 1] = Math.round(px.emit[j + 1] * a); data[j + 2] = Math.round(px.emit[j + 2] * a);
          data[j + 3] = px.absorb[i];
        }
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, side, side, 1, gl.RGBA, gl.UNSIGNED_BYTE, data);
      } else {
        side = sprite.width;
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, side, side, 1, gl.RGBA, gl.UNSIGNED_BYTE, sprite);
      }
      res.mips = true;
      at = { layer, scale: side / GL_SIDE, dark: sprite.px ? sprite.px.dark.map((v) => v / 255) : [0, 0, 0] };
      res.layers.set(sprite, at);
      return at;
    };

    // A birth cloud's sprite as the canvas renderer lays it down: what it absorbs, then its light added.
    const novaPixels = (sprite) => {
      if (sprite.glNova) return sprite.glNova;
      const { px } = sprite; const side = px.N * 2;
      const data = new Uint8Array(side * side * 4);
      for (let i = 0; i < side * side; i++) {
        const j = i * 4; const A = px.absorb[i]; const E = px.emit[j + 3];
        for (let c = 0; c < 3; c++) data[j + c] = Math.min(255, Math.round((px.dark[c] * A + px.emit[j + c] * E) / 255));
        data[j + 3] = Math.min(255, A + E);
      }
      sprite.glNova = { w: side, h: side, data };
      return sprite.glNova;
    };

    // This frame's instances, 16 numbers each, in groups that share a texture.
    const sprites = new Map();
    // Birth clouds are laid over each other, so they keep the scene's order: a run per stretch of
    // the same sprite.
    const novaRuns = []; let novaRunN = 0;
    let all = new Float32Array(16 * 1024);
    const group = (g, key) => {
      let list = g.get(key);
      if (!list) { list = { data: [], n: 0 }; g.set(key, list); }
      return list;
    };
    const put = (list, a, b, c, d, e, f, g, h, i, j, k, l, m, n2, o, p) => {
      const at = list.n * 16; const x = list.data;
      x[at] = a; x[at + 1] = b; x[at + 2] = c; x[at + 3] = d; x[at + 4] = e; x[at + 5] = f; x[at + 6] = g; x[at + 7] = h;
      x[at + 8] = i; x[at + 9] = j; x[at + 10] = k; x[at + 11] = l; x[at + 12] = m; x[at + 13] = n2; x[at + 14] = o; x[at + 15] = p;
      list.n += 1;
    };
    const gasList = { data: [], n: 0 };
    const lineList = { data: [], n: 0 };

    let size = { w: 1, h: 1, scale: NEBULA_SCALE };
    let fieldSource = null;
    let fieldDirty = false;
    const uploadField = () => {
      if (!fieldDirty || !fieldSource) return;
      gl.bindTexture(gl.TEXTURE_2D, res.field);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, fieldSource);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      fieldDirty = false;
    };
    const flush = () => {
      uploadField();
      if (!res.mips) return;
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, res.array);
      gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
      res.mips = false;
    };
    const fit = () => {
      if (!res) return;
      sizeCanvas(el, size.w, size.h);
      const gw = Math.max(1, Math.round(size.w * size.scale)); const gh = Math.max(1, Math.round(size.h * size.scale));
      if (!res.gasTarget || res.gasTarget.w !== gw || res.gasTarget.h !== gh) { drop(res.gasTarget); res.gasTarget = target(gw, gh, res.float); }
      if (!res.overlay || res.overlay.w !== size.w || res.overlay.h !== size.h) { drop(res.overlay); res.overlay = target(size.w, size.h, false); }
    };

    try {
      res = build();
    } catch (e) {
      return null;
    }
    el.addEventListener('webglcontextlost', (e) => { e.preventDefault(); res = null; });
    el.addEventListener('webglcontextrestored', () => {
      try { res = build(); fit(); fieldDirty = true; } catch (e) { res = null; }
    });

    return {
      // The canvas's size in device pixels, and the gas's share of it.
      size(w, h, scale) { size = { w, h, scale }; fit(); },
      scale(scale) { if (scale !== size.scale) { size = { ...size, scale }; fit(); } },
      gasDue(now) { return now - (res?.gasTarget?.drawnAt ?? -Infinity) >= 100; },
      // The still distant stars, from their canvas.
      field(source) { fieldSource = source; fieldDirty = true; if (res?.gasTarget) res.gasTarget.drawnAt = -Infinity; },
      // Packs and uploads a cloud ahead of its first draw (layer < 0: a birth cloud).
      prepare(sprite, layer) {
        if (!res) return;
        if (layer >= 0) layerOf(sprite, layer);
        else texture(novaPixels(sprite));
      },
      // The uploads so far finished: the distant stars, and the texture array's smaller sizes.
      flush() { if (res) flush(); },
      cloud(sprite, layer, x, y, ax, ay, bx, by, alpha, shade) {
        if (!res) return;
        const at = layerOf(sprite, layer);
        put(gasList, x, y, ax, ay, bx, by, at.scale, at.layer, alpha, shade, 0, 0, at.dark[0], at.dark[1], at.dark[2], 0);
      },
      nova(sprite, x, y, ax, ay, bx, by, alpha) {
        if (!res) return;
        const source = novaPixels(sprite);
        let run = novaRunN ? novaRuns[novaRunN - 1] : null;
        if (!run || run.source !== source) {
          run = novaRuns[novaRunN] || (novaRuns[novaRunN] = { data: [], n: 0 });
          run.source = source; run.n = 0; novaRunN += 1;
        }
        put(run, x, y, ax, ay, bx, by, 1, 0, alpha, 0, 0, 0, 0, 0, 0, 0);
      },
      sprite(source, x, y, ax, ay, bx, by, alpha) {
        if (!res || alpha <= 0) return;
        put(group(sprites, source), x, y, ax, ay, bx, by, 1, 0, alpha, 0, 0, 0, 0, 0, 0, 0);
      },
      line(x0, y0, x1, y1, from, fromAlpha, to, toAlpha, mid, alpha) {
        if (!res) return;
        put(lineList, x0, y0, x1, y1, from[0], from[1], from[2], fromAlpha, to[0], to[1], to[2], toAlpha, mid, alpha, 0, 0);
      },
      // Draws the frame: w × h is the view in CSS pixels, core the gas's core there.
      render(w, h, core, glow, sharpen, galaxy, now, updateGas) {
        const runs = novaRuns.slice(0, novaRunN); novaRunN = 0;
        const lists = [gasList, ...runs, ...sprites.values(), lineList];
        if (!res) { lists.forEach((l) => { l.n = 0; }); return; }
        flush();
        // Every instance of the frame in one upload; each group remembers where it starts.
        const total = lists.reduce((n, l) => n + l.n, 0);
        if (all.length < (total + 1) * 16) all = new Float32Array((total + 1) * 32);
        let start = 0;
        lists.forEach((l) => {
          l.start = start;
          const base = start * 16; const count = l.n * 16; const x = l.data;
          for (let i = 0; i < count; i++) all[base + i] = x[i];
          start += l.n;
        });
        gl.bindVertexArray(res.vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, res.instances);
        gl.bufferData(gl.ARRAY_BUFFER, all.subarray(0, Math.max(1, total) * 16), gl.STREAM_DRAW);
        const from = (first) => {
          for (let i = 1; i <= 4; i++) gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 64, first * 64 + (i - 1) * 16);
        };
        const quads = (prog, l, tex, target2d = gl.TEXTURE_2D) => {
          if (!l.n) return;
          gl.useProgram(prog.p);
          gl.uniform2f(prog.u.uSize, w, h);
          if (tex) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(target2d, tex); gl.uniform1i(prog.u.uTex, 0); }
          from(l.start);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, l.n);
        };
        const full = () => gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        const g = res.gasTarget;
        if (updateGas) {
          g.drawnAt = now;
          gl.bindFramebuffer(gl.FRAMEBUFFER, g.fb);
          gl.viewport(0, 0, g.w, g.h);
          gl.disable(gl.BLEND);
          gl.useProgram(res.glow.p);
          gl.uniform3f(res.glow.u.uGlow, glow[0], glow[1], glow[2]);
          gl.uniform2f(res.glow.u.uCore, (core[0] / w) * g.w, (core[1] / h) * g.h);
          gl.uniform1f(res.glow.u.uReach, Math.max(g.w, g.h) * 0.75);
          gl.uniform1f(res.glow.u.uHeight, g.h);
          full();
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          quads(res.gas, gasList, res.array, gl.TEXTURE_2D_ARRAY);
        }

        // The stars and constellation lines, added up on their own layer.
        gl.bindFramebuffer(gl.FRAMEBUFFER, res.overlay.fb);
        gl.viewport(0, 0, size.w, size.h);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        sprites.forEach((l, source) => quads(res.sprite, l, texture(source)));
        quads(res.line, lineList, null);

        // Compose the gas, field and birth clouds into the output, then the stars' layer over them.
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, size.w, size.h);
        gl.disable(gl.BLEND);
        gl.useProgram(res.compose.p);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, g.tex); gl.uniform1i(res.compose.u.uGas, 0);
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, res.field); gl.uniform1i(res.compose.u.uField, 1);
        gl.activeTexture(gl.TEXTURE0);
        gl.uniform2f(res.compose.u.uTexel, 1 / g.w, 1 / g.h);
        gl.uniform1f(res.compose.u.uAmount, sharpen);
        full();
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        runs.forEach((l) => quads(res.sprite, l, texture(l.source)));
        if (galaxy < 1) {
          gl.useProgram(res.solid.p);
          gl.uniform4f(res.solid.u.uColor, 0, 0, 0, 1 - galaxy);
          full();
        }
        gl.useProgram(res.copy.p);
        gl.bindTexture(gl.TEXTURE_2D, res.overlay.tex);
        gl.uniform1i(res.copy.u.uTex, 0);
        full();
        lists.forEach((l) => { l.n = 0; });
      },
      // Lets go of the GPU, for a galaxy taken off the page.
      destroy() {
        res = null;
        const lose = gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext();
      },
    };
  };

  let scene = null;

  const active = new WeakSet();
  const start = (layer) => {
    if (active.has(layer)) return;
    const view = layer.querySelector('canvas.constellation');
    const gas = layer.querySelector('canvas.constellation-gas');
    const field = layer.querySelector('canvas.constellation-field');
    if (!view || !gas || !field) return;
    active.add(layer);
    if (!scene) scene = buildScene();
    const ctx = view.getContext('2d');
    // WebGL2 where it runs well (or wherever it runs, if the site asks for it); otherwise the canvases
    // below. With WebGL the top canvas only shows the opening (the singularity and the vignette).
    const layerBase = {}; let layerCount = 0;
    ['diffusing', 'dust', 'young', 'old', 'forming'].forEach((role) => { layerBase[role] = layerCount; layerCount += scene.sprites[role].length; });
    let gpu = null;
    if (settings.renderer !== 'canvas') {
      const surface = document.createElement('canvas');
      surface.className = 'constellation-gl';
      gpu = glRenderer(surface, settings.renderer === 'webgl', layerCount);
      if (gpu) view.before(surface);
    }
    // Build the cloud sprites once per page at the active renderer’s detail.
    if (!scene.ready) scene.ready = growClouds(scene.sprites, gpu ? GL_DETAIL : 1);
    let galaxyAlpha = 0;
    let viewHidden = false;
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
    const offscreen = !gpu && typeof OffscreenCanvas === 'function' && new OffscreenCanvas(1, 1);
    const nctx = offscreen && offscreen.getContext('2d') || canvas(1, 1).getContext('2d');
    const nebula = nctx.canvas;
    // Transfer each completed gas redraw to the sharpen worker. When unavailable,
    // keep its pixels on the page and process a band of rows per frame.
    let ready = null; let soft = null; let softLuma = null; let sharpRow = 0; let busy = false;
    let sizeRevision = 0; let sharpenRevision = 0;
    // Only the canvas renderer sharpens on the CPU.
    const worker = gpu ? null : sharpenWorker();
    if (worker) {
      worker.onmessage = (e) => {
        busy = false;
        if (sharpenRevision === sizeRevision) {
          ready = new ImageData(new Uint8ClampedArray(e.data.data), e.data.w, e.data.h);
        }
      };
      worker.onerror = () => { worker.terminate(); workerFailed = true; busy = false; };
    }
    let workerFailed = !worker;
    const sharpenGas = () => {
      // A worker still busy with the last one would drop this, so don't read the gas back for it.
      if (!workerFailed && busy) return;
      const w = nebula.width; const h = nebula.height;
      if (!workerFailed) {
        let pixels;
        try {
          pixels = nebula.transferToImageBitmap ? nebula.transferToImageBitmap() : nctx.getImageData(0, 0, w, h).data.buffer;
          worker.postMessage({ pixels, w, h, amount: SHARPEN }, [pixels]);
          busy = true;
          sharpenRevision = sizeRevision;
        } catch (e) { pixels?.close?.(); workerFailed = true; }
      } else {
        soft = nctx.getImageData(0, 0, w, h);
        softLuma = brightness(soft.data, w, h); sharpRow = 0;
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
      // A hidden layer (such as one in a closed product view) has no size: nothing is drawn until it has.
      if (box.width < 1 || box.height < 1) return false;
      const nextRatio = Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(MAX_PIXELS / (box.width * box.height)));
      if (box.width === width && box.height === height && nextRatio === ratio) return false;
      width = box.width; height = box.height; ratio = nextRatio;
      sizeRevision++;
      const dw = Math.max(1, Math.round(width * ratio)); const dh = Math.max(1, Math.round(height * ratio));
      // With WebGL the top canvas only shows the opening, and lets go of its pixels once it is over.
      if (!viewHidden) sizeCanvas(view, dw, dh);
      if (!gpu) {
        [nebula, ...gasCanvases].forEach((c) => sizeScaled(c, dw, dh, NEBULA_SCALE));
      }
      soft = null; ready = null;
      focal = Math.max(width, height) * 0.6 * CAMERA;
      sizeCanvas(field, dw, dh);
      fctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      fctx.clearRect(0, 0, width, height);
      scene.field.forEach((s) => {
        fctx.globalAlpha = s.alpha;
        fctx.fillStyle = s.color;
        fctx.beginPath();
        fctx.arc(s.x * width, s.y * height, s.size / 2, 0, Math.PI * 2);
        fctx.fill();
      });
      if (gpu) {
        gpu.size(dw, dh, burst < 1 ? FLIGHT_SCALE : GL_GAS_SCALE);
        gpu.field(field);
      } else {
        redrawAll();
      }
      return true;
    };

    const redrawAll = () => {
      // WebGL owns its gas framebuffer.
      if (gpu || width < 1 || height < 1) return;
      const t = (performance.now() - begun) / 1000;
      drawNebula(t, 0, true);
      [lower, upper].forEach((c) => gctx2(c).drawImage(nebula, 0, 0, c.width, c.height));
      sharpenGas();
      fadeFrom = -Infinity; spareFrom = null; ready = null;
      setOpacity(upper, (NEBULA_EVERY - 0.5) / NEBULA_EVERY);
      drawNear(t);
      frame = 0;
    };

    // World position after the turn and breathing, tilted towards the viewer and projected.
    // During the burst (burst < 1) everything flies out from the core to its place, swirling a little,
    // the inner parts settling first.
    let burst = 1;
    let cameraTime = NaN;
    let breath; let camX; let camY;
    const project = (r, a, y, t) => {
      if (cameraTime !== t) {
        cameraTime = t;
        breath = 1 + 0.04 * Math.sin((2 * Math.PI * t) / BREATHE_SECONDS);
        camX = DRIFT * Math.sin((2 * Math.PI * t) / 97);
        camY = DRIFT * 0.7 * Math.sin((2 * Math.PI * t) / 131 + 1);
      }
      let grow = 1;
      if (burst < 1) {
        const f = 1 - (1 - clamp((burst - 0.3 * Math.min(1, r / 1.2)) / 0.7)) ** 3;
        a -= (1 - f) * 1.4; r *= f; y *= f; grow = 0.3 + 0.7 * f;
      }
      const angle = a + (TURN / (0.3 + r)) * t;
      const x = r * breath * Math.cos(angle);
      const z = r * breath * Math.sin(angle);
      const ty = y * COS_TILT - z * SIN_TILT;
      const tz = y * SIN_TILT + z * COS_TILT;
      const depth = CAMERA - tz;
      if (depth < 0.2) return null;
      const scale = focal / depth;
      return [width / 2 + (x - camX) * scale, height / 2 - (ty - camY) * scale, scale * grow];
    };

    // Whether a sprite of side s centred on p, turned any way, reaches the screen: half its diagonal,
    // and a pixel or two for smoothing, from the edges.
    const reaches = (p, s) => {
      const reach = s * 0.71 + 2;
      return p[0] + reach >= 0 && p[0] - reach <= width && p[1] + reach >= 0 && p[1] - reach <= height;
    };

    const projectClouds = (t) => {
      const order = [];
      scene.clouds.forEach((c) => {
        const p = project(c.r, c.a, c.y, t);
        if (p && reaches(p, c.size * p[2] * 2)) order.push({ c, p, key: c.haze ? 0 : p[2] });
      });
      order.sort((x, y) => x.key - y.key);
      return order;
    };
    const facing = (dx, dy, scale = 1) => {
      const length = Math.sqrt(dx * dx + dy * dy);
      return length ? [dx / length * scale, dy / length * scale] : [scale, 0];
    };
    const cloudNearness = (scale) => clamp((focal / scale - 1.15) / 0.45);
    let order = [];
    let gasCore = [0, 0];
    // Draw one slice of the Canvas gas pass, starting with the core glow.
    const drawNebula = (t, part, direct = false) => {
      const w = nebula.width; const h = nebula.height; const k = w / width;
      if (part === 0) {
        gasCore = project(0, 0, 0, t);
        order = projectClouds(t);
        nctx.globalCompositeOperation = 'source-over';
        nctx.fillStyle = '#000';
        nctx.fillRect(0, 0, w, h);
        const gx = gasCore[0] * k; const gy = gasCore[1] * k;
        const grad = nctx.createRadialGradient(gx, gy, 0, gx, gy, Math.max(w, h) * 0.75);
        grad.addColorStop(0, `rgba(${glow[0]},${glow[1]},${glow[2]},1)`);
        grad.addColorStop(1, `rgba(${glow[0]},${glow[1]},${glow[2]},0)`);
        nctx.fillStyle = grad;
        nctx.fillRect(0, 0, w, h);
      }
      if (direct) drawClouds(0, order.length, k);
      else {
        drawClouds(Math.floor(order.length * part / NEBULA_EVERY), Math.floor(order.length * (part + 1) / NEBULA_EVERY), k);
        if (part === NEBULA_EVERY - 1) sharpenGas();
      }
    };

    // A volume cloud is turned so the side its light comes from faces the bright core.
    const drawVolume = (g, sprite, x, y, s, flip, alpha, shade, scale, core) => {
      // A cloud whose sprite has just been built fades in.
      const fresh = clamp((performance.now() - sprite.born) / 1500);
      alpha *= fresh; shade *= fresh;
      const [cos, sin] = facing(core[0] - x / scale, core[1] - y / scale);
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
        sprite = sprite.half;
      }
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
        const near = cloudNearness(p[2]);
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

    // Canvas birth clouds use prerendered sprites moved by CSS transforms.
    const novaBox = document.createElement('div');
    novaBox.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none';
    field.after(novaBox);
    // With WebGL the canvases and birth clouds above are left out; the field canvas is only drawn on,
    // then handed to WebGL.
    if (gpu) [gasBox, field, novaBox].forEach((el) => { el.style.display = 'none'; });
    const novaShown = new Map();
    const drawNear = (t, core = project(0, 0, 0, t), now = performance.now()) => {
      scene.novas.forEach((n) => {
        const sprite = scene.sprites.nova[n.pick];
        const p = sprite ? project(n.r, n.a, n.y, t) : null;
        let shown = novaShown.get(n);
        const s = p ? n.size * p[2] * 2 : 0;
        if (!p || !reaches(p, s)) {
          if (shown && shown.visible) { shown.el.style.visibility = 'hidden'; shown.visible = false; }
          return;
        }
        const alpha = n.alpha * clamp((now - sprite.born) / 1500);
        if (gpu) {
          const [cos, sin] = facing(core[0] - p[0], core[1] - p[1], s / 2);
          gpu.nova(sprite, p[0], p[1], cos, sin, -sin * n.flip, cos * n.flip, alpha);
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
        const [cos, sin] = facing(core[0] - p[0], core[1] - p[1], s / shown.S);
        const a = cos; const b = sin; const c = -sin * n.flip; const d = cos * n.flip;
        const half = shown.S / 2;
        shown.el.style.transform = `matrix(${a},${b},${c},${d},${p[0] - (a + c) * half},${p[1] - (b + d) * half})`;
        // A birth cloud whose sprite has just been built fades in.
        const opacity = String(Math.round(alpha * 1000) / 1000);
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
        const [cos, sin] = facing(core[0] - p[0], core[1] - p[1]);
        covers.push({
          x: p[0], y: p[1], s, reach: s * 0.71, depth: p[2], cos, sin, flip,
          cover: sprite.cover, N: sprite.N, shade: shade * clamp((now - sprite.born) / 1500),
        });
      };
      scene.clouds.forEach((c) => {
        if (c.haze) return;
        const p = project(c.r, c.a, c.y, t);
        if (!p) return;
        add(scene.sprites[c.role][c.pick], p, c.size, c.flip, c.shade * cloudNearness(p[2]));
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
    const galaxy = [gasBox, field, novaBox];
    let loadedAt = null; let collapseAt = null; let opened = false;
    Promise.race([scene.ready, new Promise((resolve) => { setTimeout(resolve, HOLD_MAX_MS); })])
      .then(() => { loadedAt = performance.now(); });
    // A galaxy mounted again after the opening has played in this run of the script: no opening. The
    // galaxy shows at once, and the clouds are drawn in full the moment they are ready.
    const returning = openingPlayed;
    let marked = returning;
    const revealClouds = () => {
      for (const role of volumeRoles) for (const sprite of scene.sprites[role]) {
        if (sprite) sprite.born = -Infinity;
      }
    };
    if (returning) {
      collapseAt = -Infinity;
      scene.ready.then(() => {
        if (stopped) return;
        revealClouds();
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
      galaxyAlpha = Math.min(1, alpha);
      const value = alpha < 1 ? String(alpha) : '';
      if (value === galaxyShown) return;
      galaxyShown = value;
      galaxy.forEach((el) => { el.style.opacity = value; });
    };
    galaxy.forEach((el) => { el.style.opacity = '0'; });

    const spectral = SPECTRAL.map(([hex]) => rgb(hex));
    const rgba = (type, alpha) => `rgba(${spectral[type]},${alpha})`;
    // The middle of each constellation line, so a line passing behind a cloud dims there too.
    const middle = (a, b) => {
      const x = (a.r * Math.cos(a.a) + b.r * Math.cos(b.a)) / 2;
      const z = (a.r * Math.sin(a.a) + b.r * Math.sin(b.a)) / 2;
      return { r: Math.hypot(x, z), a: Math.atan2(z, x), y: (a.y + b.y) / 2 };
    };
    scene.constellations.forEach((c) => {
      if (!c.mids) c.mids = c.edges.map(([i, j]) => middle(scene.stars[i], scene.stars[j]));
    });

    // WebGL: the whole gas at time t, far to near, as drawNebula lays it down in parts.
    const gasGL = (t, core, now) => {
      projectClouds(t).forEach(({ c, p }) => {
        const h = c.size * p[2];
        const near = cloudNearness(p[2]);
        if (near <= 0) return;
        const sprite = scene.sprites[c.role][c.pick];
        if (!sprite) return;
        const layerIndex = layerBase[c.role] + c.pick;
        if (c.haze) {
          gpu.cloud(sprite, layerIndex, p[0], p[1], h, 0, 0, h, c.alpha * near, 0);
          return;
        }
        // Turned so its lit side faces the core, and faded in when its sprite has just been built.
        const fresh = clamp((now - sprite.born) / 1500);
        const [cos, sin] = facing(core[0] - p[0], core[1] - p[1], h);
        gpu.cloud(sprite, layerIndex, p[0], p[1], cos, sin, -sin * c.flip, cos * c.flip, c.alpha * near * fresh, c.shade * near * fresh);
      });
    };

    // Both backends share projection, twinkle, flare and pointer selection.
    const starSize = (s) => s.size * Math.max(2, Math.min(7, s.scale / 140));
    const starSprite = gpu
      ? (sprite, x, y, h, alpha) => gpu.sprite(sprite, x, y, h, 0, 0, h, alpha)
      : (sprite, x, y, h, alpha) => {
        ctx.globalAlpha = alpha;
        ctx.drawImage(sprite, x - h, y - h, h * 2, h * 2);
      };
    const glowGL = glow.map((v) => v / 255);
    const spectralRgb = spectral.map(color => color.map(v => v / 255));
    const drawStars = (t, b, bright, now) => {
      if (!gpu) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineWidth = 1;
      }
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
        const h = (bi.size * p[2] * (1 + flare * 1.5)) / 2;
        starSprite(scene.sprites.birth, p[0], p[1], h, Math.min(1, 0.3 + flare * 0.7) * behind * bright);
      });
      scene.stars.forEach((s) => {
        const p = project(s.r, s.a, s.y, t);
        const behind = seen(s);
        s.shown = Boolean(p);
        if (!p) return;
        [s.sx, s.sy, s.scale] = p;
        const size = starSize(s);
        if (!reaches(p, size * (s.spike ? 7 : 1))) return;
        const alpha = (0.75 + 0.25 * Math.sin(s.twinkle + t * s.twinkleRate)) * behind * bright;
        starSprite(scene.sprites.stars[s.type], s.sx, s.sy, size / 2, alpha);
        if (s.spike) {
          const turned = s.a + (TURN / (0.3 + s.r)) * t;
          const swell = 0.5 + 0.5 * Math.sin(2 * turned + s.twinkle);
          const reach = size * (4 + 3 * swell) / 2;
          const [across, up] = scene.sprites.spikes[s.type];
          const cos = Math.cos(turned); const sin = Math.sin(turned);
          const flare = alpha * (0.25 + 0.25 * swell);
          if (gpu) {
            gpu.sprite(across, s.sx, s.sy, cos * reach, sin * reach, -sin * 1.5, cos * 1.5, flare);
            gpu.sprite(up, s.sx, s.sy, cos * 1.5, sin * 1.5, -sin * reach, cos * reach, flare);
          } else {
            ctx.globalAlpha = flare;
            ctx.setTransform(cos * ratio, sin * ratio, -sin * ratio, cos * ratio, s.sx * ratio, s.sy * ratio);
            ctx.drawImage(across, -reach, -1.5, reach * 2, 3);
            ctx.drawImage(up, -1.5, -reach, 3, reach * 2);
            ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
          }
        }
      });
      const active = b >= 1 && now - pointer.at < POINTER_IDLE_MS;
      let nearest = null; let nearestGap = HIGHLIGHT_PX ** 2;
      if (active) {
        scene.constellations.forEach((c) => {
          c.members.forEach((i) => {
            const s = scene.stars[i];
            if (!s.shown) return;
            const d = (s.sx - pointer.x) ** 2 + (s.sy - pointer.y) ** 2;
            if (d < nearestGap) { nearestGap = d; nearest = c; }
          });
        });
      }
      scene.constellations.forEach((c) => {
        c.level += ((c === nearest ? 1 : 0) - c.level) * 0.08;
        if (c.level < 0.01) return;
        c.edges.forEach(([i, j], e) => {
          const a = scene.stars[i]; const bs = scene.stars[j];
          if (!a.shown || !bs.shown) return;
          const midSeen = seen(c.mids[e]);
          if (gpu) {
            gpu.line(a.sx, a.sy, bs.sx, bs.sy, spectralRgb[a.type], a.seen, spectralRgb[bs.type], bs.seen, midSeen, c.level * 0.45);
          } else {
            const line = ctx.createLinearGradient(a.sx, a.sy, bs.sx, bs.sy);
            line.addColorStop(0, rgba(a.type, a.seen));
            line.addColorStop(0.5, rgba(a.type, midSeen));
            line.addColorStop(1, rgba(bs.type, bs.seen));
            ctx.globalAlpha = c.level * 0.45;
            ctx.strokeStyle = line;
            ctx.beginPath();
            ctx.moveTo(a.sx, a.sy);
            ctx.lineTo(bs.sx, bs.sy);
            ctx.stroke();
          }
        });
        c.members.forEach((i) => {
          const s = scene.stars[i];
          if (!s.shown) return;
          const h = (starSize(s) * 3) / 2;
          starSprite(scene.sprites.stars[s.type], s.sx, s.sy, h, c.level * 0.6 * s.seen);
        });
      });
    };

    // WebGL: clouds are packed and uploaded as they arrive, a few milliseconds a frame, so the first
    // frame that draws them has nothing left to prepare. Mostly this happens while the singularity holds.
    const GL_ROLES = ['diffusing', 'dust', 'young', 'old', 'forming', 'nova'];
    // The texture array's smaller sizes are made once, when every cloud is in (making them for the whole
    // array on each arrival would queue up a dozen passes on the GPU).
    let preparedAll = false;
    const prepareGL = (budget) => {
      if (preparedAll) return;
      const until = performance.now() + budget;
      let missing = false;
      for (const role of GL_ROLES) {
        const list = scene.sprites[role];
        for (let i = 0; i < list.length; i++) {
          if (!list[i]) { missing = true; continue; }
          if (performance.now() > until) return;
          gpu.prepare(list[i], role === 'nova' ? -1 : layerBase[role] + i);
        }
      }
      if (!missing) { gpu.flush(); preparedAll = true; }
    };

    const draw = (now) => {
      const t = (now - begun) / 1000;
      if (gpu) prepareGL(4);
      const core = project(0, 0, 0, t);
      if (collapseAt === null && loadedAt !== null) collapseAt = Math.max(loadedAt, begun + HOLD_MIN_MS);
      const since = collapseAt === null ? -1 : now - collapseAt;

      // With WebGL the top canvas is hidden once the opening is over, and left alone.
      if (!viewHidden) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, view.width, view.height);
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      }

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
        revealClouds();
        if (still) redrawAll();
        else {
          // While they fly the clouds are a blur of motion, so the gas is drawn at a lower resolution.
          burst = 0;
          if (gpu) gpu.scale(FLIGHT_SCALE);
          else sizeScaled(nebula, view.width, view.height, FLIGHT_SCALE);
        }
      }
      const b = clamp((since - collapseMs) / burstMs);
      if (b >= 1 && !marked) { marked = true; openingPlayed = true; }
      const flying = !still && b < 1;
      if (still) showGalaxy(b);
      let updateGas = false;
      if (gpu) {
        // Refresh gas on every burst frame and reuse its framebuffer during slow settled motion.
        if (flying) {
          burst = b;
          showGalaxy(1);
        } else {
          if (!still) showGalaxy(1);
          if (burst < 1) { burst = 1; vignette = null; gpu.scale(GL_GAS_SCALE); }
        }
        if (frame % NEAR_EVERY === 0) occlude(t);
        frame++;
        updateGas = flying || gpu.gasDue(now);
        if (updateGas) gasGL(t, core, now);
        drawNear(t, core, now);
      } else if (flying) {
        // The clouds are on their way out: the whole gas is drawn every frame, unsharpened.
        burst = b;
        showGalaxy(1);
        drawNebula(t, 0, true);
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
          sizeScaled(nebula, view.width, view.height, NEBULA_SCALE);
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
        sharpenRows(Math.ceil(nebula.height / (NEBULA_EVERY - 1)));
        frame++;
      }
      const bright = still ? b : 1;

      drawStars(t, b, bright, now);

      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      if (flying) drawVignette(b, core);
      ctx.globalAlpha = 1;
      if (gpu) {
        gpu.render(width, height, core, glowGL, flying ? 0 : SHARPEN, galaxyAlpha, now, updateGas);
        if (!flying && b >= 1 && !viewHidden) {
          // The opening is over: the top canvas is hidden and its pixels let go (a new size clears it).
          view.style.visibility = 'hidden';
          view.width = 1; view.height = 1;
          viewHidden = true;
        }
      }
    };

    let stopped = false;
    let resizePending = true;
    let animation = 0;
    let idle = 0;
    const schedule = () => {
      if (stopped) return;
      cancelAnimationFrame(animation);
      clearTimeout(idle);
      if (!layer.isConnected) { stop(); return; }
      if (onScreen && !document.hidden) animation = requestAnimationFrame(loop);
      else idle = setTimeout(schedule, 1000);
    };
    const loop = (now) => {
      // A site that swaps pages in place may take the layer out; the galaxy then stops for good.
      if (!layer.isConnected) { stop(); return; }
      if (!onScreen || document.hidden) { schedule(); return; }
      animation = requestAnimationFrame(loop);
      // Keep the old bitmap through layout and replace it in the same animation frame as the draw.
      const resized = resizePending && resize();
      resizePending = false;
      if (width < 1 || height < 1 || (!resized && now - last < FRAME_MS - 1)) return;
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

    // The first size is taken at once. Later changes hold the camera at its size, centred, until
    // resizing has paused; the next frame then resizes the camera to the window, before it is shown.
    // Growing past the camera resizes it at once, larger than the window by GROW_BUFFER, so no edge shows.
    let resizeTimer = 0;
    let held = false;
    const holdAt = (w, h) => {
      layer.style.setProperty('--constellation-held-width', `${w}px`);
      layer.style.setProperty('--constellation-held-height', `${h}px`);
    };
    const release = () => {
      held = false;
      layer.classList.remove('constellation--held');
      resizePending = true;
    };
    const sizes = new ResizeObserver(([entry]) => {
      clearTimeout(resizeTimer);
      if (width < 1 || height < 1) { resizePending = true; return; }
      const box = entry.contentRect;
      if (!held) {
        held = true;
        holdAt(width, height);
        layer.classList.add('constellation--held');
      }
      // resize() measures the top canvas, which takes the held size.
      if (box.width > width + 0.5 || box.height > height + 0.5) {
        // Each side at least the window plus the buffer, never smaller than it already is.
        holdAt(Math.max(width, Math.ceil(box.width * (1 + GROW_BUFFER))), Math.max(height, Math.ceil(box.height * (1 + GROW_BUFFER))));
        resizePending = true;
      }
      resizeTimer = setTimeout(release, RESIZE_DELAY_MS);
    });
    // The layer, not the top canvas: while held, the camera's canvases keep their size.
    sizes.observe(layer);
    const sight = new IntersectionObserver((entries) => { onScreen = entries[entries.length - 1].isIntersecting; schedule(); });
    sight.observe(view);
    document.addEventListener('visibilitychange', schedule);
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
      active.delete(layer);
      layer.removeEventListener('constellationbg:unmount', stop);
      cancelAnimationFrame(animation);
      clearTimeout(idle);
      clearTimeout(resizeTimer);
      document.removeEventListener('visibilitychange', schedule);
      keepClock();
      window.removeEventListener('pointermove', onPointer);
      window.removeEventListener('touchmove', onTouch);
      window.removeEventListener('pagehide', keepClock);
      sizes.disconnect();
      sight.disconnect();
      if (gpu) gpu.destroy();
      if (worker) worker.terminate();
    };
    layer.addEventListener('constellationbg:unmount', stop);
    animation = requestAnimationFrame(loop);
  };

  document.addEventListener('constellationbg:mount', (event) => start(event.target));
  // Tells the loader the renderer is already listening, should it be on the page some other way.
  window.ConstellationBGRenderer = true;
})();
