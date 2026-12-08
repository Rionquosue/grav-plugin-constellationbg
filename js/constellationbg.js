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
  const fitElement = (host, el) => {
    const style = getComputedStyle(host);
    if (host === document.body && style.backgroundAttachment === 'fixed') {
      el.classList.add('constellationbg--viewport');
      el.style.position = 'fixed';
      pinViewport(el);
    } else {
      el.classList.remove('constellationbg--viewport');
      if (viewportSizes.delete(el)) {
        el.style.removeProperty('width');
        el.style.removeProperty('height');
      }
      el.style.removeProperty('position');
      if (style.position === 'static') host.style.position = 'relative';
    }
  };

  const mountOnElement = (host) => {
    const el = layer();
    host.classList.add('constellationbg-host');
    host.prepend(el);
    fitElement(host, el);
    return el;
  };

  // A ::before or ::after background: the layer takes the pseudo-element's place and box.
  const fitPseudo = (host, pseudo, el) => {
    const cs = getComputedStyle(host, pseudo);
    el.style.position = cs.position === 'static' ? 'absolute' : cs.position;
    el.style.zIndex = cs.zIndex;
    const fullscreen = fillsViewport(host, cs) && cs.transform === 'none' && cs.translate === 'none';
    if (fullscreen) {
      if (!el.classList.contains('constellationbg--viewport')) {
        el.style.cssText = '';
        el.style.position = 'fixed';
        el.style.zIndex = cs.zIndex;
        el.classList.add('constellationbg--viewport');
      }
      pinViewport(el);
    } else {
      viewportSizes.delete(el);
      el.classList.remove('constellationbg--viewport');
      for (const property of [...sides, 'width', 'height', 'boxSizing', 'marginTop', 'marginRight',
        'marginBottom', 'marginLeft', 'transform', 'transformOrigin', 'translate', 'scale', 'rotate']) {
        el.style[property] = cs[property];
      }
    }
  };

  const mountOnPseudo = (host, pseudo) => {
    const el = layer();
    fitPseudo(host, pseudo, el);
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
    pending.unobserve(el);
    el.dispatchEvent(new Event('constellationbg:unmount'));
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

  // Hidden product dialogs can contain many markers. Allocate their renderer on first visibility.
  const pending = new IntersectionObserver((entries) => {
    for (const { target: el, isIntersecting } of entries) {
      if (!isIntersecting || !el.isConnected || !el.getClientRects().length) continue;
      pending.unobserve(el);
      loadRenderer().then(() => {
        if (el.isConnected) el.dispatchEvent(new CustomEvent('constellationbg:mount', { bubbles: true }));
      });
    }
  });

  const scan = () => {
    mounted = mounted.filter((m) => {
      const keep = m.host.isConnected && m.el.isConnected && stillUsesMarker(m.host, m.pseudo);
      if (!keep) unmount(m);
      else if (m.pseudo) fitPseudo(m.host, m.pseudo, m.el);
      else fitElement(m.host, m.el);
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
    added.forEach(({ el }) => pending.observe(el));
  };

  // Page builders may detach a host without requesting a new marker scan.
  new MutationObserver((records) => {
    if (!mounted.length || !records.some(record => record.removedNodes.length)) return;
    mounted = mounted.filter(m => {
      if (m.host.isConnected && m.el.isConnected) return true;
      unmount(m);
      return false;
    });
  }).observe(document.body, { childList: true, subtree: true });

  scan();
  const resizeViewports = () => {
    mounted.forEach(({ host, pseudo, el }) => {
      if (pseudo) fitPseudo(host, pseudo, el);
      else if (host === document.body) fitElement(host, el);
    });
  };
  window.addEventListener('resize', resizeViewports, { passive: true });
  touchViewport.addEventListener('change', resizeViewports);
  screen.orientation?.addEventListener('change', resizeViewports);
  // A site that swaps pages in place dispatches this on the document after each swap.
  document.addEventListener('constellationbg:scan', scan);
})();
