// Payday's mascots: money bags with eyes, drawn in SVG (no image files).
// drawParade(el) fills an element with a stream of bags that climbs from bottom-left to top-right.
// Their eyes follow the pointer; with reduced motion on, they sit still.
(function () {
  const COLORS = [
    ["#FFCF33", "#D9A300"], // yellow
    ["#FF7A2F", "#D2541A"], // orange
    ["#F25C8A", "#C63A66"], // pink
    ["#9A6BFF", "#7046DC"], // purple
    ["#35B26B", "#1F8549"], // green
    ["#16A6A0", "#0D7C77"], // teal
    ["#EF4B3C", "#BE2F20"], // red
  ];
  const MOODS = ["look", "look", "look", "wide", "sleepy", "shades", "look", "wide"];

  // Small seeded random, so the parade looks the same on every load.
  function rng(seed) {
    return () => {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function eyes(mood, shade) {
    const xs = [38, 62];
    if (mood === "shades") {
      return `<g><rect x="25" y="55" width="23" height="15" rx="7" fill="#141414"/><rect x="52" y="55" width="23" height="15" rx="7" fill="#141414"/>
        <path d="M48 60 h4" stroke="#141414" stroke-width="3"/><path d="M30 59 l6 -2" stroke="#fff" stroke-width="2" stroke-linecap="round" opacity=".7"/></g>`;
    }
    const ry = mood === "wide" ? 12 : 10;
    const r = mood === "wide" ? 4 : 5;
    const white = xs.map((x) => `<ellipse cx="${x}" cy="63" rx="8.5" ry="${ry}" fill="#fff"/>`).join("");
    const pupils = `<g class="pupils">${xs.map((x) => `<circle cx="${x}" cy="64" r="${r}" fill="#141414"/>`).join("")}</g>`;
    const lids = mood === "sleepy" ? xs.map((x) => `<path d="M${x - 9.5} 63 A9.5 10.5 0 0 1 ${x + 9.5} 63 Z" fill="${shade}"/>`).join("") : "";
    return white + pupils + lids;
  }

  function bagSvg(color, shade, mood) {
    return `<svg viewBox="0 0 100 112" aria-hidden="true">
      <path d="M37 31 L27 13 Q36 17 42 19 L50 6 L58 19 Q64 17 73 13 L63 31 Z" fill="${color}"/>
      <path d="M50 29 C25 29 7 57 9 81 C11 101 30 108 50 108 C70 108 89 101 91 81 C93 57 75 29 50 29 Z" fill="${color}"/>
      <path d="M33 30 Q50 39 67 30 Q70 35 65 39 Q50 46 35 39 Q30 35 33 30 Z" fill="${shade}"/>
      ${eyes(mood, shade)}
      <text x="50" y="99" text-anchor="middle" font-family="DM Sans, Arial, sans-serif" font-weight="800" font-size="20" fill="${shade}">$</text>
    </svg>`;
  }

  /** One bag, for places that want a single mascot (empty states, payslips). */
  window.bagIcon = function (i = 0, mood = "look") {
    const [c, s] = COLORS[i % COLORS.length];
    return `<span class="bag-icon">${bagSvg(c, s, mood)}</span>`;
  };

  window.drawParade = function (el, opts = {}) {
    const rand = rng(opts.seed ?? 7);
    const W = el.clientWidth || 800;
    const H = el.clientHeight || 400;
    const count = Math.round(Math.min(90, Math.max(28, W / 15)) * (opts.density ?? 1));
    const bags = [];
    for (let i = 0; i < count; i++) {
      const t = Math.pow(rand(), 0.85); // more bags near the start of the stream
      const x = t * W * 1.04 - W * 0.04;
      const curve = H - H * Math.pow(t, 2.1) * 0.92 * (opts.climb ?? 1); // hugs the bottom, then climbs on the right
      const size = (opts.max ?? 92) * (1 - t * 0.62) * (0.7 + rand() * 0.45);
      const y = curve - size * 0.55 + (rand() - 0.5) * size * 1.5;
      const [c, s] = COLORS[Math.floor(rand() * COLORS.length)];
      const mood = MOODS[Math.floor(rand() * MOODS.length)];
      bags.push({ x, y, size, c, s, mood, rot: (rand() - 0.5) * 34, delay: -rand() * 4, dur: 3 + rand() * 2.5 });
    }
    // A big pile along the bottom, cut off by the edge, where the stream starts.
    const pile = Math.round((W / 55) * (opts.density ?? 1));
    for (let i = 0; i < pile; i++) {
      const u = Math.pow(rand(), 1.3);
      const size = (opts.max ?? 92) * (1.05 + rand() * 0.5) * (1 - u * 0.45);
      const x = u * W * 0.72 - size * 0.3;
      const y = H - size * (0.4 + rand() * 0.45);
      const [c, s] = COLORS[Math.floor(rand() * COLORS.length)];
      const mood = MOODS[Math.floor(rand() * MOODS.length)];
      bags.push({ x, y, size, c, s, mood, rot: (rand() - 0.5) * 40, delay: -rand() * 4, dur: 3 + rand() * 2.5 });
    }
    bags.sort((a, b) => a.y - b.y); // lower bags in front
    el.innerHTML = bags
      .map(
        (b) => `<div class="bag" style="left:${b.x.toFixed(0)}px;top:${b.y.toFixed(0)}px;width:${b.size.toFixed(0)}px;--rot:${b.rot.toFixed(1)}deg;animation-delay:${b.delay.toFixed(2)}s;animation-duration:${b.dur.toFixed(2)}s">${bagSvg(b.c, b.s, b.mood)}</div>`,
      )
      .join("");
  };

  // Eyes follow the pointer anywhere on the page.
  let frame = 0;
  window.addEventListener("pointermove", (e) => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      document.querySelectorAll(".bag, .bag-icon").forEach((bag) => {
        const r = bag.getBoundingClientRect();
        if (r.bottom < 0 || r.top > innerHeight) return;
        const dx = e.clientX - (r.left + r.width / 2);
        const dy = e.clientY - (r.top + r.height * 0.57);
        const d = Math.hypot(dx, dy) || 1;
        const k = Math.min(1, d / 160) * 3.2;
        const p = bag.querySelector(".pupils");
        if (p) p.setAttribute("transform", `translate(${((dx / d) * k).toFixed(2)} ${((dy / d) * k).toFixed(2)})`);
      });
    });
  });
})();
