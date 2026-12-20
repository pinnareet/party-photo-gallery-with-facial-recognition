{
/* Party photo gallery with on-device face matching.
   Data: data/photos.json (album + photo list) and data/faces.json
   (face descriptors computed ahead of time by tools/index-faces.mjs). */

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// Selfie pipeline: face-api finds the face + 68 landmarks, face-align.js warps it,
// ArcFace (ONNX Runtime, WebAssembly) turns it into a 512-number embedding.
const NETS = {tiny_face_detector_model: 'tinyFaceDetector', face_landmark_68_model: 'faceLandmark68Net'};
const SIZES = {tiny_face_detector_model: 193321, face_landmark_68_model: 356840, arcface: 13616099, wasm: 11246032};
const STORE = 'party-gallery-me-v2';

const S = {
  data: null,        // photos.json
  faces: null,       // [{p, box:[x,y,w,h], d:Float32Array}]
  view: 'all',       // 'all' | 'a0','a1'... | 'me'
  list: [],          // photo indices in the current view
  refs: [],          // [{d:Float32Array, img:dataURL}]
  best: new Map(),   // photo index -> {sim, box}
  selecting: false,
  sel: new Set(),
  lb: -1,            // position in S.list shown in lightbox
  dl: undefined,     // downloads capability namespace (artifact hosting)
};

/* ---------- helpers ---------- */
let toastT;
function toast(msg, ms = 3200) {
  const t = $('toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms);
}
// Save/Download always use the full-resolution file; the screen shows the 2048px copy.
const saveUrl = i => S.data.photos[i].o || S.data.photos[i].f;
function fileName(i) {
  const p = S.data.photos[i];
  return p.n || p.f.split('/').pop();
}
function b64ToEmb(s, scale) { // int8 embedding * scale -> Float32Array
  const bin = atob(s), out = new Float32Array(bin.length);
  for (let i = 0; i < bin.length; i++) { const b = bin.charCodeAt(i); out[i] = (b > 127 ? b - 256 : b) * scale; }
  return out;
}
function sim(a, b) { // cosine similarity of two unit vectors
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}
async function fetchProgress(url, onBytes) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + ' ' + r.status);
  if (!r.body) { const b = await r.arrayBuffer(); onBytes(b.byteLength); return b; }
  const reader = r.body.getReader(), parts = []; let n = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    parts.push(value); n += value.length; onBytes(value.length);
  }
  const out = new Uint8Array(n); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out.buffer;
}

