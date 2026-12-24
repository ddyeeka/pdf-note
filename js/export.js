// 書き込み入りPDFの作成。書き込みは画像ではなく線（ベクター）として埋め込む。
import * as L from '../vendor/pdf-lib.esm.min.js';
import { trace } from './ink.js';
import { A4, LINE_COLOR, LINE_WIDTH, paperLines } from './paper.js';

const f = (v) => Math.round(v * 1000) / 1000;

function setColor(hex) {
  const n = parseInt(hex.slice(1), 16);
  return L.setStrokingRgbColor(f((n >> 16) / 255), f(((n >> 8) & 255) / 255), f((n & 255) / 255));
}

function invert([a, b, c, d, e, g]) {
  const k = a * d - b * c;
  return [d / k, -b / k, -c / k, a / k, (c * g - d * e) / k, (b * e - a * g) / k];
}

function strokeOps(s, ops) {
  ops.push(setColor(s.c));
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

function drawPaper(page, { paper, w, h }) {
  const lines = paperLines(paper, w, h);
  if (!lines.length) return;
  const ops = [L.pushGraphicsState(), setColor(LINE_COLOR), L.setLineWidth(LINE_WIDTH)];
  for (const [x0, y0, x1, y1] of lines) ops.push(L.moveTo(f(x0), f(h - y0)), L.lineTo(f(x1), f(h - y1)));
  page.pushOperators(...ops, L.stroke(), L.popGraphicsState());
}

/** 新しいノートの土台にする、白紙1ページのPDF */
export async function blankPdf() {
  const d = await L.PDFDocument.create();
  d.addPage([A4.w, A4.h]);
  return (await d.save()).buffer;
}

/** 元PDFをそのまま編集できるなら読み込む。できない（暗号化など）なら null */
async function loadOriginal(data, pdf) {
  try {
    const d = await L.PDFDocument.load(data, { updateMetadata: false });
    return d.getPageCount() === pdf.numPages ? d : null;
  } catch {
    return null;
  }
}

async function addAsImage(out, src, { w, h }) {
  const vp = src.getViewport({ scale: Math.min(2.5, Math.sqrt(8e6 / (w * h))) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  await src.render({ canvas, viewport: vp }).promise;
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
  canvas.width = canvas.height = 0;
  const page = out.addPage([w, h]);
  page.drawImage(await out.embedJpg(await blob.arrayBuffer()), { x: 0, y: 0, width: w, height: h });
}

/**
 * pages は表示中の並び（paper.js）。元PDFのページは順番どおり全部含まれるか、1つも含まれない（ノート）。
 * @returns {{ bytes: Uint8Array, flattened: boolean }}
 *   flattened: 元PDFを直接編集できず（暗号化など）、ページを画像にして作り直した場合 true
 */
export async function buildPdf(data, pdf, pages, ink, onProgress = () => {}) {
  const hasSource = pages.some((p) => !p.paper);
  const original = hasSource ? await loadOriginal(data, pdf) : null;
  const out = original ?? await L.PDFDocument.create();
  const flattened = hasSource && !original;
  for (const [i, p] of pages.entries()) {
    let transform = [1, 0, 0, -1, 0, p.h];
    if (p.paper) drawPaper(out.insertPage(i, [p.w, p.h]), p);
    else {
      const src = await pdf.getPage(p.src + 1);
      if (original) transform = src.getViewport({ scale: 1 }).transform;
      else {
        onProgress(i + 1, pages.length);
        await addAsImage(out, src, p);
      }
    }
    const strokes = ink.get(p.key);
    if (strokes?.length) drawInk(out, out.getPage(i), strokes, transform);
  }
  return { bytes: await out.save(), flattened };
}
