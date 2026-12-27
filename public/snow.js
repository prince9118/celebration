(function initSnowfall() {
  const canvas = document.getElementById('snow-canvas');
  if (!canvas) return;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  let width = 0;
  let height = 0;
  const flakes = [];
  const FLAKE_COUNT = 55;

  function resize() {
    width = canvas.width = window.innerWidth;
    height = canvas.height = window.innerHeight;
  }

  function createFlake(startTop = false) {
    const isGoldSparkle = Math.random() < 0.25;
    return {
      x: Math.random() * width,
      y: startTop ? -10 : Math.random() * height,
      r: isGoldSparkle ? 1.6 + Math.random() * 2.2 : 1.4 + Math.random() * 2.8,
      speedY: 0.45 + Math.random() * 0.95,
      speedX: (Math.random() - 0.5) * 0.45,
      alpha: 0.35 + Math.random() * 0.55,
      sway: Math.random() * Math.PI * 2,
      gold: isGoldSparkle,
    };
  }

  resize();
  for (let i = 0; i < FLAKE_COUNT; i += 1) {
    flakes.push(createFlake(false));
  }

  window.addEventListener('resize', resize);

  function tick() {
    ctx.clearRect(0, 0, width, height);
    for (let i = 0; i < flakes.length; i += 1) {
      const f = flakes[i];
      f.sway += 0.015;
      f.y += f.speedY;
      f.x += f.speedX + Math.sin(f.sway) * 0.25;

      if (f.y > height + 8) {
        flakes[i] = createFlake(true);
      } else if (f.x > width + 8) {
        f.x = -6;
      } else if (f.x < -8) {
        f.x = width + 6;
      }

      ctx.beginPath();
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      ctx.fillStyle = f.gold
        ? `rgba(255, 209, 102, ${f.alpha})`
        : `rgba(255, 255, 255, ${f.alpha})`;
      ctx.fill();
    }
    requestAnimationFrame(tick);
  }

  requestAnimationFrame(tick);
})();
