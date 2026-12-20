// Resize downloaded album photos into the site and write site/data/photos.json.
// Input:  tools/raw/<albumIndex>/*.{jpg,jpeg,png,webp,heic}   and tools/albums.json
// Output: site/photos/full/*.jpg, site/photos/thumb/*.jpg, site/data/photos.json
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const here = path.dirname(new URL(import.meta.url).pathname);
const site = path.join(here, '..', 'docs');
const raw = path.join(here, 'raw');
const cfg = JSON.parse(fs.readFileSync(path.join(here, 'albums.json'), 'utf8'));
const FULL = 2048, THUMB_H = 480;

for (const d of ['photos/full', 'photos/thumb', 'data']) fs.mkdirSync(path.join(site, d), {recursive: true});
for (const d of ['photos/full', 'photos/thumb']) for (const f of fs.readdirSync(path.join(site, d))) fs.unlinkSync(path.join(site, d, f));

const photos = [];
let n = 0;
for (let a = 0; a < cfg.albums.length; a++) {
  const dir = path.join(raw, String(a));
  if (!fs.existsSync(dir)) continue;
  const files = fs.readdirSync(dir).filter(f => /\.(jpe?g|png|webp|heic|heif|tiff?)$/i.test(f)).sort();
  for (const f of files) {
    n++;
    const id = String(n).padStart(4, '0');
    const src = path.join(dir, f);
    try {
      const img = sharp(src, {failOn: 'none'}).rotate();
      const full = await img.clone().resize({width: FULL, height: FULL, fit: 'inside', withoutEnlargement: true})
        .jpeg({quality: 84, mozjpeg: true}).toFile(path.join(site, 'photos/full', id + '.jpg'));
      await img.clone().resize({height: THUMB_H, withoutEnlargement: true})
        .jpeg({quality: 72, mozjpeg: true}).toFile(path.join(site, 'photos/thumb', id + '.jpg'));
      photos.push({f: `photos/full/${id}.jpg`, t: `photos/thumb/${id}.jpg`, w: full.width, h: full.height, a,
        n: `party-${id}.jpg`});
      process.stdout.write(`\r${n} photos`);
    } catch (e) { console.error('\nskip', src, e.message); n--; }
  }
}
console.log();
const out = {title: cfg.title, subtitle: cfg.subtitle, albums: cfg.albums, hero: cfg.hero, photos};
fs.writeFileSync(path.join(site, 'data/photos.json'), JSON.stringify(out));
console.log('wrote', photos.length, 'photos');
