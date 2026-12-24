// 端末内（IndexedDB）への保存。
//   docs : 一覧に出す情報 { id, name, created, updated, pages, thumb, view, layout }
//          layout はページを追加したときだけ持つ（paper.js の保存用の並び）
//   files: 元のPDF { id, data: ArrayBuffer }（書き換えない）
//   ink  : ページごとの書き込み { doc, page, strokes }（page は paper.js の key）

let dbp;
function db() {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('pdf-note', 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      d.createObjectStore('docs', { keyPath: 'id' });
      d.createObjectStore('files', { keyPath: 'id' });
      d.createObjectStore('ink', { keyPath: ['doc', 'page'] });
    };
    req.onsuccess = () => {
      // iPadOS は裏に回ったアプリの接続を切ることがある。次の操作で開き直す
      req.result.onclose = () => { dbp = undefined; };
      resolve(req.result);
    };
    req.onerror = () => { dbp = undefined; reject(req.error); };
  });
  return dbp;
}

async function tx(stores, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    let t;
    try {
      t = d.transaction(stores, mode);
    } catch (e) {
      dbp = undefined;
      reject(e);
      return;
    }
    const req = fn(t);
    t.oncomplete = () => resolve(req?.result);
    t.onerror = t.onabort = () => reject(t.error ?? new Error('保存できませんでした'));
  });
}

const inkRange = (id) => IDBKeyRange.bound([id, 0], [id, Infinity]);

export const listDocs = () => tx(['docs'], 'readonly', (t) => t.objectStore('docs').getAll());
export const getFile = async (id) => (await tx(['files'], 'readonly', (t) => t.objectStore('files').get(id)))?.data;
export const saveInk = (doc, page, strokes) =>
  tx(['ink'], 'readwrite', (t) => t.objectStore('ink').put({ doc, page, strokes }));

export async function getInk(id) {
  const rows = await tx(['ink'], 'readonly', (t) => t.objectStore('ink').getAll(inkRange(id)));
  return new Map(rows.map((r) => [r.page, r.strokes]));
}

export const addDoc = (doc, data) => tx(['docs', 'files'], 'readwrite', (t) => {
  t.objectStore('docs').put(doc);
  t.objectStore('files').put({ id: doc.id, data });
});

export const deleteInk = (doc, pages) => tx(['ink'], 'readwrite', (t) => {
  for (const page of pages) t.objectStore('ink').delete([doc, page]);
});

/** バックアップの1件ぶんを、まとめて書き込む（途中で失敗したら何も残らない） */
export const restoreDoc = (doc, data, ink) => tx(['docs', 'files', 'ink'], 'readwrite', (t) => {
  t.objectStore('docs').put(doc);
  t.objectStore('files').put({ id: doc.id, data });
  for (const [page, strokes] of ink) t.objectStore('ink').put({ doc: doc.id, page, strokes });
});

export const patchDoc = (id, patch) => tx(['docs'], 'readwrite', (t) => {
  const s = t.objectStore('docs');
  const r = s.get(id);
  r.onsuccess = () => { if (r.result) s.put({ ...r.result, ...patch }); };
});

export const deleteDoc = (id) => tx(['docs', 'files', 'ink'], 'readwrite', (t) => {
  t.objectStore('docs').delete(id);
  t.objectStore('files').delete(id);
  t.objectStore('ink').delete(inkRange(id));
});
