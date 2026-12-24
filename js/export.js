// 書き込み入りPDFの作成。書き込みは画像ではなく線（ベクター）として埋め込む。
import * as L from '../vendor/pdf-lib.esm.min.js';
import { trace } from './ink.js';

const f = (v) => Math.round(v * 1000) / 1000;

function invert([a, b, c, d, e, g]) {
  const k = a * d - b * c;
  return [d / k, -b / k, -c / k, a / k, (c * g - d * e) / k, (b * e - a * g) / k];
}

function strokeOps(s, ops) {
  const n = parseInt(s.c.slice(1), 16);
  ops.push(L.setStrokingRgbColor(f((n >> 16) / 255), f(((n >> 8) & 255) / 255), f((n & 255) / 255)));
  let px = 0, py = 0;
  trace(s.p, {
    begin(w, x, y) { ops.push(L.setLineWidth(w), L.moveTo(f(x), f(y))); px = x; py = y; },
    line(x, y) { ops.push(L.lineTo(f(x), f(y))); px = x; py = y; },
    quad(cx, cy, x, y) {
      ops.push(L.appendBezierCurve(
        f(px + (cx - px) * 2 / 3), f(py + (cy - py) * 2 / 3),
        f(x + (cx - x) * 2 / 3), f(y + (cy - y) * 2 / 3), f(x), f(y)));
      px = x; py = y;
    },
    end() { ops.push(L.stroke()); },
  });
}

/** transform は「PDF座標 → ページ座標」の行列。回転やトリミングのあるページもこれで合う。 */
function drawInk(out, page, strokes, transform) {
  const ops = [L.pushGraphicsState(), L.concatTransformationMatrix(...invert(transform)),
    L.setLineCap(L.LineCapStyle.Round), L.setLineJoin(L.LineJoinStyle.Round)];
  const hl = strokes.filter((s) => s.t === 'hl');
  if (hl.length) {
    const gs = page.node.newExtGState('InkHL', out.context.obj({ Type: 'ExtGState', BM: 'Multiply' }));
    ops.push(L.pushGraphicsState(), L.setGraphicsState(gs));
    for (const s of hl) strokeOps(s, ops);
    ops.push(L.popGraphicsState());
  }
  for (const s of strokes) if (s.t !== 'hl') strokeOps(s, ops);
  ops.push(L.popGraphicsState());
  page.pushOperators(...ops);
}

/**
 * @returns {{ bytes: Uint8Array, flattened: boolean }}
 *   flattened: 元PDFを直接編集できず（暗号化など）、ページを画像にして作り直した場合 true
 */
export async function buildPdf(data, pdf, ink, onProgress = () => {}) {
  let out;
  try {
    out = await L.PDFDocument.load(data, { updateMetadata: false });
    if (out.getPageCount() !== pdf.numPages) out = null;
  } catch {
    out = null;
  }
  if (out) {
    for (const [i, strokes] of ink) {
      if (!strokes.length) continue;
      const vp = (await pdf.getPage(i + 1)).getViewport({ scale: 1 });
      drawInk(out, out.getPage(i), strokes, vp.transform);
    }
    return { bytes: await out.save(), flattened: false };
  }

  out = await L.PDFDocument.create();
  for (let i = 0; i < pdf.numPages; i++) {
    onProgress(i + 1, pdf.numPages);
    const src = await pdf.getPage(i + 1);
    const { width, height } = src.getViewport({ scale: 1 });
    const scale = Math.min(2.5, Math.sqrt(8e6 / (width * height)));
    const vp = src.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    await src.render({ canvas, viewport: vp }).promise;
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
    canvas.width = canvas.height = 0;
    const img = await out.embedJpg(await blob.arrayBuffer());
    const page = out.addPage([width, height]);
    page.drawImage(img, { x: 0, y: 0, width, height });
    const strokes = ink.get(i);
    if (strokes?.length) drawInk(out, page, strokes, [1, 0, 0, -1, 0, height]);
  }
  return { bytes: await out.save(), flattened: true };
}
