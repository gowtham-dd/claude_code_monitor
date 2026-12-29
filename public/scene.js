// The picture in the middle: sun rays, a city, a burst behind Jarvis, and lightning to each chat.
// All of it is drawn on one canvas. Jarvis stands in front of it as a normal picture.
const TAU = Math.PI * 2, INK = '#1a1c2c';
const LOOK = { ready: ['#ffd52e', '#ff9d1c'], working: ['#ffd52e', '#f0412f'], needs: ['#ff6a4d', '#c7141c'], thinking: ['#c9a7ff', '#6a3fd0'], speaking: ['#8ff0a4', '#1f9d4d'] };
const OUT = ['Zip!', 'Zap!', 'Whoosh!'], BACK = ['Pow!', 'Bam!', 'Boom!'];
/** The same number for the same place each time, so that a drawing does not flicker. */
const odd = (i, seed) => { const x = Math.sin(i * 127.1 + seed * 311.7) * 43758.5453; return x - Math.floor(x); };

export class Scene {
  constructor(canvas) {
    Object.assign(this, { canvas, g: canvas.getContext('2d'), mode: 'ready', links: [], pulses: [], w: 0, h: 0, r: 0, last: 0, words: 0 });
    this.still = matchMedia('(prefers-reduced-motion: reduce)');
    const loop = (t) => {
      requestAnimationFrame(loop);
      // A comic does not need many pictures a second. Nothing is drawn while hidden.
      const rest = this.pulses.length ? 32 : this.still.matches ? 1000 : 80;
      if (!this.w || !canvas.offsetParent || t - this.last < rest) return;
      this.last = t; this.draw(t);
    };
    requestAnimationFrame(loop);
  }

  size(w, h, r, y) {
    const k = Math.min(2, devicePixelRatio || 1);
    if (this.w === w && this.h === h && this.k === k && this.r === r) return;
    this.canvas.width = Math.round(w * k); this.canvas.height = Math.round(h * k);
    Object.assign(this, { w, h, r, k, x: w / 2, y, last: 0 });
    this.front = this.city();
  }

  /** links: [{ id, x, y, state, color }], where x,y is the edge of that chat's box. */
  connect(links) { this.links = links; }

  /** A message on its way: out is you to Claude, back is Claude to you. */
  pulse(id, back) { if (!this.still.matches && this.pulses.length < 8) this.pulses.push({ id, back, at: performance.now() }); }

  /** The dots and the houses never move, so they are drawn only once. */
  city() {
    const c = document.createElement('canvas'); c.width = this.canvas.width; c.height = this.canvas.height;
    const g = c.getContext('2d'), { w, h, r } = this; g.scale(this.k, this.k);
    g.fillStyle = 'rgba(20,92,170,.34)'; g.beginPath();
    for (let j = 0, y = 0; y < h + 9; j++, y += 8) for (let x = j % 2 ? 4.5 : 0; x < w + 9; x += 9) {
      const far = Math.hypot(x - this.x, y - this.y) / Math.hypot(w / 2, h / 2), s = Math.max(0, far - 0.42) * 4.6;
      if (s > 0.4) { g.moveTo(x + s, y); g.arc(x, y, Math.min(s, 3.4), 0, TAU); }
    }
    g.fill();
    for (const [row, color, light] of [[0, '#5ea3df', null], [1, '#23407f', '#ffe14d']]) {
      let x = -10;
      for (let i = 0; x < w; i++) {
        const wide = 26 + odd(i, row + 3) * 34, tall = Math.min(h * 0.3, r) * (row ? 0.28 + odd(i, row + 9) * 0.42 : 0.55 + odd(i, row + 5) * 0.55), top = h - tall;
        g.fillStyle = color; g.strokeStyle = INK; g.lineWidth = row ? 2.2 : 1.4;
        g.beginPath(); g.moveTo(x, h + 4); g.lineTo(x, top);
        if (odd(i, 21) > 0.7) { g.lineTo(x + wide / 2, top - 12); g.lineTo(x + wide, top); } else if (odd(i, 21) > 0.45) { g.lineTo(x + wide * 0.3, top); g.lineTo(x + wide * 0.3, top - 7); g.lineTo(x + wide * 0.7, top - 7); g.lineTo(x + wide * 0.7, top); }
        g.lineTo(x + wide, top); g.lineTo(x + wide, h + 4); g.closePath(); g.fill(); g.stroke();
        if (light) { g.fillStyle = light; for (let a = 0, yy = top + 8; yy < h - 6; yy += 11, a++) for (let b = 0, xx = x + 6; xx < x + wide - 7; xx += 9, b++) if (odd(i * 40 + a * 7 + b, 2) > 0.52) g.fillRect(xx, yy, 4, 5.5); }
        x += wide;
      }
    }
    return c;
  }

