// 手書きストロークの形状と描画。
// ストローク: { t: 'pen' | 'hl', c: '#rrggbb', p: [x, y, 太さ, x, y, 太さ, ...] }
// 座標はページ左上を原点とする等倍（1 = 1pt）のページ座標。一度作ったストロークは書き換えない。

/** 中点を結ぶ2次曲線としてストロークをなぞり、sink に渡す（canvas と PDF で共用）。 */
export function trace(p, sink) {
  const n = p.length / 3;
  if (n === 0) return;
  sink.begin(p[2], p[0], p[1]);
  if (n === 1) {
    sink.line(p[0] + 0.01, p[1]);
    sink.end();
    return;
  }
  let w = p[2];
  let x = (p[0] + p[3]) / 2;
  let y = (p[1] + p[4]) / 2;
  sink.line(x, y);
  for (let i = 1; i < n - 1; i++) {
    const k = i * 3;
    if (p[k + 2] !== w) {
      sink.end();
      w = p[k + 2];
      sink.begin(w, x, y);
    }
    x = (p[k] + p[k + 3]) / 2;
    y = (p[k + 1] + p[k + 4]) / 2;
    sink.quad(p[k], p[k + 1], x, y);
  }
  sink.line(p[(n - 1) * 3], p[(n - 1) * 3 + 1]);
  sink.end();
}

function canvasSink(ctx) {
  return {
    begin(w, x, y) { ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(x, y); },
    line(x, y) { ctx.lineTo(x, y); },
    quad(cx, cy, x, y) { ctx.quadraticCurveTo(cx, cy, x, y); },
    end() { ctx.stroke(); },
  };
}

function setStyle(ctx, s) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = s.c;
}

export function drawStroke(ctx, s) {
  setStyle(ctx, s);
  trace(s.p, canvasSink(ctx));
}

/** 書いている途中のストロークに、最後に足した1点ぶんだけ描き足す。 */
export function drawTail(ctx, s) {
  const p = s.p;
  const n = p.length / 3;
  setStyle(ctx, s);
  if (n <= 2) {
    trace(p, canvasSink(ctx));
    return;
  }
  const a = (n - 3) * 3, b = a + 3, c = b + 3;
  ctx.lineWidth = p[b + 2];
  ctx.beginPath();
  ctx.moveTo((p[a] + p[b]) / 2, (p[a + 1] + p[b + 1]) / 2);
  ctx.quadraticCurveTo(p[b], p[b + 1], (p[b] + p[c]) / 2, (p[b + 1] + p[c + 1]) / 2);
  ctx.lineTo(p[c], p[c + 1]);
  ctx.stroke();
}

const boxes = new WeakMap();
export function bbox(s) {
  let b = boxes.get(s);
  if (b) return b;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < s.p.length; i += 3) {
    const r = s.p[i + 2] / 2;
    x0 = Math.min(x0, s.p[i] - r); x1 = Math.max(x1, s.p[i] + r);
    y0 = Math.min(y0, s.p[i + 1] - r); y1 = Math.max(y1, s.p[i + 1] + r);
  }
  b = [x0, y0, x1, y1];
  boxes.set(s, b);
  return b;
}

function distToSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

function segDist(ax, ay, bx, by, cx, cy, dx, dy) {
  const side = (x0, y0, x1, y1, x, y) => (x1 - x0) * (y - y0) - (y1 - y0) * (x - x0);
  if (side(ax, ay, bx, by, cx, cy) * side(ax, ay, bx, by, dx, dy) < 0 &&
      side(cx, cy, dx, dy, ax, ay) * side(cx, cy, dx, dy, bx, by) < 0) return 0;
  return Math.min(
    distToSeg(ax, ay, cx, cy, dx, dy), distToSeg(bx, by, cx, cy, dx, dy),
    distToSeg(cx, cy, ax, ay, bx, by), distToSeg(dx, dy, ax, ay, bx, by));
}

/**
 * 消しゴムを (x0,y0)→(x1,y1) に動かした結果の新しい配列を返す。
 * 何も消えなければ、渡した配列をそのまま返す。
 */
export function erase(strokes, x0, y0, x1, y1, r, whole) {
  let changed = false;
  const out = [];
  const ex0 = Math.min(x0, x1) - r, ex1 = Math.max(x0, x1) + r;
  const ey0 = Math.min(y0, y1) - r, ey1 = Math.max(y0, y1) + r;
  for (const s of strokes) {
    const b = bbox(s);
    if (b[0] > ex1 || b[2] < ex0 || b[1] > ey1 || b[3] < ey0 || !touches(s.p, x0, y0, x1, y1, r)) {
      out.push(s);
      continue;
    }
    changed = true;
    if (!whole) out.push(...cut(s, x0, y0, x1, y1, r));
  }
  return changed ? out : strokes;
}

