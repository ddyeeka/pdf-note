// 公開用フォルダ dist/ を作る。 node tools/build.mjs
// オフラインで使うファイルの一覧とバージョンを sw.js に埋め込む。
import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
await rm(dist, { recursive: true, force: true });
await mkdir(dist);
for (const f of ['index.html', 'style.css', 'manifest.webmanifest', 'js', 'icons', 'vendor']) {
  await cp(join(root, f), join(dist, f), { recursive: true });
}
const files = (await readdir(dist, { recursive: true, withFileTypes: true }))
  .filter((e) => e.isFile())
  .map((e) => join(e.parentPath, e.name).slice(dist.length + 1).replaceAll('\\', '/')).sort();
const hash = createHash('sha256');
for (const f of files) hash.update(f).update(await readFile(join(dist, f)));
const list = files.filter((f) => !/LICENSE/.test(f)).map((f) => (f === 'index.html' ? './' : f));
const sw = (await readFile(join(root, 'sw.js'), 'utf8'))
  .replace("'dev'", () => `'${hash.digest('hex').slice(0, 12)}'`)
  .replace('[/* files */]', () => JSON.stringify(list));
await writeFile(join(dist, 'sw.js'), sw);
console.log(`dist/ を作りました（${files.length + 1}ファイル）`);
