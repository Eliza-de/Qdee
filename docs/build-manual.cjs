// Builds manual.html: the page (manual-body.html) with the pictures embedded, so the file stands on its own.
//   node docs/build-manual.cjs
const fs = require('fs')
const path = require('path')
const dir = __dirname
// the styles are taken over from the page as it is now (without the part this script adds below), so nothing outside Git is needed
const old = fs.readFileSync(path.join(dir, 'manual.html'), 'utf8')
const css = old.slice(old.indexOf('<style>') + 7, old.indexOf('</style>')).split('\n  figure { margin: 14px 0; }')[0]
let body = fs.readFileSync(path.join(dir, 'manual-body.html'), 'utf8')
const icon = fs.readFileSync(path.join(dir, "../frontend/public/favicon-192.png")).toString("base64")
const used = new Set()
body = body.replace(/\[\[img:([a-z0-9-]+)\|([^\]]*)\]\]/g, (m, name, cap) => {
  const f = path.join(dir, 'img', name + '.jpg')
  if (!fs.existsSync(f)) throw new Error('missing image ' + name)
  used.add(name)
  return `<figure><img loading="lazy" alt="${cap}" src="data:image/jpeg;base64,${fs.readFileSync(f).toString('base64')}"><figcaption>${cap}</figcaption></figure>`
})
body = body.replace(/\[\[video:([a-z0-9-]+)\|([^|\]]*)\|([^\]]*)\]\]/g, (m, name, title, len) =>
  `<div class="vid"><video controls preload="metadata" src="/manual/videos/${name}.mp4"></video><div class="vt">${title} <span>(${len})</span></div></div>`)
const toc = [...body.matchAll(/<h2 id="([^"]+)">([^<]+)<\/h2>/g)].map(m => `<a href="#${m[1]}">${m[2]}</a>`).join('\n')
const extra = `
  figure { margin: 14px 0; } figure img { max-width: 100%; border-radius: 10px; border: 1px solid var(--line); box-shadow: 0 2px 10px rgba(0,0,0,.12); }
  figcaption { color: var(--muted); font-size: 14.5px; margin-top: 4px; }
  .vids { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 16px; margin: 14px 0; }
  .vid video { width: 100%; border-radius: 10px; background: #000; } .vid .vt { font-size: 14.5px; margin-top: 4px; } .vid .vt span { color: var(--muted); }
  table.grid td { border: 0; padding: 4px; width: 50%; } table.grid figure { margin: 0; } table.grid.four td { width: 25%; }
  @media (max-width: 800px) { .wrap { grid-template-columns: 1fr; } nav { position: static; } }
  @media print { nav { display: none; } .wrap { display: block; } video { display: none; } .vids::after { content: 'วิดีโอดูได้ที่หน้า /manual'; } }`
const html = `<!doctype html>
<html lang="th">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Qdee — คู่มือการใช้งาน</title>
<link rel="icon" type="image/png" href="data:image/png;base64,${icon}" />
<link rel="apple-touch-icon" href="data:image/png;base64,${icon}" />
<style>${css}${extra}
</style>
</head>
<body>
<div class="wrap">
<nav><b>Qdee</b>
${toc}</nav>
<main>
${body}
</main>
</div>
</body>
</html>`
fs.writeFileSync(path.join(dir, 'manual.html'), html)
console.log('manual.html', Math.round(html.length / 1024) + ' KB,', used.size, 'images')
