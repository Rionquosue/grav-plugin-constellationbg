// Placeholder background: draws stars on the canvas and redraws them whenever the layer changes size.
document.addEventListener('constellationbg:mount', (event) => {
  const canvas = event.target.querySelector('canvas.constellation');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const stars = Array.from({ length: 150 }, () => [Math.random(), Math.random(), Math.random() * 1.2 + 0.3]);

  const draw = () => {
    const ratio = window.devicePixelRatio || 1;
    const { width, height } = canvas.getBoundingClientRect();
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.fillStyle = '#fff3c2';
    stars.forEach(([x, y, r]) => {
      ctx.beginPath();
      ctx.arc(x * width, y * height, r, 0, Math.PI * 2);
      ctx.fill();
    });
  };

  new ResizeObserver(draw).observe(canvas);
});