function touches(p, x0, y0, x1, y1, r) {
  if (p.length === 3) return distToSeg(p[0], p[1], x0, y0, x1, y1) <= r + p[2] / 2;
  for (let i = 0; i + 3 < p.length; i += 3) {
    if (segDist(p[i], p[i + 1], p[i + 3], p[i + 4], x0, y0, x1, y1) <= r + p[i + 2] / 2) return true;
  }
  return false;
}

function cut(s, x0, y0, x1, y1, r) {
  const p = s.p;
  const parts = [];
  let cur = [];
  const flush = () => {
    if (cur.length >= 6) parts.push({ t: s.t, c: s.c, p: cur });
    cur = [];
  };
  const add = (x, y, w) => {
    if (distToSeg(x, y, x0, y0, x1, y1) <= r + w / 2) flush();
    else cur.push(x, y, w);
  };
  for (let i = 0; i < p.length; i += 3) {
    add(p[i], p[i + 1], p[i + 2]);
    if (i + 3 >= p.length) break;
    // 消しゴムに近い区間だけ細かく分割し、点の間隔が広くても正しい位置で切る
    if (segDist(p[i], p[i + 1], p[i + 3], p[i + 4], x0, y0, x1, y1) <= r + p[i + 2]) {
      const n = Math.ceil(Math.hypot(p[i + 3] - p[i], p[i + 4] - p[i + 1]) / Math.max(0.5, r / 4));
      for (let k = 1; k < n; k++) {
        const t = k / n;
        add(round(p[i] + (p[i + 3] - p[i]) * t), round(p[i + 1] + (p[i + 4] - p[i + 1]) * t), p[i + 2]);
      }
    }
  }
  flush();
  return parts;
}

export const round = (v) => Math.round(v * 100) / 100;

// ---- 投げ縄選択 ----

function inside(poly, x, y) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, ay] = poly[i], [bx, by] = poly[j];
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) hit = !hit;
  }
  return hit;
}

/** 囲みの中に長さの半分以上が入っているストロークを返す。 */
export function pickInside(strokes, poly) {
  return strokes.filter(({ p }) => {
    let n = 0, hit = 0;
    const test = (x, y) => { n++; if (inside(poly, x, y)) hit++; };
    test(p[0], p[1]);
    for (let i = 0; i + 3 < p.length; i += 3) {
      const dx = p[i + 3] - p[i], dy = p[i + 4] - p[i + 1];
      const k = Math.ceil(Math.hypot(dx, dy) / 4) || 1;
      for (let j = 1; j <= k; j++) test(p[i] + dx * j / k, p[i + 1] + dy * j / k);
    }
    return hit * 2 >= n;
  });
}

/** その点にある、いちばん上のストローク */
export const pickAt = (strokes, x, y, r) => strokes.findLast((s) => touches(s.p, x, y, x, y, r));

/** (ox, oy) を中心に k 倍してから (dx, dy) 動かした新しいストローク */
export function transform(s, { k = 1, ox = 0, oy = 0, dx = 0, dy = 0 }) {
  const p = s.p.slice();
  for (let i = 0; i < p.length; i += 3) {
    p[i] = round(ox + (p[i] - ox) * k + dx);
    p[i + 1] = round(oy + (p[i + 1] - oy) * k + dy);
    p[i + 2] = Math.max(0.05, round(p[i + 2] * k));
  }
  return { ...s, p };
}

export function bounds(strokes) {
  return strokes.map(bbox).reduce((a, b) =>
    [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
}

// ---- 直線の補正 ----

/** ほぼまっすぐな線かどうか（文字を書いて止まっただけのときは補正しない） */
export function isStraight(p, minLength) {
  const e = p.length - 3;
  const len = Math.hypot(p[e] - p[0], p[e + 1] - p[1]);
  if (len < minLength) return false;
  let path = 0, off = 0;
  for (let i = 3; i <= e; i += 3) {
    path += Math.hypot(p[i] - p[i - 3], p[i + 1] - p[i - 2]);
    off = Math.max(off, distToSeg(p[i], p[i + 1], p[0], p[1], p[e], p[e + 1]));
  }
  return off <= len * 0.12 && path <= len * 1.3;
}

/** 始点から (x, y) への直線。水平・垂直に近ければぴったり合わせる */
export function straight(s, x, y, w) {
  const [x0, y0] = s.p;
  const dx = Math.abs(x - x0), dy = Math.abs(y - y0);
  if (dy < dx * 0.05) y = y0;
  else if (dx < dy * 0.05) x = x0;
  return { t: s.t, c: s.c, p: [x0, y0, w, round(x), round(y), w] };
}