  star(x, y, far, near, n, seed) {
    const { g } = this; g.beginPath();
    for (let i = 0; i < n * 2; i++) { const a = (i / (n * 2)) * TAU - 0.2, d = i % 2 ? near * (0.94 + odd(i, seed) * 0.12) : far * (0.84 + odd(i, seed) * 0.2); g.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d); }
    g.closePath();
  }

  bolt(l, seed) {
    const a = Math.atan2(l.y - this.y, l.x - this.x), x0 = this.x + Math.cos(a) * this.r * 0.8, y0 = this.y + Math.sin(a) * this.r * 0.8;
    const dx = l.x - x0, dy = l.y - y0, len = Math.hypot(dx, dy) || 1, n = Math.max(3, Math.round(len / 26)), out = [[x0, y0]];
    for (let i = 1; i < n; i++) { const p = i / n, o = (i % 2 ? 1 : -1) * (5 + odd(i, seed) * 7); out.push([x0 + dx * p - (dy / len) * o, y0 + dy * p + (dx / len) * o]); }
    return [...out, [l.x, l.y]];
  }

  draw(t) {
    const { g, w, h, r, x, y } = this, still = this.still.matches, [light, dark] = LOOK[this.mode], calm = still || this.mode === 'ready';
    g.setTransform(this.k, 0, 0, this.k, 0, 0);
    g.fillStyle = '#a9defa'; g.fillRect(0, 0, w, h);
    const far = Math.hypot(w, h), turn = still ? 0 : t / 26_000;
    g.fillStyle = '#d6f1ff'; g.beginPath();
    for (let i = 0; i < 18; i++) { const a = turn + (i * TAU) / 18; g.moveTo(x, y); g.lineTo(x + Math.cos(a) * far, y + Math.sin(a) * far); g.lineTo(x + Math.cos(a + TAU / 36) * far, y + Math.sin(a + TAU / 36) * far); }
    g.fill();
    g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(this.front, 0, 0); g.setTransform(this.k, 0, 0, this.k, 0, 0);
    g.lineJoin = 'round'; g.lineCap = 'round';

    // While there is work the lines change a few times a second, as if drawn again by hand.
    const boil = calm ? 1 : 1 + (Math.floor(t / 210) % 3);
    for (const l of this.links) {
      const busy = l.state === 'working', call = l.state === 'needs-you' || l.state === 'quiet';
      const p = busy || call ? this.bolt(l, busy ? boil + l.y : 4) : null;
      g.beginPath();
      if (p) p.forEach(([a, b], i) => (i ? g.lineTo(a, b) : g.moveTo(a, b))); else { g.moveTo(x, y); g.lineTo(l.x, l.y); g.setLineDash([1, 11]); }
      g.strokeStyle = INK; g.lineWidth = p ? 9 : 5; g.stroke(); g.setLineDash([]);
      if (p) { g.strokeStyle = call ? '#ff5a3c' : '#ffe14d'; g.lineWidth = 4.5; g.stroke(); }
    }
    g.fillStyle = g.strokeStyle = INK; g.lineWidth = 3;
    this.star(x + 5, y + 6, r * 1.2, r * 0.9, 17, boil); g.fill();
    this.star(x, y, r * 1.2, r * 0.9, 17, boil); g.fillStyle = dark; g.fill(); g.stroke();
    this.star(x, y, r * 1.0, r * 0.76, 17, boil + 5); g.fillStyle = light; g.fill(); g.lineWidth = 2; g.stroke();
    g.save(); g.clip(); g.fillStyle = dark; g.globalAlpha = 0.4; g.beginPath();
    for (let j = 0, b = y - r; b < y + r; j++, b += 8) for (let a = x - r + (j % 2 ? 4.5 : 0); a < x + r; a += 9) { const s = Math.max(0, (b - y + r * 0.4) / r) * 3.2; if (s > 0.4) { g.moveTo(a + s, b); g.arc(a, b, s, 0, TAU); } }
    g.fill(); g.restore();

    const now = performance.now(), kept = [];
    for (const p of this.pulses) {
      const l = this.links.find((q) => q.id === p.id), k = (now - p.at) / 850;
      if (!l) continue;
      const x0 = x + (l.x - x) * 0.45, y0 = y + (l.y - y) * 0.45, u = p.back ? 1 - Math.min(1, k) : Math.min(1, k), a = x0 + (l.x - x0) * u, b = y0 + (l.y - y0) * u;
      if (k >= 1) { this.word(a, b, p.back); continue; }
      kept.push(p); this.star(a, b, 17, 9, 8, 3); g.fillStyle = p.back ? '#5be37d' : '#fff'; g.fill(); g.strokeStyle = INK; g.lineWidth = 2.4; g.stroke();
    }
    this.pulses = kept;
  }

  /** A sound word where the message arrived. */
  word(x, y, back) {
    const box = this.canvas.parentElement; if (box.querySelectorAll('.boom').length > 2) return;
    const e = document.createElement('span'), list = back ? BACK : OUT; e.className = `boom ${back ? 'back' : ''}`; e.setAttribute('aria-hidden', 'true');
    e.append(Object.assign(document.createElement('b'), { textContent: list[this.words++ % 3] }));
    e.style.left = `${Math.max(60, Math.min(this.w - 60, x))}px`; e.style.top = `${Math.max(40, Math.min(this.h - 40, y))}px`;
    box.append(e); setTimeout(() => e.remove(), 1000);
  }
}
