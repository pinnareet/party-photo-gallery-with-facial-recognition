// Turns the downloaded album photos into the site's three sizes and writes docs/data/photos.json.
// Input:  tools/raw/<albumIndex>/*.{jpg,jpeg,png,webp,heic} (original camera files) and tools/albums.json
// Output: docs/photos/orig  full resolution, for Save/Download (keeps date taken; GPS is refused)
//         docs/photos/full  2048px, shown on screen and used for face indexing
//         docs/photos/thumb 480px tall, for the grid
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {createRequire} from 'node:module';
const exifReader = createRequire(import.meta.url)('exif-reader');

const here = path.dirname(new URL(import.meta.url).pathname);
const site = path.join(here, '..', 'docs');
const raw = path.join(here, 'raw');
const cfg = JSON.parse(fs.readFileSync(path.join(here, 'albums.json'), 'utf8'));
const FULL = 2048, THUMB_H = 480;
const ORIG_QUALITY = 88; // full resolution; GitHub Pages caps a site at 1 GB, the camera files total ~1.7 GB

for (const d of ['photos/orig', 'photos/full', 'photos/thumb', 'data']) fs.mkdirSync(path.join(site, d), {recursive: true});
for (const d of ['photos/orig', 'photos/full', 'photos/thumb']) for (const f of fs.readdirSync(path.join(site, d))) fs.unlinkSync(path.join(site, d, f));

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
      const meta = await sharp(src).metadata();
      const exif = meta.exif ? exifReader(meta.exif) : {};
      if (exif.GPSInfo && Object.keys(exif.GPSInfo).length) throw new Error('has GPS location; remove it before publishing');
      const img = sharp(src, {failOn: 'none'}).rotate();
      const orig = await img.clone().keepExif().keepIccProfile().jpeg({quality: ORIG_QUALITY, mozjpeg: true})
        .toFile(path.join(site, 'photos/orig', id + '.jpg'));
      const full = await img.clone().resize({width: FULL, height: FULL, fit: 'inside', withoutEnlargement: true})
        .jpeg({quality: 84, mozjpeg: true}).toFile(path.join(site, 'photos/full', id + '.jpg'));
      await img.clone().resize({height: THUMB_H, withoutEnlargement: true})
        .jpeg({quality: 72, mozjpeg: true}).toFile(path.join(site, 'photos/thumb', id + '.jpg'));
      photos.push({o: `photos/orig/${id}.jpg`, f: `photos/full/${id}.jpg`, t: `photos/thumb/${id}.jpg`, w: full.width, h: full.height, a,
        ow: orig.width, oh: orig.height, ob: orig.size, n: `party-${id}.jpg`});
      process.stdout.write(`\r${n} photos`);
    } catch (e) { console.error('\nskip', src, e.message); n--; }
  }
}
console.log();
const out = {title: cfg.title, subtitle: cfg.subtitle, albums: cfg.albums, hero: cfg.hero, photos};
fs.writeFileSync(path.join(site, 'data/photos.json'), JSON.stringify(out));
console.log('wrote', photos.length, 'photos');
