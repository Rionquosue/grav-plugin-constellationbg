// Replaces every background that uses the Constellation marker image with the live background
// from bgfiles/, sized to fill it. The renderer is fetched only when the page uses the marker; once
// it has loaded, each mounted layer gets a `constellationbg:mount` event.
(() => {
  const config = window.ConstellationBG;
  if (!config || !config.marker) return;

  const usesMarker = (image) => typeof image === 'string' && image.includes(config.marker);
  const sides = ['top', 'right', 'bottom', 'left'];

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
    sides.forEach((side) => { el.style[side] = cs[side]; });
    if (sides.some((side) => cs[side] === 'auto')) {
      el.style.width = cs.width;
      el.style.height = cs.height;
    }
    if (pseudo === '::before') {
      host.classList.add('constellationbg-host--before');
      host.prepend(el);
    } else {
      host.classList.add('constellationbg-host--after');
      host.append(el);
    }
    return el;
  };

  const found = [];
  document.querySelectorAll('body, body *').forEach((host) => {
    if (host.classList.contains('constellationbg') || host.closest('.constellationbg')) return;
    if (usesMarker(getComputedStyle(host).backgroundImage)) found.push([host, null]);
    ['::before', '::after'].forEach((pseudo) => {
      if (usesMarker(getComputedStyle(host, pseudo).backgroundImage)) found.push([host, pseudo]);
    });
  });

  if (!found.length) return;
  // The layers go in at once (black until drawn); the renderer starts them when it has loaded.
  const layers = found.map(([host, pseudo]) => (pseudo ? mountOnPseudo(host, pseudo) : mountOnElement(host)));
  const mount = () => layers.forEach((el) => el.dispatchEvent(new CustomEvent('constellationbg:mount', { bubbles: true })));
  if (window.ConstellationBGRenderer) { mount(); return; }
  const script = document.createElement('script');
  script.src = config.renderer;
  script.async = true;
  script.addEventListener('load', mount);
  document.head.append(script);
})();
