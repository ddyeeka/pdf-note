// ページの並び。元のPDFは書き換えず、「PDFの何ページ目か」と「追加した用紙」を並べて持つ。
//   表示用: { key, w, h, src } または { key, w, h, paper }
//   保存用: 数字（PDFのページ番号、0始まり）または { k: key, b: 用紙, w, h }
// key は書き込みの保存先。PDFのページは番号そのもの、追加したページは FIRST_KEY 以降を使う。

const FIRST_KEY = 100000;

export const PAPERS = { plain: '白紙', grid: '方眼', ruled: '罫線' };
export const A4 = { w: 595.28, h: 841.89 };
export const LINE_COLOR = '#b9c6d6';
export const LINE_WIDTH = 0.6;

/** 用紙の線 [x0, y0, x1, y1]（ページ左上が原点） */
export function paperLines(paper, w, h) {
  const lines = [];
  if (paper === 'ruled') {
    const gap = 24; // 約8.5mm
    for (let y = gap * 3; y <= h - gap; y += gap) lines.push([24, y, w - 24, y]);
  } else if (paper === 'grid') {
    const gap = 72 / 25.4 * 5; // 5mm
    const x0 = (w % gap) / 2, y0 = (h % gap) / 2; // 余りを両端に分ける
    for (let x = x0; x <= w; x += gap) lines.push([x, 0, x, h]);
    for (let y = y0; y <= h; y += gap) lines.push([0, y, w, y]);
  }
  return lines;
}

/** ctx はページ座標に合わせてあること */
export function drawPaper(ctx, { paper, w, h }) {
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = LINE_COLOR;
  ctx.lineWidth = LINE_WIDTH;
  ctx.beginPath();
  for (const [x0, y0, x1, y1] of paperLines(paper, w, h)) { ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); }
  ctx.stroke();
}

const isPaper = (e) => Object.hasOwn(PAPERS, e?.b) && Number.isInteger(e.k) && e.k >= FIRST_KEY &&
  e.w > 0 && e.w < 20000 && e.h > 0 && e.h < 20000;

export const isLayout = (layout) => Array.isArray(layout) && layout.length > 0 &&
  layout.every((e) => (Number.isInteger(e) && e >= 0) || isPaper(e));

export async function readLayout(layout, pdf) {
  const list = layout ?? Array.from({ length: pdf.numPages }, (_, i) => i);
  return Promise.all(list.map(async (e) => {
    if (typeof e !== 'number') return { key: e.k, w: e.w, h: e.h, paper: e.b };
    const { width, height } = (await pdf.getPage(e + 1)).getViewport({ scale: 1 });
    return { key: e, w: width, h: height, src: e };
  }));
}

export const writeLayout = (pages) =>
  pages.map((p) => (p.paper ? { k: p.key, b: p.paper, w: p.w, h: p.h } : p.src));

/** 追加するページ。削除を取り消したときのため、使ったことのある key は使わない */
export function newPage(paper, { w, h }, usedKeys = []) {
  const key = Math.max(FIRST_KEY - 1, ...usedKeys) + 1;
  return { key, w, h, paper };
}
