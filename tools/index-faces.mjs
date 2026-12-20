// Finds faces in every photo listed in site/data/photos.json and writes
// site/data/faces.json: one row per face with its box and an ArcFace embedding.
//   detection + landmarks: face-api (SSD MobileNet + 68 landmarks), native TensorFlow
//   recognition: ArcFace MobileFaceNet (insightface buffalo_s w600k_mbf), ONNX Runtime
// Big group shots are also scanned in overlapping tiles so small faces are found.
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url);
process.env.TF_CPP_MIN_LOG_LEVEL = '2';
const tf = require('@tensorflow/tfjs-node');
const faceapi = require('@vladmandic/face-api');
const ort = require('onnxruntime-node');
const sharp = require('sharp');

const here = path.dirname(new URL(import.meta.url).pathname);
const site = path.join(here, '..', 'docs');
const FA = require(path.join(site, 'face-align.js'));
const MIN_FACE = 36; // px in the 2048px image; smaller faces give unreliable matches

await faceapi.nets.ssdMobilenetv1.loadFromDisk(path.join(here, 'node_modules/@vladmandic/face-api/model'));
await faceapi.nets.faceLandmark68Net.loadFromDisk(path.join(site, 'models'));
const arc = await ort.InferenceSession.create(path.join(site, 'models/arcface_mbf.onnx'));
const opts = new faceapi.SsdMobilenetv1Options({minConfidence: 0.5});

const iou = (a, b) => {
  const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y), x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
  return Math.max(0, x2 - x1) * Math.max(0, y2 - y1) / Math.min(a.w * a.h, b.w * b.h);
};

export async function embed(input) {
  const out = await arc.run({[arc.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, 112, 112])});
  return FA.normalize(out[arc.outputNames[0]].data);
}
// int8 + per-face scale keeps faces.json small (512 bytes per face)
function pack(v) {
  let m = 0; for (const x of v) m = Math.max(m, Math.abs(x));
  const s = 127 / (m || 1), q = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) q[i] = Math.round(v[i] * s);
  return [+(1 / s).toFixed(7), Buffer.from(q.buffer).toString('base64')];
}

async function indexPhoto(file) {
  const buf = fs.readFileSync(file);
  const img = tf.node.decodeImage(buf, 3);
  const {data: raw, info} = await sharp(buf).removeAlpha().raw().toBuffer({resolveWithObject: true});
  const [H, W] = img.shape;
  const regions = [[0, 0, W, H]];
  if (Math.max(W, H) > 900) {
    const tw = Math.round(W * 0.6), th = Math.round(H * 0.6);
    for (const x of [0, W - tw]) for (const y of [0, H - th]) regions.push([x, y, tw, th]);
    regions.push([Math.round(W * 0.2), Math.round(H * 0.2), tw, th]);
  }
  const found = [];
  for (const [rx, ry, rw, rh] of regions) {
    const crop = tf.tidy(() => img.slice([ry, rx, 0], [rh, rw, 3]).expandDims(0));
    const dets = await faceapi.detectAllFaces(crop, opts).withFaceLandmarks();
    crop.dispose();
    for (const d of dets) {
      const b = d.detection.box;
      found.push({x: b.x + rx, y: b.y + ry, w: b.width, h: b.height, s: d.detection.score,
        lm: d.landmarks.positions.map(p => ({x: p.x + rx, y: p.y + ry}))});
    }
  }
  img.dispose();
  const keep = [];
  for (const f of found.filter(f => f.w >= MIN_FACE).sort((a, b) => b.s - a.s)) if (!keep.some(k => iou(k, f) > 0.4)) keep.push(f);
  const rows = [];
  for (const f of keep) {
    const e = await embed(FA.alignInput(raw, info.width, info.height, f.lm, 3));
    rows.push([...[f.x / W, f.y / H, f.w / W, f.h / H].map(v => +v.toFixed(4)), ...pack(e)]);
  }
  return rows;
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const data = JSON.parse(fs.readFileSync(path.join(site, 'data/photos.json'), 'utf8'));
  const faces = [];
  const t0 = Date.now();
  for (let i = 0; i < data.photos.length; i++) {
    try { for (const f of await indexPhoto(path.join(site, data.photos[i].f))) faces.push([i, ...f]); }
    catch (e) { console.error('\nskip', data.photos[i].f, e.message); }
    process.stdout.write(`\r${i + 1}/${data.photos.length} photos, ${faces.length} faces, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  }
  console.log();
  fs.writeFileSync(path.join(site, 'data/faces.json'), JSON.stringify({v: 2, model: 'arcface_mbf', faces}));
}
