// 全データのバックアップ。1つのファイルに、次の順で並べる。
//   'PDFNOTE1'（8バイト） | 目録の長さ（4バイト, LE） | 目録（JSON） | PDF本体を目録の順に連結
import { isLayout } from './paper.js';
import * as store from './store.js';

const MAGIC = 'PDFNOTE1';

export class BackupError extends Error {}

export async function makeBackup(onProgress = () => {}) {
  const docs = await store.listDocs();
  const list = [], bodies = [];
  for (const [i, doc] of docs.entries()) {
    onProgress(i + 1, docs.length);
    const data = await store.getFile(doc.id);
    if (!data) throw new Error(`PDFが見つかりません: ${doc.name}`);
    list.push({ doc, size: data.byteLength, ink: [...await store.getInk(doc.id)] });
    bodies.push(new Blob([data])); // Blobにして、全部を同時にメモリへ載せない
  }
  const head = new TextEncoder().encode(JSON.stringify({ created: Date.now(), list }));
  const len = new DataView(new ArrayBuffer(4));
  len.setUint32(0, head.length, true);
  return { parts: [MAGIC, len.buffer, head, ...bodies], count: docs.length };
}

const isNum = Number.isFinite;

function checkEntry({ doc, size, ink }) {
  const ok = typeof doc?.id === 'string' && typeof doc.name === 'string' && isNum(doc.updated) && isNum(doc.created) &&
    isNum(doc.pages) && (doc.layout === undefined || isLayout(doc.layout)) && String(doc.thumb).startsWith('data:image/') && Number.isInteger(size) && size > 0 &&
    ink.every(([page, strokes]) => Number.isInteger(page) && page >= 0 && strokes.every((s) =>
      /^#[0-9a-f]{6}$/i.test(s.c) && (s.t === 'pen' || s.t === 'hl') && s.p.length >= 3 && s.p.length % 3 === 0 && s.p.every(isNum)));
  if (!ok) throw new Error('目録の内容が正しくありません');
}

async function readList(file) {
  const start = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (new TextDecoder().decode(start.subarray(0, 8)) !== MAGIC) {
    throw new BackupError('このアプリのバックアップファイルではありません。');
  }
  try {
    const len = new DataView(start.buffer).getUint32(8, true);
    const { list } = JSON.parse(await file.slice(12, 12 + len).text());
    list.forEach(checkEntry);
    if (list.reduce((n, e) => n + e.size, 12 + len) !== file.size) throw new Error('大きさが合いません');
    return { list, at: 12 + len };
  } catch (e) {
    console.error(e);
    throw new BackupError('バックアップファイルが壊れているか、途中で切れています。何も変更していません。');
  }
}

/**
 * 今あるデータは上書きも削除もしない。
 * 同じPDFで書き込みの内容が違うときは「（復元）」を付けた別のPDFとして加える。
 */
export async function restoreBackup(file, onProgress = () => {}) {
  let { list, at } = await readList(file);
  const have = new Map((await store.listDocs()).map((d) => [d.id, d]));
  let added = 0, copied = 0, skipped = 0;
  for (const [i, { doc, size, ink }] of list.entries()) {
    onProgress(i + 1, list.length);
    const body = file.slice(at, at + size);
    at += size;
    const mine = have.get(doc.id);
    let target = doc;
    if (mine) {
      const id = `${doc.id}-r${doc.updated.toString(36)}`;
      if (mine.updated === doc.updated || have.has(id)) { skipped++; continue; }
      target = { ...doc, id, name: `${doc.name}（復元）` };
      copied++;
    } else added++;
    await store.restoreDoc(target, await body.arrayBuffer(), ink);
  }
  return { added, copied, skipped };
}