/* ---------- downloads ---------- */
// On a normal web host a plain <a download> works. Inside a Claude artifact
// the page must go through the "downloads" capability instead.
async function downloadsApi() {
  if (S.dl !== undefined) return S.dl;
  S.dl = null;
  if (window.claude?.use) { try { S.dl = await window.claude.use('downloads'); } catch { S.dl = null; } }
  return S.dl;
}
async function saveBlob(blob, name) {
  if (window.claude?.use) {
    const api = await downloadsApi();
    if (api) {
      try { await api.save({filename: name, data: blob}); return true; }
      catch (e) { toast('Download was cancelled.'); return false; }
    }
    toast('Downloads are off here. Long-press or right-click the photo to save it.', 5000);
    return false;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return true;
}
async function downloadOne(i) {
  const p = S.data.photos[i];
  try {
    toast('Preparing full-size photo…', 20000);
    const r = await fetch(saveUrl(i)); if (!r.ok) throw new Error(r.status); const b = await r.blob();
    if (await saveBlob(b, fileName(i))) toast('Saved ' + fileName(i));
  } catch { toast('Could not download that photo.'); }
}
const ZIP_PART = 40; // full-size photos are 3-7 MB each, so big sets are split into several zips
async function downloadMany(idx, zipName) {
  if (!idx.length) return;
  if (idx.length === 1) return downloadOne(idx[0]);
  if (!window.JSZip) { toast('Zip library did not load.'); return; }
  const parts = Math.ceil(idx.length / ZIP_PART);
  for (let k = 0; k < parts; k++) {
    const part = idx.slice(k * ZIP_PART, (k + 1) * ZIP_PART);
    const name = parts > 1 ? zipName.replace(/\.zip$/, `-part${k + 1}-of-${parts}.zip`) : zipName;
    const zip = new JSZip(); let done = 0; const used = new Set();
    const label = parts > 1 ? ` (zip ${k + 1} of ${parts})` : '';
    toast(`Collecting full-size photos${label}… 0 of ${part.length}`, 120000);
    try {
      await Promise.all(part.map(async i => {
        const r = await fetch(saveUrl(i)); if (!r.ok) throw new Error(r.status);
        const b = await r.blob();
        let n = fileName(i); while (used.has(n)) n = '_' + n; used.add(n);
        zip.file(n, b);
        done++; toast(`Collecting full-size photos${label}… ${done} of ${part.length}`, 120000);
      }));
      const blob = await zip.generateAsync({type: 'blob', compression: 'STORE'});
      if (!(await saveBlob(blob, name))) return;
    } catch { toast('Something went wrong building the zip. Try fewer photos.'); return; }
  }
  toast(`Saved ${idx.length} full-size photos${parts > 1 ? ` in ${parts} zips` : ''}.`);
}

/* ---------- phones: save straight to the photo library ---------- */
// iPhone/iPad: the share sheet's "Save Image(s)" puts photos in the camera roll.
// Android: individual JPEG downloads land in Downloads, which Gallery and
// Google Photos show. Zips are useless on phones, so phones never get one.
const UA = navigator.userAgent;
const IOS = /iPhone|iPad|iPod/.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const ANDROID = /Android/i.test(UA);
const PHONE = IOS || ANDROID;
const BATCH = 10; // full-size photos per share sheet on iPhone (3-7 MB each)
const fileCache = new Map(); // photo index -> Promise<File>
function photoFile(i) {
  if (!fileCache.has(i)) {
    const pr = fetch(saveUrl(i))
      .then(r => { if (!r.ok) throw new Error(r.status); return r.blob(); })
      .then(b => new File([b], fileName(i), {type: 'image/jpeg'}));
    pr.catch(() => fileCache.delete(i));
    fileCache.set(i, pr);
    if (fileCache.size > 24) fileCache.delete(fileCache.keys().next().value);
  }
  return fileCache.get(i);
}
function canShareFiles() {
  try { return !!(navigator.share && navigator.canShare?.({files: [new File(['x'], 'x.jpg', {type: 'image/jpeg'})]})); }
  catch { return false; }
}
// A small bottom sheet with one button: the share sheet must open from a tap,
// so after a slow download we ask for one more tap.
function askSheet(msg, label) {
  return new Promise(res => {
    $('sheetMsg').textContent = msg; $('sheetGo').textContent = label; $('sheet').hidden = false; $('sheetGo').focus();
    const done = v => { $('sheet').hidden = true; $('sheetGo').onclick = $('sheetNo').onclick = null; res(v); };
    $('sheetGo').onclick = () => done(true); $('sheetNo').onclick = () => done(false);
  });
}
async function shareFiles(files) {
  try { await navigator.share({files}); return 'done'; }
  catch (e) { return e?.name === 'AbortError' ? 'cancel' : e?.name === 'NotAllowedError' ? 'blocked' : 'error'; }
}
async function iosSave(idx) {
  for (let k = 0; k < idx.length; k += BATCH) {
    const part = idx.slice(k, k + BATCH), many = idx.length > BATCH;
    let got = 0;
    if (part.length > 1) toast(`Getting photos ready… 0 of ${part.length}`, 60000);
    const files = await Promise.all(part.map(i => photoFile(i).then(f => { got++; if (part.length > 1) toast(`Getting photos ready… ${got} of ${part.length}`, 60000); return f; })))
      .catch(() => null);
    if (!files) { toast('Could not load the photos. Check your connection and try again.'); return; }
    toast(part.length > 1 ? `Tap “Save ${part.length} Images” to add them to Photos.` : 'Tap “Save Image” to add it to Photos.', 6000);
    let r = k === 0 ? await shareFiles(files) : 'blocked';
    if (r === 'blocked') {
      const label = part.length > 1 ? `Save ${part.length} photos` : 'Save photo';
      const msg = many ? `Photos ${k + 1}–${k + part.length} of ${idx.length} are ready.` : (part.length > 1 ? `${part.length} photos are ready.` : 'Your photo is ready.');
      if (!(await askSheet(msg + (part.length > 1 ? ` In the next screen, tap “Save ${part.length} Images”.` : ' In the next screen, tap “Save Image”.'), label))) return;
      r = await shareFiles(files);
    }
    if (r === 'cancel') return;
    if (r === 'error') { toast('Saving is not available here. Touch and hold a photo to save it instead.', 6000); return; }
  }
  toast(idx.length > 1 ? 'Done. Look for them in your Photos app.' : 'Done. Look for it in your Photos app.');
}
async function androidSave(idx) {
  toast(idx.length > 1 ? `Saving ${idx.length} photos… If asked, allow multiple downloads.` : 'Saving photo…', 6000);
  for (const i of idx) {
    const a = document.createElement('a');
    a.href = saveUrl(i); a.download = fileName(i);
    document.body.appendChild(a); a.click(); a.remove();
    if (idx.length > 1) await new Promise(r => setTimeout(r, 450));
  }
  toast(`Saved to Downloads. ${idx.length > 1 ? 'They show' : 'It shows'} up in Gallery and Google Photos.`, 6000);
}
function save(idx, zipName) {
  if (!idx.length) return;
  if (IOS && canShareFiles()) return iosSave(idx);
  if (PHONE) return androidSave(idx);
  return idx.length === 1 ? downloadOne(idx[0]) : downloadMany(idx, zipName);
}
const SAVE_WORD = IOS ? 'Save to Photos' : ANDROID ? 'Save to phone' : 'Download';
function labels() {
  $('lbDl').textContent = SAVE_WORD;
  $('dlMe').textContent = PHONE ? 'Save all mine' : 'Download all mine';
}

/* ---------- gallery ---------- */
function computeList() {
  const ph = S.data.photos;
  if (S.view === 'me') {
    S.list = [...S.best.keys()].sort((a, b) => S.best.get(b).sim - S.best.get(a).sim);
  } else if (/^a\d+$/.test(S.view)) {
    const a = +S.view.slice(1);
    S.list = ph.map((p, i) => i).filter(i => ph[i].a === a);
  } else S.list = ph.map((p, i) => i);
}
function renderTabs() {
  const ph = S.data.photos, albums = S.data.albums || [];
  const tabs = [['all', 'All photos', ph.length]];
  if (albums.length > 1) albums.forEach((al, k) => tabs.push(['a' + k, al.name || 'Album ' + (k + 1), ph.filter(p => p.a === k).length]));
  if (S.refs.length) tabs.push(['me', 'Photos of me', S.best.size]);
  $('tabs').innerHTML = tabs.map(([id, label, n]) =>
    `<button class="tab" role="tab" data-v="${id}" aria-selected="${S.view === id}">${esc(label)}<span class="n">${n}</span></button>`).join('');
}
function renderGrid() {
  computeList();
  const ph = S.data.photos, me = S.view === 'me';
  $('grid').innerHTML = S.list.map((i, k) => {
    const p = ph[i], r = (p.w / p.h).toFixed(3);
    return `<div class="tile${S.sel.has(i) ? ' sel' : ''}" style="--r:${r}" data-k="${k}" data-i="${i}" tabindex="0" role="button" aria-label="Open photo ${k + 1}">
      <i></i><img loading="lazy" decoding="async" src="${esc(p.t)}" alt="" onload="this.classList.add('in')">
      <span class="tick">✓</span>
      <button class="dl" data-dl="${i}" aria-label="Download photo ${k + 1}">Download</button>
    </div>`;
  }).join('');
  const empty = $('empty');
  empty.hidden = S.list.length > 0;
  if (me && !S.list.length) empty.textContent = 'No matches yet. Try the Loose setting, or add another photo of yourself with a different angle or lighting.';
  else if (!S.list.length) empty.textContent = 'No photos here yet.';
  renderTabs();
  if (me) $('meCount').textContent = `${S.best.size} photo${S.best.size === 1 ? '' : 's'} of you`;
}
function renderHero() {
  const d = S.data;
  document.title = d.title || 'Party photos';
  $('title').textContent = d.title || 'Party photos';
  if (d.subtitle) $('subtitle').textContent = d.subtitle;
  const nf = S.faces ? new Set(S.faces.map(f => f.p)).size : 0;
  $('stats').textContent = `${d.photos.length} photos` + (d.albums?.length > 1 ? ` from ${d.albums.length} albums` : '') + (nf ? ` · faces found in ${nf}` : '');
  const pick = d.hero?.length ? d.hero : [0, Math.floor(d.photos.length / 2), d.photos.length - 1];
  $('fan').innerHTML = [...new Set(pick)].filter(i => d.photos[i]).slice(0, 3)
    .map(i => `<figure><img src="${esc(d.photos[i].t)}" alt=""></figure>`).join('');
  $('footAlbums').innerHTML = (d.albums || []).map((a, k) =>
    `<a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.name || 'Album ' + (k + 1))} on Google Photos</a>`).join(' · ');
}
function setView(v) {
  S.view = v; renderGrid();
  $('meBar').hidden = v !== 'me';
}

/* ---------- lightbox ---------- */
function openLb(k) {
  S.lb = k; $('lb').hidden = false; document.body.style.overflow = 'hidden';
  showLb();
  $('lbClose').focus();
}
function showLb() {
  const i = S.list[S.lb], p = S.data.photos[i];
  const img = $('lbImg');
  img.src = p.t; // show the thumbnail at once, then the full photo
  const full = new Image(); full.onload = () => { if (S.list[S.lb] === i) img.src = p.f; }; full.src = p.f;
  // On iPhone, fetch the full-size file once someone lingers on a photo, so
  // "Save to Photos" can open the share sheet straight away.
  clearTimeout(S.pre); if (IOS) S.pre = setTimeout(() => { if (S.list[S.lb] === i) photoFile(i); }, 1200);
  $('lbPos').textContent = `${S.lb + 1} / ${S.list.length}` + (p.ow ? ` · full size ${p.ow}×${p.oh}, ${(p.ob / 1048576).toFixed(1)} MB` : '');
  const m = S.view === 'me' && S.best.get(i), box = $('lbBox');
  if (m && m.box) {
    const [x, y, w, h] = m.box;
    Object.assign(box.style, {left: x * 100 + '%', top: y * 100 + '%', width: w * 100 + '%', height: h * 100 + '%'});
    box.hidden = false;
  } else box.hidden = true;
  $('lbPrev').hidden = S.lb <= 0; $('lbNext').hidden = S.lb >= S.list.length - 1;
}
function closeLb() {
  $('lb').hidden = true; document.body.style.overflow = ''; $('lbImg').src = '';
  const t = document.querySelector(`.tile[data-k="${S.lb}"]`); t?.focus();
  S.lb = -1;
}
function stepLb(d) {
  const n = S.lb + d; if (n < 0 || n >= S.list.length) return;
  S.lb = n; showLb();
}

/* ---------- selection ---------- */
function updateSel() {
  $('dlSel').hidden = !S.selecting;
  $('dlSel').textContent = `${PHONE ? 'Save' : 'Download'} ${S.sel.size}`;
  $('dlSel').disabled = !S.sel.size;
  $('selectBtn').textContent = S.selecting ? 'Done' : 'Select';
  $('grid').classList.toggle('selecting', S.selecting);
}

/* ---------- face matching ---------- */
let modelsReady = null;
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
}
function status(msg, frac) {
  $('status').hidden = false; $('statusMsg').textContent = msg;
  $('meter').style.width = frac == null ? '0' : Math.round(frac * 100) + '%';
  $('meter').parentElement.hidden = frac == null;
}
function loadModels() {
  if (modelsReady) return modelsReady;
  modelsReady = (async () => {
    const total = Object.values(SIZES).reduce((a, b) => a + b, 0); let got = 0;
    const tick = n => { got += n; status(`Loading face recognition… ${(got / 1048576).toFixed(1)} of ${(total / 1048576).toFixed(0)} MB (once)`, Math.min(1, got / total)); };
    tick(0);
    if (!window.faceapi) await loadScript('vendor/face-api.js');
    if (!window.ort) await loadScript('vendor/ort/ort.wasm.min.js');
    const fa = window.faceapi;
    await Promise.all([
      ...Object.keys(NETS).map(async m => {
        const man = await (await fetch(`models/${m}-weights_manifest.json`)).json();
        const bufs = [];
        for (const g of man) for (const p of g.paths) bufs.push(new Uint8Array(await fetchProgress('models/' + p, tick)));
        const all = new Uint8Array(bufs.reduce((a, b) => a + b.length, 0)); let o = 0;
        for (const b of bufs) { all.set(b, o); o += b.length; }
        fa.nets[NETS[m]].loadFromWeightMap(fa.tf.io.decodeWeights(all.buffer, man.flatMap(g => g.weights)));
      }),
      (async () => {
        ort.env.wasm.numThreads = 1;
        ort.env.wasm.wasmPaths = new URL('vendor/ort/', location.href).href;
        ort.env.wasm.wasmBinary = await fetchProgress('vendor/ort/ort-wasm-simd-threaded.wasm', tick);
        const model = await fetchProgress('models/arcface_mbf.onnx', tick);
        S.arc = await ort.InferenceSession.create(new Uint8Array(model), {executionProviders: ['wasm']});
      })(),
    ]);
    try { await fa.tf.setBackend('webgl'); } catch {}
    await fa.tf.ready();
    return fa;
  })();
  modelsReady.catch(() => { modelsReady = null; });
  return modelsReady;
}
async function embed(cv, landmarks) {
  const g = cv.getContext('2d', {willReadFrequently: true});
  const px = g.getImageData(0, 0, cv.width, cv.height);
  const input = FaceAlign.alignInput(px.data, cv.width, cv.height, landmarks, 4);
  const out = await S.arc.run({[S.arc.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, 112, 112])});
  return FaceAlign.normalize(out[S.arc.outputNames[0]].data);
}
async function loadFaces() {
  if (S.faces) return S.faces;
  const j = await (await fetch('data/faces.json')).json();
  S.faces = j.faces.map(([p, x, y, w, h, k, d]) => ({p, box: [x, y, w, h], d: b64ToEmb(d, k)}));
  return S.faces;
}
function imageFromFile(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => res(img); img.onerror = () => rej(new Error('Could not read that image.'));
    img.src = url;
  });
}
function toCanvas(src, max = 1280, mirror = false) {
  const w0 = src.videoWidth || src.naturalWidth || src.width, h0 = src.videoHeight || src.naturalHeight || src.height;
  const k = Math.min(1, max / Math.max(w0, h0));
  const c = document.createElement('canvas'); c.width = Math.round(w0 * k); c.height = Math.round(h0 * k);
  const g = c.getContext('2d');
  if (mirror) { g.translate(c.width, 0); g.scale(-1, 1); }
  g.drawImage(src, 0, 0, c.width, c.height);
  return c;
}
function faceThumb(cv, box) {
  const pad = box.width * 0.25, c = document.createElement('canvas'); c.width = c.height = 96;
  const s = Math.max(box.width, box.height) + pad * 2;
  c.getContext('2d').drawImage(cv, box.x + box.width / 2 - s / 2, box.y + box.height / 2 - s / 2, s, s, 0, 0, 96, 96);
  return c.toDataURL('image/jpeg', 0.8);
}
async function processSelfie(cv) {
  $('pick').hidden = true; $('cam').hidden = true;
  try {
    const fa = await loadModels();
    status('Getting the party faces ready…', null);
    await loadFaces();
    status('Looking for your face…', null);
    let dets = await fa.detectAllFaces(cv, new fa.TinyFaceDetectorOptions({inputSize: 416, scoreThreshold: 0.45})).withFaceLandmarks();
    if (!dets.length) dets = await fa.detectAllFaces(cv, new fa.TinyFaceDetectorOptions({inputSize: 608, scoreThreshold: 0.3})).withFaceLandmarks();
    if (!dets.length) { status('No face found in that photo. Try a brighter, front-facing shot.', null); $('pick').hidden = false; return; }
    let det = dets[0];
    if (dets.length > 1) det = await chooseFace(cv, dets);
    if (!det) { $('pick').hidden = false; $('status').hidden = true; return; }
    status('Comparing with the party photos…', null);
    S.refs.push({d: await embed(cv, det.landmarks.positions), img: faceThumb(cv, det.detection.box)});
    saveRefs();
    match();
    closeDlg();
    setView('me');
    $('gallery').scrollIntoView();
    toast(S.best.size ? `Found you in ${S.best.size} photo${S.best.size === 1 ? '' : 's'}.` : 'No matches yet. Try adding another photo of yourself.');
  } catch (e) {
    console.error(e);
    status('Something went wrong: ' + (e.message || e), null); $('pick').hidden = false;
  }
}
function chooseFace(cv, dets) {
  return new Promise(res => {
    $('status').hidden = true; $('chooser').hidden = false;
    const c = $('chooseCv'); c.width = cv.width; c.height = cv.height;
    const g = c.getContext('2d'); g.drawImage(cv, 0, 0);
    g.lineWidth = Math.max(3, cv.width / 200); g.strokeStyle = '#ffd23f';
    dets.forEach(d => { const b = d.detection.box; g.strokeRect(b.x, b.y, b.width, b.height); });
    c.onclick = e => {
      const r = c.getBoundingClientRect(), x = (e.clientX - r.left) * c.width / r.width, y = (e.clientY - r.top) * c.height / r.height;
      let best = null, bd = Infinity;
      dets.forEach(d => { const b = d.detection.box, cx = b.x + b.width / 2, cy = b.y + b.height / 2, dd = (cx - x) ** 2 + (cy - y) ** 2; if (dd < bd) { bd = dd; best = d; } });
      $('chooser').hidden = true; c.onclick = null; res(best);
    };
    pendingChoose = () => { $('chooser').hidden = true; res(null); };
  });
}
let pendingChoose = null;
function match() {
  S.best.clear();
  if (!S.refs.length || !S.faces) return;
  const th = +$('strict').value;
  const score = refs => {
    const best = new Map();
    for (const f of S.faces) {
      let m = -1;
      for (const r of refs) m = Math.max(m, sim(r, f.d));
      const cur = best.get(f.p);
      if (m >= th && (!cur || m > cur.sim)) best.set(f.p, {sim: m, box: f.box, d: f.d});
    }
    return best;
  };
  // First pass with the selfie(s); then also use the clearest party-photo matches
  // as references, which helps with party lighting and angles.
  const refs = S.refs.map(r => r.d);
  const first = score(refs);
  const seeds = [...first.values()].filter(v => v.sim >= Math.max(th + 0.12, 0.5)).map(v => v.d);
  S.best = seeds.length ? score(refs.concat(seeds)) : first;
  $('refs').innerHTML = S.refs.map(r => `<img src="${r.img}" alt="Your reference photo">`).join('');
}
function saveRefs() {
  try { localStorage.setItem(STORE, JSON.stringify(S.refs.map(r => ({d: Array.from(r.d, v => +v.toFixed(4)), img: r.img})))); } catch {}
}
async function restoreRefs() {
  let saved; try { saved = JSON.parse(localStorage.getItem(STORE) || 'null'); } catch {}
  saved = (saved || []).filter(r => r?.d?.length === 512);
  if (!saved.length) return;
  S.refs = saved.map(r => ({d: new Float32Array(r.d), img: r.img}));
  try { await loadFaces(); match(); renderTabs(); } catch {}
}
function forgetMe() {
  S.refs = []; S.best.clear(); try { localStorage.removeItem(STORE); } catch {}
  setView('all'); toast('Your face data was removed from this device.');
}

