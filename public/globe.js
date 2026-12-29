// The globe in the middle, drawn on one canvas together with the lines to each chat.
// One bit per dot says land or sea. Made from Natural Earth's public domain map.
const MAP = 'AACEhJAUEHJABsLIkZl7ErOktby1lpbSduXtvL2Vtfv2Vv7OysiZOSkzZ+Tl3JyYnzNzc25Ozu25OT03p+fk3Jyek1Nzcm5Gzc2pGTU3p+ZkjIyekxMzKkZGzKgZOTEnJ+bUnJiY0RNyckZMzagJET0jpmTUhJia0VMyakpMyakpOTWlpuSUlJiSU1IySkpJySkpMRWlpOAUlJqKU1JgakpJASkpFSSlpMCUlJoCUlNgSEhJBSEpFASkpoAQlAoCQlNICEgJAaEoJASkgIAQlBICQlJICEgJAaGoJASEhIJQUBIKQkBRCCgJBQGgIBSUoIIAUJAKCkBBICoABQGgKBQVgKJAVAAKCkBBKCpABYWgABQUoYJCUACKikABISgABcWggBQUgAJiUEAKikABISgARQWggBQUgAJCUAAKikABISgABQWgKBQUgCJCUARq+99RKCgCRQSgKBQQgSICUASKiMBRCCoCRUSoCBQRgaIgVASKgEARKCICRUCoCBQBgSJgRASKgEARIAICRUCICBQBgQJABAQKgBARIAACBIAAABAAAQBAAAQIAAAAIBAAAIAAAAAAAQBAAAAAAIEAAAAAAIAAAAAAAgAAAAAAAAEAAAAAAIAAAAAAAgBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAQIkIKSGlp7T0lpbS83t+38/r+T0A';
const N = 4200, GOLDEN = Math.PI * (3 - Math.sqrt(5)), TAU = Math.PI * 2;
const bits = Uint8Array.from(atob(MAP), (c) => c.charCodeAt(0));
const dots = [];
for (let i = 0; i < N; i++) {
  const land = bits[i >> 3] & (1 << (i & 7));
  if (!land && i % 5) continue; // the sea is only hinted at
  const y = 1 - (2 * (i + 0.5)) / N;
  dots.push({ lat: Math.asin(y), lon: i * GOLDEN, land });
}
const TILT = 0.32;
const LOOK = { ready: ['#257de0', 1], working: ['#257de0', 1.6], needs: ['#d99a10', 1], thinking: ['#6a4ce2', 4], speaking: ['#257de0', 2] };

export class Globe {
  constructor(canvas) {
    Object.assign(this, { canvas, g: canvas.getContext('2d'), mode: 'ready', links: [], pulses: [], turn: -1.35, spin: 0, w: 0, h: 0, r: 0, last: 0 });
    this.still = matchMedia('(prefers-reduced-motion: reduce)');
    const loop = (t) => {
      requestAnimationFrame(loop);
      // About 30 pictures a second is smooth enough and easy on the PC. Nothing is drawn while hidden.
      if (!this.w || !canvas.offsetParent || t - this.last < 32) return;
      const dt = Math.min(0.1, (t - this.last) / 1000);
      this.last = t;
      if (!this.still.matches) { this.turn += dt * 0.09 * (this.mode === 'thinking' ? 3 : 1); this.spin += dt * 0.22 * LOOK[this.mode][1]; }
      this.draw(t);
    };
    requestAnimationFrame(loop);
  }

  size(w, h, r) {
    const k = Math.min(2, devicePixelRatio || 1);
    if (this.w !== w || this.h !== h || this.k !== k) { this.canvas.width = Math.round(w * k); this.canvas.height = Math.round(h * k); }
    Object.assign(this, { w, h, r, k, x: w / 2, y: h / 2 - 8 });
  }

  /** links: [{ id, x, y, state }], where x,y is the edge of that chat's box. */
  connect(links) { this.links = links; }

  /** A message on its way: out is you to Claude, back is Claude to you. */
  pulse(id, back) { if (!this.still.matches && this.pulses.length < 12) this.pulses.push({ id, back, at: performance.now() }); }

  curve(l) {
    const a = Math.atan2(l.y - this.y, l.x - this.x), R = this.r * 1.26;
    const x0 = this.x + Math.cos(a) * R, y0 = this.y + Math.sin(a) * R, m = (x0 + l.x) / 2;
    return [x0, y0, m, y0, m, l.y, l.x, l.y];
  }

