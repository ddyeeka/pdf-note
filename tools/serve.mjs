// 開発用サーバー。 node tools/serve.mjs [--lan] [--dist] [--port 8080]
// --dist は公開用フォルダ dist/ の中身を確認するとき。
// --lan を付けたときだけ、同じWi-FiのiPadから開けるようになる。
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL(process.argv.includes('--dist') ? '../dist' : '..', import.meta.url)));
const lan = process.argv.includes('--lan');
const at = process.argv.indexOf('--port');
const port = at > 0 ? Number(process.argv[at + 1]) : 8080;
const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.png': 'image/png', '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
};

createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = resolve(join(root, path.endsWith('/') ? `${path}index.html` : path));
    if (!file.startsWith(root + sep) || file.slice(root.length).includes(`${sep}.`)) throw new Error('forbidden');
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
}).listen(port, lan ? '0.0.0.0' : '127.0.0.1', () => {
  console.log(`このPC: http://localhost:${port}/`);
  if (!lan) return;
  for (const a of Object.values(networkInterfaces()).flat()) {
    if (a.family === 'IPv4' && !a.internal) console.log(`iPad : http://${a.address}:${port}/`);
  }
});