/* ---------- dialog + camera ---------- */
let stream = null;
function openDlg() {
  $('dlg').hidden = false; $('pick').hidden = false; $('cam').hidden = true; $('chooser').hidden = true; $('status').hidden = true;
  $('dlgTitle').textContent = S.refs.length ? 'Add another photo of you' : 'Find photos of you';
  $('camBtn').focus();
  loadModels().then(() => { if (!$('dlg').hidden && $('pick').hidden === false) $('status').hidden = true; }).catch(() => {});
}
function closeDlg() {
  stopCam(); $('dlg').hidden = true;
  if (pendingChoose) { pendingChoose(); pendingChoose = null; }
}
function stopCam() { stream?.getTracks().forEach(t => t.stop()); stream = null; }
async function startCam() {
  // Phones: the native camera via the file picker is the most reliable path.
  const coarse = matchMedia('(pointer:coarse)').matches;
  if (coarse || !navigator.mediaDevices?.getUserMedia) { $('camIn').click(); return; }
  try {
    stream = await navigator.mediaDevices.getUserMedia({video: {facingMode: 'user', width: {ideal: 1280}}, audio: false});
    const v = $('video'); v.srcObject = stream; await v.play();
    $('pick').hidden = true; $('cam').hidden = false; $('status').hidden = true; $('snap').focus();
  } catch {
    stopCam(); $('camIn').click();
  }
}

