export function startNetworkAnimation() {
  const canvas = document.querySelector<HTMLCanvasElement>("#wwLiveNetwork"),
    box = document.getElementById("walwelHero");
  if (!canvas || !box) return () => {};
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  let width = 0,
    height = 0,
    time = 0,
    last = 0,
    frameId = 0,
    inView = true;
  const stars = Array.from({ length: 44 }, () => ({
    x: Math.random(),
    y: Math.random(),
  }));
  function draw() {
    ctx!.clearRect(0, 0, width, height);
    const points = stars.map((p, i) => ({
      x: p.x * width + Math.sin(time * 0.3 + i) * 16,
      y: p.y * height + Math.cos(time * 0.25 + i) * 18,
    }));
    points.forEach((p, i) => {
      ctx!.fillStyle = "#0fd29675";
      ctx!.beginPath();
      ctx!.arc(p.x, p.y, 1.7, 0, Math.PI * 2);
      ctx!.fill();
      points.slice(i + 1).forEach((q) => {
        const distance = Math.hypot(p.x - q.x, p.y - q.y);
        if (distance >= 150) return;
        ctx!.strokeStyle = `rgba(15,210,150,${(1 - distance / 150) * 0.18})`;
        ctx!.beginPath();
        ctx!.moveTo(p.x, p.y);
        ctx!.lineTo(q.x, q.y);
        ctx!.stroke();
        const progress = (time * 0.22 + i * 0.21) % 1;
        ctx!.fillStyle = "#0fd29680";
        ctx!.fillRect(
          p.x + (q.x - p.x) * progress,
          p.y + (q.y - p.y) * progress,
          2,
          2,
        );
      });
    });
  }
  function frame(now: number) {
    frameId = 0;
    if (!inView || document.hidden || reduce.matches) return;
    if (now - last >= 32) {
      time += Math.min((now - last) / 1000, 0.08);
      last = now;
      draw();
    }
    frameId = requestAnimationFrame(frame);
  }
  function sync() {
    cancelAnimationFrame(frameId);
    frameId = 0;
    last = performance.now();
    if (inView && !document.hidden && !reduce.matches)
      frameId = requestAnimationFrame(frame);
    else draw();
  }
  function resize() {
    width = box!.clientWidth;
    height = box!.clientHeight;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    canvas!.width = Math.round(width * ratio);
    canvas!.height = Math.round(height * ratio);
    ctx!.setTransform(ratio, 0, 0, ratio, 0, 0);
    draw();
  }
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(box);
  const intersection = new IntersectionObserver(
    (entries) => {
      inView = entries[0].isIntersecting;
      sync();
    },
    { rootMargin: "60px" },
  );
  intersection.observe(box);
  document.addEventListener("visibilitychange", sync);
  reduce.addEventListener("change", sync);
  resize();
  sync();
  return () => {
    cancelAnimationFrame(frameId);
    resizeObserver.disconnect();
    intersection.disconnect();
    document.removeEventListener("visibilitychange", sync);
    reduce.removeEventListener("change", sync);
  };
}
