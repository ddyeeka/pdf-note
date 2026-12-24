# PDFノート

iPadのSafariで動く、PDF手書きアプリ。PDFと書き込みは端末の中（IndexedDB）だけに保存する。

- このPCで試す: `node tools/serve.mjs` → http://localhost:8080/
- 同じWi-FiのiPadで試す: `node tools/serve.mjs --lan` → 表示されたURLをSafariで開く
- 公開用フォルダを作る: `node tools/build.mjs` → `dist/` の中身を `gh-pages` ブランチに置くと公開される

オフライン動作と共有メニューは、HTTPSで公開したときだけ使える。変更を公開するときは毎回 `build.mjs` を実行する。

| ファイル | 役割 |
|---|---|
| `js/app.js` | 一覧、ツールバー、保存のタイミング |
| `js/viewer.js` | ページ表示、ペンと指の操作、元に戻す |
| `js/ink.js` | 線の描画と消しゴムの計算 |
| `js/paper.js` | ページの並び、白紙・罫線・方眼の用紙 |
| `js/store.js` | 端末内への保存 |
| `js/export.js` | 書き込み入りPDFの作成 |
| `js/backup.js` | 全データのバックアップと復元 |
| `vendor/` | pdf.js 5.5.207（表示）、pdf-lib 1.17.1（書き出し） |

pdf.js 5.6.83〜6.2.107 には重大な脆弱性（GHSA-hq66-cqwq-w95j）があるため、更新するときは避ける。