/* ---------- events ---------- */
function bind() {
  $('tabs').addEventListener('click', e => { const b = e.target.closest('.tab'); if (b) setView(b.dataset.v); });
  $('grid').addEventListener('click', e => {
    const dl = e.target.closest('[data-dl]');
    if (dl) { e.stopPropagation(); downloadOne(+dl.dataset.dl); return; }
    const t = e.target.closest('.tile'); if (!t) return;
    if (S.selecting) { const i = +t.dataset.i; S.sel.has(i) ? S.sel.delete(i) : S.sel.add(i); t.classList.toggle('sel'); updateSel(); }
    else openLb(+t.dataset.k);
  });
  $('grid').addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('tile')) { e.preventDefault(); e.target.click(); } });
  $('selectBtn').onclick = () => { S.selecting = !S.selecting; if (!S.selecting) { S.sel.clear(); document.querySelectorAll('.tile.sel').forEach(t => t.classList.remove('sel')); } updateSel(); };
  $('dlSel').onclick = () => save([...S.sel], 'party-photos.zip');
  $('dlMe').onclick = () => save([...S.list], 'photos-of-me.zip');
  $('strict').onchange = () => { match(); renderGrid(); };
  $('addRef').onclick = openDlg;
  $('findBtn').onclick = openDlg;
  $('dlgClose').onclick = closeDlg;
  $('dlg').addEventListener('click', e => { if (e.target === $('dlg')) closeDlg(); });
  $('camBtn').onclick = startCam;
  $('camCancel').onclick = () => { stopCam(); $('cam').hidden = true; $('pick').hidden = false; };
  $('snap').onclick = () => { const cv = toCanvas($('video'), 1280, true); stopCam(); processSelfie(cv); };
  const onFile = async e => {
    const f = e.target.files?.[0]; e.target.value = ''; if (!f) return;
    try { processSelfie(toCanvas(await imageFromFile(f))); } catch (err) { status(err.message, null); }
  };
  $('fileIn').onchange = onFile; $('camIn').onchange = onFile;
  $('lbClose').onclick = closeLb;
  $('lbPrev').onclick = () => stepLb(-1); $('lbNext').onclick = () => stepLb(1);
  $('lbDl').onclick = () => save([S.list[S.lb]]);
  $('lbStage').addEventListener('click', e => { if (e.target === $('lbStage')) closeLb(); });
  let sx = null;
  $('lb').addEventListener('pointerdown', e => { sx = e.clientX; });
  $('lb').addEventListener('pointerup', e => { if (sx != null && Math.abs(e.clientX - sx) > 50) stepLb(e.clientX < sx ? 1 : -1); sx = null; });
  addEventListener('keydown', e => {
    if (!$('lb').hidden) {
      if (e.key === 'ArrowRight') stepLb(1); else if (e.key === 'ArrowLeft') stepLb(-1); else if (e.key === 'Escape') closeLb();
    } else if (!$('dlg').hidden && e.key === 'Escape') closeDlg();
  });
  addEventListener('claude:export', e => e.detail?.setRows?.('#grid', S.list.map((i, k) => ({Photo: k + 1, File: fileName(i)}))));
}

/* ---------- boot ---------- */
async function boot() {
  bind();
  try {
    S.data = await (await fetch('data/photos.json')).json();
  } catch {
    $('stats').textContent = 'Photos could not be loaded.'; return;
  }
  labels(); renderHero(); renderGrid(); updateSel();
  // Forget-me link lives in the me bar
  const f = document.createElement('button'); f.className = 'btn small'; f.textContent = 'Forget my face'; f.onclick = forgetMe;
  $('addRef').after(f);
  await restoreRefs();
  loadFaces().then(renderHero).catch(() => {});
}
boot();
}
