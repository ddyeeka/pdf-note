import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
import { A4, drawPaper, newPage, PAPERS, readLayout, writeLayout } from './paper.js';
import * as store from './store.js';
import { BackupError, makeBackup, restoreBackup } from './backup.js';
import { drawStroke } from './ink.js';
import { Viewer } from './viewer.js';

const base = new URL('../vendor/pdfjs/', import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = `${base}pdf.worker.min.mjs`;

const $ = (id) => document.getElementById(id);
const h = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};

// ---- 通知とダイアログ ----

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 6000);
}
function busy(text) {
  $('busy').hidden = !text;
  $('busy').textContent = text || '';
}

/** 押されたボタンの value と入力値を返す。閉じただけなら value は '' */
function ask({ title, text, input, type = 'text', buttons }) {
  const d = $('dialog');
  const form = d.firstElementChild;
  const field = input === undefined ? null : h('input', { type, value: input, ariaLabel: title, autocomplete: 'off' });
  if (field && type === 'number') field.inputMode = 'numeric';
  return new Promise((resolve) => {
    // closeイベントは画面更新が止まっていると遅れるので、ボタンの結果は待たずに返す
    const done = (value) => { d.close(); resolve({ value, input: field?.value }); };
    form.replaceChildren(
      h('h2', { textContent: title }),
      ...(text ? [h('p', { textContent: text })] : []),
      ...(field ? [field] : []),
      h('div', { className: 'actions' }, ...buttons.map((b) => {
        const e = h('button', { type: 'button', textContent: b.label, className: b.kind ?? '' });
        e.onclick = () => done(b.value);
        return e;
      })));
    form.onsubmit = (e) => { e.preventDefault(); done(buttons.at(-1).value); };
    // Escで閉じた場合。前のダイアログの通知が遅れて届いたときは、次が開いているので無視する
    d.onclose = () => { if (!d.open) resolve({ value: '', input: field?.value }); };
    d.showModal();
    field?.select();
  });
}
const CANCEL = { label: 'キャンセル', value: '' };

// ---- PDFを開く ----

async function loadPdf(data) {
  const task = pdfjs.getDocument({
    data: new Uint8Array(data.slice(0)), // pdf.js は渡したデータを使い切るので複製する
    cMapUrl: `${base}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${base}standard_fonts/`,
    wasmUrl: `${base}wasm/`,
    iccUrl: `${base}iccs/`,
  });
  task.onPassword = async (reply, reason) => {
    const again = reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD;
    const r = await ask({
      title: 'パスワード付きのPDFです',
      text: again ? 'パスワードが違います。もう一度入力してください。' : 'このPDFを開くためのパスワードを入力してください。',
      input: '', type: 'password', buttons: [CANCEL, { label: '開く', value: 'ok', kind: 'primary' }],
    });
    if (r.value) reply(r.input);
    else task.destroy();
  };
  return task.promise;
}

