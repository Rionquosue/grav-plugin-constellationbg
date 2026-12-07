// Replaces every background that uses the Constellation marker image with the live background
// from bgfiles/, sized to fill it. The renderer is fetched only when the page uses the marker; once
// it has loaded, each mounted layer gets a `constellationbg:mount` event. A `constellationbg:scan` event
// on the document scans again, for sites that swap pages in place.
(() => {
  const config = window.ConstellationBG;
  if (!config || !config.marker) return;

  const usesMarker = (image) => typeof image === 'string' && image.includes(config.marker);
  const sides = ['top', 'right', 'bottom', 'left'];
  const touchViewport = window.matchMedia('(pointer: coarse)');
  const viewportSizes = new WeakMap();

  // Recognize fullscreen backgrounds in layout CSS pixels, including wide phone layouts.
  // Pinching changes the visual viewport without changing the background's layout.
  const fillsViewport = (host, style) => {
    if (host !== document.body || style.position !== 'fixed'
      || parseFloat(style.top) !== 0 || parseFloat(style.left) !== 0) return false;
    const root = document.documentElement;
    return parseFloat(style.width) >= root.clientWidth - 1
      && parseFloat(style.height) >= Math.min(root.clientHeight, window.innerHeight) - 1;
  };

  // Measure the large viewport in CSS pixels once. Height-only viewport changes from browser
  // controls must not resize the live canvas. A width or device orientation change can remeasure it.
  const pinViewport = (el) => {
    if (!touchViewport.matches) {
      if (viewportSizes.delete(el)) {
        el.style.removeProperty('width');
        el.style.removeProperty('height');
      }
      return;
    }
    const key = `${document.documentElement.clientWidth}:${screen.orientation?.angle ?? ''}`;
    if (viewportSizes.get(el) === key) return;
    el.style.removeProperty('width');
    el.style.removeProperty('height');
    const { width, height } = el.getBoundingClientRect();
    if (width < 1 || height < 1) return;
    el.style.width = `${width}px`;
    el.style.height = `${height}px`;
    viewportSizes.set(el, key);
  };

  const layer = () => {
    const el = document.createElement('div');
    el.className = 'constellationbg';
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = config.html;
    return el;
  };

  // The element's own background: the layer fills the element, behind its content.
  const mountOnElement = (host) => {
    const el = layer();
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    host.classList.add('constellationbg-host');
    host.prepend(el);
    return el;
  };

  // A ::before or ::after background: the layer takes the pseudo-element's place and box.
  const mountOnPseudo = (host, pseudo) => {
    const cs = getComputedStyle(host, pseudo);
    const el = layer();
    el.style.position = cs.position === 'static' ? 'absolute' : cs.position;
    el.style.zIndex = cs.zIndex;
    if (fillsViewport(host, cs)) {
      el.classList.add('constellationbg--viewport');
    } else {
      sides.forEach((side) => { el.style[side] = cs[side]; });
      if (sides.some((side) => cs[side] === 'auto')) {
        el.style.width = cs.width;
        el.style.height = cs.height;
      }
    }
    if (pseudo === '::before') {
      host.classList.add('constellationbg-host--before');
      host.prepend(el);
    } else {
      host.classList.add('constellationbg-host--after');
      host.append(el);
    }
    if (el.classList.contains('constellationbg--viewport')) pinViewport(el);
    return el;
  };

  const HOST_CLASS = { null: 'constellationbg-host', '::before': 'constellationbg-host--before', '::after': 'constellationbg-host--after' };
  // Whether the host's background (or its pseudo-element's) is the marker. The host class hides the
  // marker once a layer is in, so it is taken off while the page's own style is read.
  const stillUsesMarker = (host, pseudo) => {
    const name = HOST_CLASS[pseudo];
    const had = host.classList.contains(name);
    if (had) host.classList.remove(name);
    const uses = usesMarker(getComputedStyle(host, pseudo).backgroundImage);
    if (had) host.classList.add(name);
    return uses;
  };

  // Mounted layers, so a later scan (after the page's content or style is swapped) can keep, add or
  // remove them. A removed layer's renderer stops on its own once the layer is out of the page.
  let mounted = [];
  let renderer = null;

  const unmount = ({ host, pseudo, el }) => {
    el.remove();
    host.classList.remove(HOST_CLASS[pseudo]);
  };

  const loadRenderer = () => {
    if (window.ConstellationBGRenderer) return Promise.resolve();
    renderer ??= new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = config.renderer;
      script.async = true;
      script.addEventListener('load', resolve);
      document.head.append(script);
    });
    return renderer;
  };

  const scan = () => {
    mounted = mounted.filter((m) => {
      const keep = m.host.isConnected && m.el.isConnected && stillUsesMarker(m.host, m.pseudo);
      if (!keep) unmount(m);
      return keep;
    });

    const found = [];
    document.querySelectorAll('body, body *').forEach((host) => {
      if (host.classList.contains('constellationbg') || host.closest('.constellationbg')) return;
      [null, '::before', '::after'].forEach((pseudo) => {
        if (mounted.some((m) => m.host === host && m.pseudo === pseudo)) return;
        if (usesMarker(getComputedStyle(host, pseudo).backgroundImage)) found.push([host, pseudo]);
      });
    });
    if (!found.length) return;

    // The layers go in at once (black until drawn); the renderer starts them when it has loaded.
    const added = found.map(([host, pseudo]) => ({ host, pseudo, el: pseudo ? mountOnPseudo(host, pseudo) : mountOnElement(host) }));
    mounted.push(...added);
    loadRenderer().then(() => added.forEach(({ el }) => {
      if (el.isConnected) el.dispatchEvent(new CustomEvent('constellationbg:mount', { bubbles: true }));
    }));
  };

  scan();
  const resizeViewports = () => {
    mounted.forEach(({ el }) => {
      if (el.classList.contains('constellationbg--viewport')) pinViewport(el);
    });
  };
  window.addEventListener('resize', resizeViewports, { passive: true });
  touchViewport.addEventListener('change', resizeViewports);
  screen.orientation?.addEventListener('change', resizeViewports);
  // A site that swaps pages in place dispatches this on the document after each swap.
  document.addEventListener('constellationbg:scan', scan);
})();
