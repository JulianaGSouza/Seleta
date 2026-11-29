// Zoom por pinça, roda do mouse, duplo toque e arrastar — sincronizado entre várias imagens.
export class SyncZoom {
  constructor(panes, { onZoom, onTap } = {}) {
    this.panes = panes; // elementos .zoom-pane com um <img> dentro
    this.s = 1; this.x = 0; this.y = 0;
    this.onZoom = onZoom; this.onTap = onTap;
    this.pointers = new Map();
    this.lastTap = 0;
    this._h = [];
    for (const pane of panes) this.bind(pane);
  }
  on(el, ev, fn, opt) { el.addEventListener(ev, fn, opt); this._h.push(() => el.removeEventListener(ev, fn, opt)); }
  destroy() { this._h.forEach((f) => f()); }

  apply(animate = false) {
    for (const pane of this.panes) {
      const img = pane.querySelector('img');
      if (!img) continue;
      img.style.transition = animate ? 'transform .2s ease' : 'none';
      img.style.transform = `translate(${this.x}px, ${this.y}px) scale(${this.s})`;
    }
    this.panes.forEach((p) => p.classList.toggle('zoomed', this.s > 1.01));
    this.onZoom?.(this.s);
  }
  clamp() {
    this.s = Math.min(8, Math.max(1, this.s));
    const r = this.panes[0].getBoundingClientRect();
    const mx = (r.width * (this.s - 1)) / 2, my = (r.height * (this.s - 1)) / 2;
    this.x = Math.min(mx, Math.max(-mx, this.x));
    this.y = Math.min(my, Math.max(-my, this.y));
    if (this.s === 1) { this.x = 0; this.y = 0; }
  }
  // zoom mantendo o ponto (cx, cy) — coordenadas relativas ao centro do painel — no lugar
  zoomAt(cx, cy, ns) {
    const k = ns / this.s;
    this.x = cx - (cx - this.x) * k;
    this.y = cy - (cy - this.y) * k;
    this.s = ns;
    this.clamp();
  }
  reset(animate = true) { this.s = 1; this.x = 0; this.y = 0; this.apply(animate); }
  rel(pane, e) { const r = pane.getBoundingClientRect(); return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2]; }

  bind(pane) {
    pane.style.touchAction = 'none';
    this.on(pane, 'wheel', (e) => {
      e.preventDefault();
      const [cx, cy] = this.rel(pane, e);
      this.zoomAt(cx, cy, this.s * Math.exp(-e.deltaY * 0.0025));
      this.apply();
    }, { passive: false });
    this.on(pane, 'pointerdown', (e) => {
      pane.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, pane, sx: e.clientX, sy: e.clientY, t: Date.now() });
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), s: this.s };
      }
    });
    this.on(pane, 'pointermove', (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      if (this.pointers.size === 2 && this.pinch) {
        const [a, b] = [...this.pointers.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const r = pane.getBoundingClientRect();
        const cx = (a.x + b.x) / 2 - r.left - r.width / 2, cy = (a.y + b.y) / 2 - r.top - r.height / 2;
        this.zoomAt(cx, cy, this.pinch.s * (d / this.pinch.d));
        this.apply();
      } else if (this.pointers.size === 1 && this.s > 1) {
        this.x += dx; this.y += dy; this.clamp(); this.apply();
      }
    });
    const end = (e) => {
      const p = this.pointers.get(e.pointerId);
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      if (!p || e.type === 'pointercancel') return;
      const moved = Math.hypot(e.clientX - p.sx, e.clientY - p.sy);
      if (moved < 8 && Date.now() - p.t < 350 && this.pointers.size === 0) {
        const now = Date.now();
        if (now - this.lastTap < 320) {
          this.lastTap = 0;
          clearTimeout(this.tapTimer);
          const [cx, cy] = this.rel(pane, e);
          if (this.s > 1.05) this.reset(); else { this.zoomAt(cx, cy, 2.5); this.apply(true); }
        } else {
          this.lastTap = now;
          clearTimeout(this.tapTimer);
          this.tapTimer = setTimeout(() => this.onTap?.(pane), 330);
        }
      }
    };
    this.on(pane, 'pointerup', end);
    this.on(pane, 'pointercancel', end);
  }
}
