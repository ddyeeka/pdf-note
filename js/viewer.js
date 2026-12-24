// PDFの表示と、ペン・指の操作。
// ペン（とマウス）は書く、指1本はスクロール、指2本は拡大縮小。
import { bbox, drawStroke, drawTail, erase, round } from './ink.js';

const GAP = 14;
const MAX_PIXELS = 10e6;   // 1枚のcanvasの上限（iPadのメモリ制限対策）
const MAX_ZOOM = 8;
const PALM_MS = 400;       // ペンを離した直後の手のひらを無視する時間

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export class Viewer {
  /** on: { change(page, strokes), history(), page(i), zoom(z) } */
  constructor(scroller, on) {
    this.el = scroller;
    this.wasFit = true;
    this.on = on;
    this.content = scroller.querySelector('.pages');
    this.cursor = scroller.querySelector('.eraser-cursor');
    this.tool = { type: 'pen', color: '#000000', size: 2 };
    this.fingerDraw = false;
    this.touches = new Map();
    this.views = new Map();
    this.#bind();
    this.#reset();
  }

  #reset() {
    this.pdf = null;
    this.sizes = [];
    this.tops = [];
    this.ink = new Map();
    this.undoStack = [];
    this.redoStack = [];
    this.z = 1;
    this.page = -1;
    this.stroke = null;
    this.gesture = null;
    this.touches.clear();
  }

  async open(pdf, ink, view) {
    this.close();
    const sizes = await Promise.all(Array.from({ length: pdf.numPages }, async (_, i) => {
      const { width, height } = (await pdf.getPage(i + 1)).getViewport({ scale: 1 });
      return { w: width, h: height };
    }));
    this.pdf = pdf;
    this.sizes = sizes;
    this.maxW = Math.max(...sizes.map((s) => s.w));
    this.ink = ink;
    this.z = view?.fit === false ? clamp(view.z, 0.1, MAX_ZOOM) : this.fitZoom();
    this.#layout();
    if (view) this.#scrollTo({ i: clamp(view.page, 0, sizes.length - 1), x: view.x, y: view.y }, 0, 0);
    else { this.el.scrollTop = 0; this.el.scrollLeft = (this.contentW - this.viewW) / 2; }
    this.wasFit = this.isFit();
    this.update();
    this.on.history();
    this.on.zoom(this.z);
  }

  close() {
    this.#stopFling();
    for (const v of this.views.values()) this.#unmount(v);
    this.views.clear();
    this.#reset();
  }

  /** 次に開いたとき同じ場所に戻るための情報 */
  viewState() {
    const a = this.#anchor(0, 0);
    return { page: a.i, x: a.x, y: a.y, z: this.z, fit: this.isFit() };
  }

  // ---- 配置 ----

  get viewW() { return this.el.clientWidth; }
  get viewH() { return this.el.clientHeight; }
  fitZoom() { return clamp((Math.min(this.viewW, 1400) - GAP * 2) / this.maxW, 0.1, MAX_ZOOM); }
  isFit() { return Math.abs(this.z - this.fitZoom()) < 0.005; }

  #layout() {
    let y = GAP;
    this.tops = this.sizes.map(({ h }) => { const t = y; y += h * this.z + GAP; return t; });
    this.contentW = Math.max(this.viewW, this.maxW * this.z + GAP * 2);
    this.content.style.width = `${this.contentW}px`;
    this.content.style.height = `${y}px`;
    for (const v of this.views.values()) this.#place(v);
  }

  #left(i) { return (this.contentW - this.sizes[i].w * this.z) / 2; }

  #place(v) {
    const { w, h } = this.sizes[v.i];
    const s = v.el.style;
    s.left = `${this.#left(v.i)}px`;
    s.top = `${this.tops[v.i]}px`;
    s.width = `${w * this.z}px`;
    s.height = `${h * this.z}px`;
  }

  #pageAtY(y) {
    let lo = 0, hi = this.tops.length - 1;
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1;
      if (this.tops[m] <= y) lo = m; else hi = m - 1;
    }
    return lo;
  }

  /** 画面上の点 → ページ座標（ページの外でもよい） */
  #anchor(sx, sy) {
    const x = this.el.scrollLeft + sx, y = this.el.scrollTop + sy;
    const i = this.#pageAtY(y);
    return { i, x: (x - this.#left(i)) / this.z, y: (y - this.tops[i]) / this.z };
  }

  #scrollTo(a, sx, sy) {
    this.el.scrollLeft = this.#left(a.i) + a.x * this.z - sx;
    this.el.scrollTop = this.tops[a.i] + a.y * this.z - sy;
  }

  setZoom(z, sx = this.viewW / 2, sy = this.viewH / 2, anchor = this.#anchor(sx, sy)) {
    this.z = clamp(z, Math.min(this.fitZoom() * 0.4, 1), MAX_ZOOM);
    this.#layout();
    this.#scrollTo(anchor, sx, sy);
    this.wasFit = this.isFit();
    this.update();
    this.on.zoom(this.z);
  }

  goTo(i) {
    if (!this.pdf) return;
    this.#stopFling();
    this.el.scrollTop = this.tops[clamp(i, 0, this.sizes.length - 1)] - GAP;
    this.update();
  }

  resized() {
    if (!this.pdf || !this.viewW) return;
    const fit = this.wasFit;
    const a = this.lastAnchor ?? this.#anchor(0, 0);
    if (fit) this.z = this.fitZoom();
    this.#layout();
    this.#scrollTo(a, 0, 0);
    this.update();
    this.on.zoom(this.z);
  }

  // ---- 見えているページだけを保持する ----

  update() {
    if (!this.pdf) return;
    const top = this.el.scrollTop, m = this.viewH * 0.6;
    const first = this.#pageAtY(top - m), last = this.#pageAtY(top + this.viewH + m);
    for (const [i, v] of this.views) {
      if (i < first || i > last) { this.#unmount(v); this.views.delete(i); }
    }
    for (let i = first; i <= last; i++) if (!this.views.has(i)) this.#mount(i);
    const page = this.#pageAtY(top + this.viewH * 0.4);
    if (page !== this.page) { this.page = page; this.on.page(page); }
    this.lastAnchor = this.#anchor(0, 0);
    this.#schedule();
  }

  #mount(i) {
    const el = document.createElement('div');
    el.className = 'page';
    const v = { i, el, pdf: null, base: null, pen: null, hl: null, inkRect: null, inkScale: 0 };
    this.views.set(i, v);
    this.#place(v);
    this.content.append(el);
  }

  #unmount(v) {
    v.dead = true;
    v.task?.cancel();
    // Safari は参照が消えただけではcanvasのメモリをすぐ返さないので、大きさを0にする
    for (const c of v.el.querySelectorAll('canvas')) c.width = c.height = 0;
    v.el.remove();
  }

  // ---- 描画（PDFは非同期、書き込みは同期）----

  #schedule() {
    this.timer ??= setTimeout(() => { this.timer = undefined; this.#refresh(); }, 50);
  }

  #refresh() {
    if (!this.pdf || this.gesture?.pinch || this.stroke) return;
    for (const v of this.views.values()) this.#ensureInk(v);
    this.#pump();
  }

  /** このページをどの範囲・どの解像度で描くべきか。画面に入っていなければ part は null */
  #want(v) {
    const { w, h } = this.sizes[v.i];
    const scale = this.z * Math.min(window.devicePixelRatio || 1, 3);
    if (w * h * scale * scale <= MAX_PIXELS) return { rect: [0, 0, w, h], scale, full: true };
    const l = (this.el.scrollLeft - this.#left(v.i)) / this.z;
    const t = (this.el.scrollTop - this.tops[v.i]) / this.z;
    const vw = this.viewW / this.z, vh = this.viewH / this.z;
    const see = [clamp(l, 0, w), clamp(t, 0, h), clamp(l + vw, 0, w), clamp(t + vh, 0, h)];
    if (see[2] <= see[0] || see[3] <= see[1]) return { rect: null, scale, full: false };
    const rect = [clamp(l - vw * 0.15, 0, w), clamp(t - vh * 0.15, 0, h),
      clamp(l + vw * 1.15, 0, w), clamp(t + vh * 1.15, 0, h)];
    const px = (rect[2] - rect[0]) * (rect[3] - rect[1]) * scale * scale;
    return { rect, see, scale: scale * Math.min(1, Math.sqrt(MAX_PIXELS / px)), full: false };
  }

  static #covers(rect, scale, want) {
    if (!rect) return false;
    const r = want.see ?? want.rect;
    return scale > want.scale * 0.9 && scale < want.scale * 1.12 &&
      rect[0] <= r[0] + 0.01 && rect[1] <= r[1] + 0.01 && rect[2] >= r[2] - 0.01 && rect[3] >= r[3] - 0.01;
  }

  #canvas(v, cls, rect, scale) {
    const { w, h } = this.sizes[v.i];
    const c = document.createElement('canvas');
    c.className = cls;
    this.#fitCanvas(c, rect, scale, w, h);
    return c;
  }

  #fitCanvas(c, rect, scale, w, h) {
    c.width = Math.max(1, Math.round((rect[2] - rect[0]) * scale));
    c.height = Math.max(1, Math.round((rect[3] - rect[1]) * scale));
    // ページに対する割合で置くので、拡大中も描き直さずに追従する
    c.style.left = `${rect[0] / w * 100}%`;
    c.style.top = `${rect[1] / h * 100}%`;
    c.style.width = `${(rect[2] - rect[0]) / w * 100}%`;
    c.style.height = `${(rect[3] - rect[1]) / h * 100}%`;
  }

  #ensureInk(v) {
    const want = this.#want(v);
    if (!want.rect || Viewer.#covers(v.inkRect, v.inkScale, want)) return;
    v.inkRect = want.rect;
    v.inkScale = want.scale;
    const { w, h } = this.sizes[v.i];
    for (const k of ['pen', 'hl']) if (v[k]) this.#fitCanvas(v[k], want.rect, want.scale, w, h);
    this.#drawInk(v);
  }

  #ctx(v, k) {
    if (!v[k]) {
      v[k] = this.#canvas(v, k, v.inkRect, v.inkScale);
      v.el.append(v[k]);
    }
    const ctx = v[k].getContext('2d');
    ctx.setTransform(v.inkScale, 0, 0, v.inkScale, -v.inkRect[0] * v.inkScale, -v.inkRect[1] * v.inkScale);
    return ctx;
  }

  #drawInk(v, strokes = this.ink.get(v.i) ?? []) {
    const r = v.inkRect;
    if (!r) return;
    for (const k of ['pen', 'hl']) {
      if (v[k]) {
        const c = v[k].getContext('2d');
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.clearRect(0, 0, v[k].width, v[k].height);
      }
      const list = strokes.filter((s) => (s.t === 'hl' ? 'hl' : 'pen') === k);
      if (!list.length) continue;
      const ctx = this.#ctx(v, k);
      for (const s of list) {
        const b = bbox(s);
        if (b[2] >= r[0] && b[0] <= r[2] && b[3] >= r[1] && b[1] <= r[3]) drawStroke(ctx, s);
      }
    }
  }

  async #pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (let job; (job = this.#nextJob());) await this.#renderPdf(job);
    } finally {
      this.pumping = false;
    }
  }

  #nextJob() {
    if (!this.pdf || this.gesture?.pinch || this.stroke) return null;
    const near = [...this.views.values()].filter((v) => !v.failed)
      .sort((a, b) => Math.abs(a.i - this.page) - Math.abs(b.i - this.page));
    for (const v of near) {
      const want = this.#want(v);
      // 高倍率では見えている部分だけ精細に描き、その下に粗い全体像を敷いておく
      if (!want.full && !v.base) {
        const p = v.pdf;
        if (p?.full) { v.base = p; v.pdf = null; }
        else {
          const { w, h } = this.sizes[v.i];
          return { v, slot: 'base', rect: [0, 0, w, h], scale: Math.sqrt(1.5e6 / (w * h)), full: true };
        }
      }
      if (want.rect && !Viewer.#covers(v.pdf?.rect, v.pdf?.scale, want)) return { v, slot: 'pdf', ...want };
    }
    return null;
  }

  async #renderPdf({ v, slot, rect, scale, full }) {
    const pdf = this.pdf;
    const canvas = this.#canvas(v, slot, rect, scale);
    try {
      const page = await pdf.getPage(v.i + 1);
      if (v.dead) return;
      const task = page.render({
        canvas,
        viewport: page.getViewport({ scale }),
        transform: [1, 0, 0, 1, -rect[0] * scale, -rect[1] * scale],
      });
      v.task = task;
      // 書いている間はPDFの描画を止め、線の追従を優先する
      task.onContinue = (go) => { if (this.stroke) this.held = go; else go(); };
      await task.promise;
      if (v.dead) { canvas.width = canvas.height = 0; return; }
      const old = [v[slot]];
      v[slot] = { canvas, rect, scale, full };
      if (slot === 'pdf' && full) { old.push(v.base); v.base = null; }
      if (slot === 'base') v.el.prepend(canvas);
      else if (v.base) v.base.canvas.after(canvas);
      else v.el.prepend(canvas);
      for (const o of old) if (o) { o.canvas.remove(); o.canvas.width = o.canvas.height = 0; }
    } catch (e) {
      canvas.width = canvas.height = 0;
      if (e?.name !== 'RenderingCancelledException' && !v.dead) {
        console.error(`${v.i + 1}ページ目を描画できません`, e);
        v.failed = true;
        v.el.classList.add('failed');
      }
    } finally {
      v.task = null;
    }
  }

  // ---- 履歴 ----

  #commit(page, before, after) {
    this.ink.set(page, after);
    this.undoStack.push({ page, before, after });
    if (this.undoStack.length > 300) this.undoStack.shift();
    this.redoStack = [];
    this.on.change(page, after);
    this.on.history();
  }

  undo() { this.#step(this.undoStack, this.redoStack, 'before'); }
  redo() { this.#step(this.redoStack, this.undoStack, 'after'); }

  #step(from, to, key) {
    if (this.stroke) return;
    const h = from.pop();
    if (!h) return;
    to.push(h);
    this.ink.set(h.page, h[key]);
    const v = this.views.get(h.page);
    if (v) this.#drawInk(v);
    const top = this.tops[h.page], bottom = top + this.sizes[h.page].h * this.z;
    if (bottom < this.el.scrollTop || top > this.el.scrollTop + this.viewH) this.goTo(h.page);
    this.on.change(h.page, h[key]);
    this.on.history();
  }

  // ---- 書く・消す ----

  #beginStroke(e, forceErase) {
    this.#stopFling();
    const box = this.el.getBoundingClientRect();
    const a = this.#anchor(e.clientX - box.left, e.clientY - box.top);
    const { w, h } = this.sizes[a.i];
    const v = this.views.get(a.i);
    if (!v || a.x < 0 || a.y < 0 || a.x > w || a.y > h) return false;
    this.#ensureInk(v);
    const t = this.tool;
    const st = {
      id: e.pointerId, touch: e.pointerType === 'touch', pen: e.pointerType === 'pen', v,
      ox: e.clientX - a.x * this.z, oy: e.clientY - a.y * this.z, box,
      before: this.ink.get(a.i) ?? [],
    };
    this.stroke = st;
    if (forceErase || t.type === 'eraser') {
      st.erase = true;
      st.now = st.before;
      // 消しゴムは画面上の大きさを一定に保つ（拡大すれば細かく消せる）
      st.r = (t.type === 'eraser' ? t.size : 20) / 2 / this.z;
      st.whole = t.type === 'eraser' ? t.whole : true;
      st.x = a.x; st.y = a.y;
      this.cursor.style.width = this.cursor.style.height = `${st.r * 2 * this.z}px`;
      this.cursor.hidden = false;
      this.#eraseTo(e);
    } else {
      st.s = { t: t.type === 'hl' ? 'hl' : 'pen', c: t.color, p: [] };
      st.ctx = this.#ctx(v, st.s.t);
      this.#addPoint(e, true);
    }
    return true;
  }

  #addPoint(e, force) {
    const st = this.stroke, p = st.s.p, n = p.length;
    const x = round((e.clientX - st.ox) / this.z), y = round((e.clientY - st.oy) / this.z);
    if (!force && Math.hypot(x - p[n - 3], y - p[n - 2]) * this.z < 0.8) return;
    let w = this.tool.size;
    if (st.s.t === 'pen' && st.pen) {
      const target = 0.35 + 1.3 * Math.min(1, e.pressure);
      st.f = st.f === undefined ? target : st.f + (target - st.f) * 0.35;
      w *= st.f;
    }
    p.push(x, y, Math.round(w * 20) / 20 || 0.05);
    drawTail(st.ctx, st.s);
  }

  #eraseTo(e) {
    const st = this.stroke;
    const x = (e.clientX - st.ox) / this.z, y = (e.clientY - st.oy) / this.z;
    const next = erase(st.now, st.x, st.y, x, y, st.r, st.whole);
    st.x = x; st.y = y;
    this.cursor.style.transform =
      `translate(${e.clientX - st.box.left + this.el.scrollLeft}px, ${e.clientY - st.box.top + this.el.scrollTop}px) translate(-50%, -50%)`;
    if (next === st.now) return;
    st.now = next;
    st.frame ??= requestAnimationFrame(() => { st.frame = undefined; this.#drawInk(st.v, st.now); });
  }

  #moveStroke(e) {
    if (this.stroke.erase) { this.#eraseTo(e); return; }
    const list = e.getCoalescedEvents?.() ?? [];
    for (const c of list.length ? list : [e]) this.#addPoint(c);
  }

  #endStroke(keep) {
    const st = this.stroke;
    if (!st) return;
    this.stroke = null;
    this.cursor.hidden = true;
    if (st.pen) this.lastPen = performance.now();
    if (st.frame) cancelAnimationFrame(st.frame);
    const after = st.erase ? st.now : [...st.before, st.s];
    if (keep && after !== st.before) {
      this.#commit(st.v.i, st.before, after);
      // 重なり順と線の継ぎ目を、保存した内容どおりに整える
      if (st.erase) this.#drawInk(st.v);
    } else {
      this.#drawInk(st.v);
    }
    const go = this.held;
    this.held = null;
    go?.();
    this.#schedule();
  }

  // ---- 指の操作 ----

  #startGesture() {
    const pts = [...this.touches.values()];
    const was = this.gesture?.pinch;
    if (!pts.length) {
      const g = this.gesture;
      this.gesture = null;
      if (was) this.#schedule();
      else if (g) this.#fling(g);
      return;
    }
    const box = this.el.getBoundingClientRect();
    if (pts.length === 1) {
      this.gesture = { x: pts[0].x, y: pts[0].y, sl: this.el.scrollLeft, st: this.el.scrollTop, log: [] };
      if (was) this.#schedule();
      return;
    }
    const [a, b] = pts;
    const mx = (a.x + b.x) / 2 - box.left, my = (a.y + b.y) / 2 - box.top;
    this.gesture = {
      pinch: true, box, z: this.z, d: Math.hypot(a.x - b.x, a.y - b.y) || 1, anchor: this.#anchor(mx, my),
    };
  }

  #moveGesture(time) {
    const g = this.gesture, pts = [...this.touches.values()];
    if (!g) return;
    if (g.pinch) {
      const [a, b] = pts;
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      this.setZoom(g.z * d / g.d, (a.x + b.x) / 2 - g.box.left, (a.y + b.y) / 2 - g.box.top, g.anchor);
      return;
    }
    const { x, y } = pts[0];
    this.el.scrollLeft = g.sl + g.x - x;
    this.el.scrollTop = g.st + g.y - y;
    g.log.push({ x, y, time });
    while (g.log.length > 2 && time - g.log[0].time > 90) g.log.shift();
  }

  #fling({ log }) {
    if (log.length < 2) return;
    const a = log[0], b = log.at(-1), dt = b.time - a.time;
    if (dt <= 0 || performance.now() - b.time > 80) return;
    let vx = (a.x - b.x) / dt, vy = (a.y - b.y) / dt;
    if (Math.hypot(vx, vy) < 0.15) return;
    let { scrollLeft: x, scrollTop: y } = this.el;
    let last = performance.now();
    const tick = (now) => {
      const d = Math.min(40, Math.max(0, now - last));
      last = now;
      x = clamp(x + vx * d, 0, this.el.scrollWidth - this.viewW);
      y = clamp(y + vy * d, 0, this.el.scrollHeight - this.viewH);
      this.el.scrollLeft = x;
      this.el.scrollTop = y;
      const k = Math.exp(-d / 325);
      vx *= k; vy *= k;
      this.flying = Math.hypot(vx, vy) > 0.02 ? requestAnimationFrame(tick) : undefined;
    };
    this.flying = requestAnimationFrame(tick);
  }

  #stopFling() {
    if (this.flying) cancelAnimationFrame(this.flying);
    this.flying = undefined;
  }

  // ---- 入力の振り分け ----

  #bind() {
    const el = this.el;
    // iPadのスクリブルや長押しメニューに線を横取りされないようにする
    for (const t of ['touchstart', 'touchmove']) {
      el.addEventListener(t, (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
    }
    for (const t of ['contextmenu', 'selectstart', 'dragstart']) el.addEventListener(t, (e) => e.preventDefault());

    el.addEventListener('scroll', () => this.update(), { passive: true });
    el.addEventListener('wheel', (e) => {
      this.#stopFling();
      if (!this.pdf || !e.ctrlKey) return;
      e.preventDefault();
      const b = el.getBoundingClientRect();
      this.setZoom(this.z * Math.exp(-clamp(e.deltaY, -60, 60) / 150), e.clientX - b.left, e.clientY - b.top);
    }, { passive: false });
    new ResizeObserver(() => this.resized()).observe(el);

    el.addEventListener('pointerdown', (e) => this.#down(e));
    el.addEventListener('pointermove', (e) => {
      if (e.pointerId === this.stroke?.id) this.#moveStroke(e);
      else if (this.touches.has(e.pointerId)) {
        this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
        this.#moveGesture(performance.now());
      }
    });
    const up = (e) => {
      if (e.pointerId === this.stroke?.id) this.#endStroke(true);
      else if (this.touches.delete(e.pointerId)) this.#startGesture();
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }

  #down(e) {
    if (!this.pdf) return;
    // スクロールバーのドラッグは邪魔しない
    if (e.pointerType === 'mouse') {
      const b = this.el.getBoundingClientRect();
      if (e.button !== 0 || e.clientX - b.left > this.viewW || e.clientY - b.top > this.viewH) return;
    }
    if (e.pointerType !== 'touch') {
      if (this.stroke) {
        if (!this.stroke.touch) return;
        this.#endStroke(false);
      }
      // ペンが来たら、先に触れていた手のひらの操作は取り消す
      this.touches.clear();
      this.gesture = null;
      if (this.#beginStroke(e, e.button === 5)) this.el.setPointerCapture(e.pointerId);
      return;
    }
    if (this.stroke && !this.stroke.touch) return;
    if (performance.now() - (this.lastPen ?? -Infinity) < PALM_MS) return;
    this.#stopFling();
    if (this.stroke) {
      // 指で書いている途中に2本目が触れたら、書くのをやめて拡大縮小に切り替える
      const { id, x, y } = { id: this.stroke.id, x: this.fingerStart.x, y: this.fingerStart.y };
      this.#endStroke(false);
      this.touches.set(id, { x, y });
    } else if (this.fingerDraw && !this.touches.size && this.#beginStroke(e)) {
      this.fingerStart = { x: e.clientX, y: e.clientY };
      this.el.setPointerCapture(e.pointerId);
      return;
    }
    if (this.touches.size >= 2) return;
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.el.setPointerCapture(e.pointerId);
    this.#startGesture();
  }
}