  draw(t) {
    const { g, w, h, r, x, y } = this;
    const color = LOOK[this.mode][0];
    g.setTransform(this.k, 0, 0, this.k, 0, 0);
    g.clearRect(0, 0, w, h);
    const glow = g.createRadialGradient(x, y, r * 0.2, x, y, r * 1.7);
    glow.addColorStop(0, 'rgba(204,227,253,.75)'); glow.addColorStop(0.55, 'rgba(204,227,253,.35)'); glow.addColorStop(1, 'rgba(204,227,253,0)');
    g.fillStyle = glow; g.beginPath(); g.arc(x, y, r * 1.7, 0, TAU); g.fill();

    for (const l of this.links) {
      const c = this.curve(l), busy = l.state === 'working';
      g.beginPath(); g.moveTo(c[0], c[1]); g.bezierCurveTo(...c.slice(2));
      g.strokeStyle = busy ? l.color ?? '#257de0' : l.state === 'needs-you' || l.state === 'quiet' ? '#d99a10' : '#bfc6d0';
      g.lineWidth = 1.8; g.setLineDash(busy ? [3, 7] : []); g.lineCap = 'round'; g.lineDashOffset = this.still.matches ? 0 : -t / 55; g.stroke();
    }
    g.setLineDash([]);

    const ball = g.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r);
    ball.addColorStop(0, '#ffffff'); ball.addColorStop(1, '#dcebfc');
    g.fillStyle = ball; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
    const ct = Math.cos(TILT), st = Math.sin(TILT), size = Math.max(1.1, r / 105);
    for (const front of [false, true]) for (const d of dots) {
      const a = d.lon + this.turn, cl = Math.cos(d.lat);
      const px = cl * Math.sin(a), pz = cl * Math.cos(a), py = Math.sin(d.lat);
      const z = pz * ct + py * st;
      if (z > 0 !== front || (!front && !d.land)) continue;
      const yy = py * ct - pz * st;
      g.globalAlpha = front ? (d.land ? 0.35 + 0.65 * z : 0.3 * z + 0.08) : 0.07;
      g.fillStyle = d.land ? '#1f6fcb' : '#7fb2ee';
      const s = d.land ? size * (0.75 + 0.45 * Math.max(0, z)) : size * 0.6;
      g.fillRect(x + px * r - s, y - yy * r - s, s * 2, s * 2);
    }
    g.globalAlpha = 1;

    // Rings
    const ring = (k, width, from, len, c, alpha = 1) => { g.globalAlpha = alpha; g.strokeStyle = c; g.lineWidth = width; g.beginPath(); g.arc(x, y, r * k, from, from + len); g.stroke(); };
    g.lineCap = 'butt';
    ring(1.07, 1.2, 0, TAU, '#a9cdf6');
    // Ten coils with copper windings, like the reactor in Iron Man's chest
    for (let i = 0; i < 10; i++) {
      const a = this.spin * 0.5 + (i * TAU) / 10, lit = this.mode === 'ready' ? 1 : 0.6 + 0.4 * Math.sin(t / 260 + i * 1.257);
      ring(1.135, r * 0.095, a, 0.44, '#1a1c2c', 0.9); ring(1.135, r * 0.066, a + 0.02, 0.4, '#e4f6ff'); ring(1.135, r * 0.066, a + 0.02, 0.4, color, 0.35 + 0.5 * lit);
      for (const o of [0.1, 0.22, 0.34]) ring(1.135, r * 0.095, a + o - 0.014, 0.028, '#c98a4b');
    }
    for (let i = 0; i < 2; i++) ring(1.2, 1.8, -this.spin * 1.6 + i * Math.PI, 2.1, color, 0.45);
    g.globalAlpha = 0.5; g.lineWidth = 1; g.strokeStyle = '#7fb2ee'; g.beginPath();
    for (let i = 0; i < 72; i++) { const a = (i / 72) * TAU, o = i % 6 ? 1.245 : 1.27; g.moveTo(x + Math.cos(a) * r * 1.225, y + Math.sin(a) * r * 1.225); g.lineTo(x + Math.cos(a) * r * o, y + Math.sin(a) * r * o); }
    g.stroke();
    if (this.mode !== 'ready' && this.mode !== 'working' && !this.still.matches) {
      const n = this.mode === 'speaking' ? 3 : 1;
      for (let i = 0; i < n; i++) { const p = (t / 1800 + i / n) % 1; ring(1.2 + p * 0.38, 2, 0, TAU, color, 0.55 * (1 - p)); }
    }
    g.globalAlpha = 1;

    const now = performance.now();
    this.pulses = this.pulses.filter((p) => now - p.at < 1500);
    for (const p of this.pulses) {
      const l = this.links.find((q) => q.id === p.id);
      if (!l) continue;
      const c = this.curve(l), k = Math.max(0, (now - p.at) / 1500), e = k * k * (3 - 2 * k), u = p.back ? 1 - e : e, v = 1 - u;
      const at = (i) => v ** 3 * c[i] + 3 * v * v * u * c[i + 2] + 3 * v * u * u * c[i + 4] + u ** 3 * c[i + 6];
      g.beginPath(); g.arc(at(0), at(1), 6, 0, TAU); g.fillStyle = p.back ? '#008a17' : '#257de0'; g.fill(); g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke();
    }
  }
}
