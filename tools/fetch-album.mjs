// Downloads every photo of the shared Google Photos albums in albums.json
// into tools/raw/<albumIndex>/, in album order.  Usage: node fetch-album.mjs
import fs from 'node:fs';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const cfg = JSON.parse(fs.readFileSync(path.join(here, 'albums.json'), 'utf8'));
const UA = {'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36'};
const SIZE = '=w2400-h2400'; // site keeps 2048px; Google resizes server-side

for (let a = 0; a < cfg.albums.length; a++) {
  const html = await (await fetch(cfg.albums[a].url, {headers: UA, redirect: 'follow'})).text();
  const seen = new Set(), items = [];
  for (const m of html.matchAll(/\["(AF1Qip[^"]+)",\["(https:\/\/lh3\.googleusercontent\.com\/pw\/[^"]+)",(\d+),(\d+)/g)) {
    if (seen.has(m[1])) continue; seen.add(m[1]); items.push({id: m[1], url: m[2], w: +m[3], h: +m[4]});
  }
  const title = (html.match(/<title>([^<]*?)(?: - Google Photos)?<\/title>/) || [])[1];
  console.log(`album ${a}: ${title} — ${items.length} photos`);
  const dir = path.join(here, 'raw', String(a));
  fs.rmSync(dir, {recursive: true, force: true}); fs.mkdirSync(dir, {recursive: true});
  let k = 0;
  const queue = items.map((it, i) => ({...it, i}));
  await Promise.all(Array.from({length: 6}, async () => {
    for (let it; (it = queue.shift());) {
      for (let tries = 0; tries < 4; tries++) {
        try {
          const r = await fetch(it.url + SIZE, {headers: UA});
          if (!r.ok) throw new Error(r.status);
          fs.writeFileSync(path.join(dir, String(it.i + 1).padStart(4, '0') + '.jpg'), Buffer.from(await r.arrayBuffer()));
          break;
        } catch (e) { if (tries === 3) console.error('\nfailed', it.id, e.message); else await new Promise(r => setTimeout(r, 1000 * (tries + 1))); }
      }
      process.stdout.write(`\r  ${++k}/${items.length}`);
    }
  }));
  console.log();
}