async function thumbnail(pdf, page, strokes = []) {
  const scale = 360 / Math.max(page.w, page.h);
  const canvas = h('canvas', { width: Math.round(page.w * scale), height: Math.round(page.h * scale) });
  if (!page.paper) {
    const src = await pdf.getPage(page.src + 1);
    await src.render({ canvas, viewport: src.getViewport({ scale }) }).promise;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  if (page.paper) drawPaper(ctx, page);
  ctx.globalCompositeOperation = 'multiply';
  for (const s of strokes) if (s.t === 'hl') drawStroke(ctx, s);
  ctx.globalCompositeOperation = 'source-over';
  for (const s of strokes) if (s.t !== 'hl') drawStroke(ctx, s);
  const url = canvas.toDataURL('image/jpeg', 0.8);
  canvas.width = canvas.height = 0;
  return url;
}

// ---- 一覧 ----

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const dateText = (t) => new Date(t).toLocaleDateString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric' });

async function showLibrary() {
  const docs = (await store.listDocs()).sort((a, b) => b.updated - a.updated);
  $('empty').hidden = docs.length > 0;
  $('docs').replaceChildren(...docs.map((d) => {
    const open = h('button', { className: 'open' },
      h('img', { src: d.thumb, alt: '' }),
      h('span', { className: 'title', textContent: d.name }),
      h('span', { className: 'meta', textContent: `${d.pages}ページ・${dateText(d.updated)}` }));
    open.onclick = () => openDoc(d);
    const more = h('button', { className: 'more', ariaLabel: `${d.name}の名前変更・削除` });
    more.innerHTML = '<svg><use href="#i-more"/></svg>';
    more.onclick = () => editDoc(d);
    return h('div', { className: 'doc' }, open, more);
  }));
}

async function editDoc(d) {
  const r = await ask({
    title: '名前の変更・削除', input: d.name,
    buttons: [{ label: '削除…', value: 'delete', kind: 'danger' }, CANCEL, { label: '変更', value: 'rename', kind: 'primary' }],
  });
  if (r.value === 'rename' && r.input.trim()) await store.patchDoc(d.id, { name: r.input.trim() });
  if (r.value === 'delete') {
    const c = await ask({
      title: `「${d.name}」を削除しますか？`, text: 'PDFと書き込みがこの端末から消えます。元には戻せません。',
      buttons: [CANCEL, { label: '削除する', value: 'yes', kind: 'danger solid' }],
    });
    if (c.value) await store.deleteDoc(d.id);
  }
  await showLibrary();
}

async function importFiles(files) {
  const added = [];
  for (const file of files) {
    busy(`「${file.name}」を追加しています…`);
    let pdf;
    try {
      const data = await file.arrayBuffer();
      pdf = await loadPdf(data);
      const now = Date.now();
      const doc = {
        id: newId(), name: file.name.replace(/\.pdf$/i, ''), created: now, updated: now,
        pages: pdf.numPages, thumb: await thumbnail(pdf, (await readLayout(undefined, pdf))[0]),
      };
      await store.addDoc(doc, data);
      added.push(doc);
    } catch (e) {
      console.error(e);
      toast(e?.name === 'QuotaExceededError'
        ? '端末の空き容量が足りず、追加できませんでした。'
        : `「${file.name}」を追加できませんでした。PDFが壊れているか、対応していない形式です。`);
    } finally {
      pdf?.loadingTask.destroy();
    }
  }
  busy();
  if (added.length) navigator.storage?.persist?.().catch(() => {});
  await showLibrary();
  if (added.length === 1 && files.length === 1) await openDoc(added[0]);
}

const paperButtons = () => Object.entries(PAPERS).map(([value, label]) => ({ label, value, kind: 'choice' }));

async function newNote() {
  const r = await ask({ title: 'ノートを作る', text: '名前を入れて、用紙を選んでください。', input: `ノート ${dateText(Date.now())}`,
    buttons: [CANCEL, ...paperButtons()] });
  if (!r.value) return;
  try {
    const { blankPdf } = await import('./export.js');
    const page = newPage(r.value, A4), now = Date.now();
    const doc = {
      id: newId(), name: r.input.trim() || 'ノート', created: now, updated: now,
      pages: 1, thumb: await thumbnail(null, page), layout: writeLayout([page]),
    };
    await store.addDoc(doc, await blankPdf());
    navigator.storage?.persist?.().catch(() => {});
    await showLibrary();
    await openDoc(doc);
  } catch (e) {
    console.error(e);
    toast('ノートを作れませんでした。端末の空き容量を確認してください。');
  }
}

// ---- 編集画面 ----

let current = null; // { doc, pdf, dirty: Map(page → strokes), edited }

const viewer = new Viewer($('scroller'), {
  change(page, strokes) {
    current.dirty.set(page, strokes);
    current.edited = true;
    clearTimeout(current.timer);
    current.timer = setTimeout(save, 400);
  },
  history() {
    $('undo').disabled = !viewer.undoStack.length;
    $('redo').disabled = !viewer.redoStack.length;
  },
  page(i) { $('page').textContent = `${i + 1} / ${viewer.pages.length}`; },
  layout(pages) {
    current.layout = pages;
    current.edited = true;
    clearTimeout(current.timer);
    current.timer = setTimeout(save, 400);
  },
  select() { renderTools(); },
  zoom(z) { $('zoom').textContent = `${Math.round(z / viewer.fitZoom() * 100)}%`; },
});

let opening = false;
async function openDoc(doc) {
  if (opening || current) return;
  opening = true;
  busy('開いています…');
  let pdf;
  try {
    const [data, ink] = await Promise.all([store.getFile(doc.id), store.getInk(doc.id)]);
    pdf = await loadPdf(data);
    current = { doc, pdf, dirty: new Map(), edited: false };
    $('name').textContent = doc.name;
    $('library').hidden = true;
    $('editor').hidden = false;
    await viewer.open(pdf, await readLayout(doc.layout, pdf), ink, doc.view);
    renderTools();
  } catch (e) {
    console.error(e);
    pdf?.loadingTask.destroy();
    viewer.close();
    current = null;
    $('editor').hidden = true;
    $('library').hidden = false;
    toast(`「${doc.name}」を開けませんでした。`);
  } finally {
    opening = false;
    busy();
  }
}

async function save() {
  const c = current;
  if (!c) return true;
  clearTimeout(c.timer);
  const items = [...c.dirty], layout = c.layout;
  c.dirty.clear();
  c.layout = null;
  const results = await Promise.allSettled([
    ...items.map(([page, strokes]) => store.saveInk(c.doc.id, page, strokes)),
    store.patchDoc(c.doc.id, {
      view: viewer.viewState(),
      ...((items.length || layout) && { updated: Date.now() }),
      ...(layout && { layout: writeLayout(layout), pages: layout.length }),
    }),
  ]);
  let ok = true;
  items.forEach(([page, strokes], i) => {
    if (results[i].status === 'fulfilled') return;
    ok = false;
    console.error(results[i].reason);
    if (!c.dirty.has(page)) c.dirty.set(page, strokes);
  });
  if (layout && results.at(-1).status === 'rejected') {
    ok = false;
    console.error(results.at(-1).reason);
    c.layout ??= layout;
  }
  if (!ok) {
    toast('書き込みを保存できませんでした。端末の空き容量を確認してください。自動でもう一度試します。');
    c.timer = setTimeout(save, 5000);
  }
  return ok;
}

async function closeDoc() {
  const c = current;
  if (!c || c.closing) return;
  c.closing = true;
  if (!await save()) { c.closing = false; return; }
  if (c.edited) {
    try {
      await store.patchDoc(c.doc.id, { thumb: await thumbnail(c.pdf, viewer.pages[0], viewer.ink.get(viewer.pages[0].key)) });
      // 閉じると元に戻せなくなるので、削除したページの書き込みをここで片付ける
      const keys = new Set(viewer.pages.map((p) => p.key));
      await store.deleteInk(c.doc.id, [...viewer.ink.keys()].filter((k) => !keys.has(k)));
    } catch (e) { console.error(e); }
  }
  viewer.close();
  current = null;
  c.pdf.loadingTask.destroy();
  $('editor').hidden = true;
  $('library').hidden = false;
  await showLibrary();
}

async function exportPdf() {
  const c = current;
  busy('PDFを作っています…');
  let file, flattened;
  try {
    const [{ buildPdf }, data] = await Promise.all([import('./export.js'), store.getFile(c.doc.id)]);
    const r = await buildPdf(data, c.pdf, viewer.pages, viewer.ink, (i, n) => busy(`PDFを作っています… ${i} / ${n}ページ`));
    flattened = r.flattened;
    file = new File([r.bytes], `${c.doc.name.replace(/[\\/:*?"<>|]/g, '_')}_書き込み.pdf`, { type: 'application/pdf' });
  } catch (e) {
    console.error(e);
    toast('PDFを書き出せませんでした。');
    return;
  } finally {
    busy();
  }
  await deliver(file, '書き込み入りPDFができました',
    flattened ? 'このPDFは保護されているため、各ページを画像にして作りました。文字の選択や検索はできません。' : '');
}

/** できたファイルを渡す。保存や共有まで進んだら true */
async function deliver(file, title, note = '') {
  // 共有はボタンを押した直後しか許可されないので、作り終えてから押してもらう
  const share = matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] });
  const r = await ask({
    title, text: `${file.name}（${(file.size / 1048576).toFixed(1)} MB）　${note}`,
    buttons: [CANCEL, { label: share ? '共有・保存' : 'ダウンロード', value: 'ok', kind: 'primary' }],
  });
  if (!r.value) return false;
  if (share) {
    try {
      await navigator.share({ files: [file] });
      return true;
    } catch (e) {
      if (e.name === 'AbortError') return false;
      console.error(e);
    }
  }
  const a = h('a', { href: URL.createObjectURL(file), download: file.name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return true;
}

// ---- バックアップ ----

async function backupMenu() {
  const last = Number(localStorage.getItem('lastBackup'));
  const r = await ask({
    title: 'バックアップ',
    text: `すべてのPDFと書き込みを1つのファイルに保存します。${last ? `前回は${dateText(last)}です。` : 'まだ一度も保存していません。'}`,
    buttons: [CANCEL, { label: '復元する', value: 'restore' }, { label: '保存する', value: 'save', kind: 'primary' }],
  });
  if (r.value === 'restore') $('backup-file').click();
  if (r.value === 'save') await saveBackup();
}

async function saveBackup() {
  let file, count;
  try {
    busy('バックアップを作っています…');
    const b = await makeBackup((i, n) => busy(`バックアップを作っています… ${i} / ${n}`));
    count = b.count;
    const d = new Date(), two = (n) => String(n).padStart(2, '0');
    file = new File(b.parts, `PDFノート_${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}.pdfnote`,
      { type: 'application/octet-stream' });
  } catch (e) {
    console.error(e);
    toast('バックアップを作れませんでした。端末の空き容量を確認してください。');
    return;
  } finally {
    busy();
  }
  if (!count) { toast('保存するPDFがまだありません。'); return; }
  if (await deliver(file, 'バックアップができました', `PDF ${count}件ぶん。「ファイル」アプリやiCloud Driveなどに保存してください。`)) {
    localStorage.setItem('lastBackup', String(Date.now()));
  }
}

async function restore(file) {
  let n;
  try {
    busy('バックアップを読み込んでいます…');
    n = await restoreBackup(file, (i, all) => busy(`復元しています… ${i} / ${all}`));
  } catch (e) {
    console.error(e);
    toast(e instanceof BackupError ? e.message : '復元の途中で止まりました。端末の空き容量を確認してください。もう一度行うと、残りから続けられます。');
    return;
  } finally {
    busy();
    await showLibrary();
  }
  if (n.added + n.copied) navigator.storage?.persist?.().catch(() => {});
  await ask({
    title: '復元が終わりました',
    text: [n.added && `${n.added}件を追加しました。`,
      n.copied && `${n.copied}件は今の書き込みと内容が違うため、「（復元）」を付けて別に追加しました。`,
      n.skipped && `${n.skipped}件はすでにあるため、そのままです。`].filter(Boolean).join('') || '中身は空でした。',
    buttons: [{ label: '閉じる', value: '', kind: 'primary' }],
  });
}

// ---- 道具 ----

const TOOLS = {
  pen: { colors: ['#1a1a1a', '#1f4fd1', '#d92d20', '#1b8a4b', '#ffffff'], sizes: [1, 1.8, 3, 5], dots: [4, 7, 11, 16] },
  hl: { colors: ['#ffec5c', '#a8f07a', '#ffb3d1', '#9adcff', '#ffcb80'], sizes: [8, 14, 22], dots: [8, 13, 19] },
  eraser: { sizes: [14, 28, 56], dots: [9, 15, 22] },
  lasso: { sizes: [], dots: [] },
};
const prefs = {
  tool: 'pen', finger: false,
  pen: { color: '#1a1a1a', size: 1.8 }, hl: { color: '#ffec5c', size: 14 }, eraser: { size: 28, whole: false }, lasso: {},
};
try { Object.assign(prefs, JSON.parse(localStorage.getItem('prefs'))); } catch { /* 初回や壊れた設定は既定値で続ける */ }

const COLOR_NAMES = { pen: ['黒', '青', '赤', '緑', '白'], hl: ['黄', '緑', 'ピンク', '水色', 'オレンジ'] };

/** 投げ縄を選んでいる間は、色の場所に操作、太さの場所に変更先の色を出す */
function renderLasso() {
  const { sel, clip } = viewer;
  const action = (label, enabled, fn) => {
    const b = h('button', { className: 'tool', textContent: label, disabled: !enabled });
    b.onclick = fn;
    return b;
  };
  $('colors').replaceChildren(
    action('コピー', sel, () => viewer.copy()), action('複製', sel, () => viewer.duplicate()),
    action('削除', sel, () => viewer.removeSelection()), action('貼り付け', clip, () => viewer.paste()));
  if (!sel) {
    $('sizes').replaceChildren(h('span', { className: 'hint', textContent: '囲むかタップして選択' }));
    return;
  }
  const type = sel.strokes.some((s) => s.t === 'pen') ? 'pen' : 'hl';
  $('sizes').replaceChildren(...TOOLS[type].colors.map((c, i) => {
    const b = h('button', { className: 'swatch', ariaLabel: `${COLOR_NAMES[type][i]}に変える` });
    b.style.setProperty('--c', c);
    b.onclick = () => viewer.recolor(type, c);
    return b;
  }));
}

function renderTools() {
  const { tool } = prefs, set = prefs[tool], def = TOOLS[tool];
  viewer.tool = { type: tool, ...set };
  viewer.fingerDraw = prefs.finger;
  try { localStorage.setItem('prefs', JSON.stringify(prefs)); } catch { /* 保存できなくても使える */ }

  for (const b of document.querySelectorAll('[data-tool]')) b.ariaPressed = String(b.dataset.tool === tool);
  $('finger').ariaPressed = String(prefs.finger);
  $('tools').classList.toggle('eraser', tool === 'eraser');

  if (tool === 'lasso') { renderLasso(); return; }
  const pick = (patch) => () => { Object.assign(set, patch); renderTools(); };
  if (tool === 'eraser') {
    $('colors').replaceChildren(...[[false, '部分'], [true, '線ごと']].map(([whole, label]) => {
      const b = h('button', { className: 'tool', textContent: label, ariaPressed: String(set.whole === whole) });
      b.onclick = pick({ whole });
      return b;
    }));
  } else {
    const names = COLOR_NAMES[tool];
    const isCustom = !def.colors.includes(set.color);
    const input = h('input', { type: 'color', value: set.color, ariaLabel: 'ほかの色' });
    // 選んでいる途中に作り直すと色選択が閉じるので、確定したときだけ反映する
    input.onchange = () => pick({ color: input.value })();
    const custom = h('label', { className: 'swatch custom' }, input);
    custom.setAttribute('aria-pressed', String(isCustom));
    custom.style.setProperty('--c', set.color);
    custom.style.minHeight = '44px';
    $('colors').replaceChildren(...def.colors.map((color, i) => {
      const b = h('button', { className: 'swatch', ariaLabel: names[i], ariaPressed: String(color === set.color) });
      b.style.setProperty('--c', color);
      b.onclick = pick({ color });
      return b;
    }), custom);
  }
  $('sizes').replaceChildren(...def.sizes.map((size, i) => {
    const dot = h('i');
    dot.style.width = dot.style.height = `${def.dots[i]}px`;
    const b = h('button', { className: 'size', ariaLabel: `太さ ${i + 1}`, ariaPressed: String(size === set.size) }, dot);
    b.onclick = pick({ size });
    return b;
  }));
}

// ---- 操作の登録 ----

for (const b of document.querySelectorAll('[data-tool]')) {
  b.onclick = () => { prefs.tool = b.dataset.tool; viewer.clearSelection(); renderTools(); };
}
$('finger').onclick = () => { prefs.finger = !prefs.finger; renderTools(); };
$('undo').onclick = () => viewer.undo();
$('redo').onclick = () => viewer.redo();
$('back').onclick = closeDoc;
$('export').onclick = exportPdf;
$('zoom').onclick = () => viewer.setZoom(viewer.fitZoom());
$('page').onclick = async () => {
  const r = await ask({
    title: 'ページへ移動', text: `1〜${viewer.pages.length} の番号を入力してください。`, input: String(viewer.page + 1), type: 'number',
    buttons: [CANCEL, { label: '移動', value: 'ok', kind: 'primary' }],
  });
  const n = parseInt(r.input, 10);
  if (r.value && n) viewer.goTo(n - 1);
};
$('add-page').onclick = async () => {
  const i = viewer.page, here = viewer.pages[i];
  const removable = here.paper && viewer.pages.length > 1;
  const r = await ask({
    title: 'ページを追加', text: `${i + 1}ページ目のすぐ後ろに、同じ大きさのページを足します。`,
    buttons: [...(removable ? [{ label: `${i + 1}ページ目を削除`, value: 'remove', kind: 'danger' }] : []), CANCEL, ...paperButtons()],
  });
  if (r.value === 'remove') viewer.removePage(i);
  else if (r.value) viewer.insertPage(i + 1, newPage(r.value, here, [...viewer.pages.map((p) => p.key), ...viewer.ink.keys()]));
};
$('new-note').onclick = newNote;
$('backup').onclick = backupMenu;
$('backup-file').onchange = async () => {
  const [file] = $('backup-file').files;
  $('backup-file').value = '';
  if (file) await restore(file);
};
$('import').onclick = () => $('file').click();
$('file').onchange = async () => {
  const files = [...$('file').files];
  $('file').value = '';
  await importFiles(files);
};
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => {
  e.preventDefault();
  const files = [...(e.dataTransfer?.files ?? [])].filter((f) => /\.pdf$/i.test(f.name));
  if (files.length && !current) importFiles(files);
});
addEventListener('keydown', (e) => {
  if (!current || $('dialog').open) return;
  const k = e.key.toLowerCase();
  if (viewer.sel && (k === 'delete' || k === 'backspace')) { e.preventDefault(); viewer.removeSelection(); return; }
  if (k === 'escape') { viewer.clearSelection(); return; }
  if (!(e.ctrlKey || e.metaKey)) return;
  if (k === 'c') { viewer.copy(); return; }
  if (k === 'v' && prefs.tool === 'lasso') { e.preventDefault(); viewer.paste(); return; }
  if (k !== 'z' && k !== 'y') return;
  e.preventDefault();
  if (k === 'y' || e.shiftKey) viewer.redo(); else viewer.undo();
});
// iPadではアプリを切り替えた直後に止められることがあるので、隠れた時点で保存する
document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
addEventListener('pagehide', () => save());

renderTools();
showLibrary().catch((e) => {
  console.error(e);
  toast('保存場所を開けませんでした。プライベートブラウズでは使えないことがあります。');
});

// 開発中（localhost）は古いファイルが残らないよう、オフライン用の保存を使わない
if ('serviceWorker' in navigator && !['localhost', '127.0.0.1'].includes(location.hostname)) {
  navigator.serviceWorker.register('sw.js').catch((e) => console.error(e));
}
