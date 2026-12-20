# Pin Pin's New Year and Birthday Party 2026 — photo gallery

A static website for the party photos. Guests can browse both albums, open any photo full size, download one photo or a zip of several, and find the photos they are in with a selfie or an uploaded photo of their face.

The site lives in `docs/` and is served by GitHub Pages (Settings → Pages → Deploy from a branch → `main` / `/docs`).

## Saving photos

Every Save/Download button gives the full-resolution photo (6240×4160 for most, the camera's own size), with the date taken kept so it sorts correctly in a photo library. The gallery itself shows lighter 2048px copies so it stays fast. The camera files are re-saved at JPEG quality 88 (3–7 MB each instead of 11–17 MB): GitHub Pages caps a site at 1 GB and the untouched files total about 1.7 GB.

- **iPhone / iPad:** "Save to Photos" opens the iOS share sheet with the photos attached; tapping "Save Image" (or "Save N Images") puts them in the camera roll. Big sets go in rounds of 10.
- **Android:** each photo is saved as its own JPEG to Downloads, which Gallery and Google Photos show (Chrome may ask once to allow multiple downloads).
- **Computers:** one photo downloads as a JPEG; several download as a zip (split into zips of 40 photos).

## How face matching works

- Ahead of time, `tools/index-faces.mjs` finds every face in every photo and stores a 512-number ArcFace embedding per face in `docs/data/faces.json` (no images, about 1 MB).
- In the browser, the guest's selfie goes through the same steps (`docs/face-align.js`): face detection and landmarks with face-api, alignment, then ArcFace with ONNX Runtime (WebAssembly). The selfie never leaves the guest's device.
- A photo matches when one of its faces has cosine similarity ≥ 0.40 (Balanced), 0.50 (Strict) or 0.32 (Loose). The clearest matches are then reused as extra references to catch harder angles.
- The guest's face embedding is remembered in their own browser (localStorage) until they press "Forget my face".

## Updating the photos

The scripts need Node 22 and network access to Google Photos.

```bash
cd tools && npm install
```

```bash
NODE_USE_ENV_PROXY=1 node fetch-album.mjs   # downloads the original camera files of the albums in albums.json into tools/raw/
```

```bash
node build-photos.mjs   # makes docs/photos/{orig,full,thumb} and docs/data/photos.json (refuses photos with GPS location)
```

```bash
node index-faces.mjs    # writes docs/data/faces.json
```

```bash
node serve.mjs 8080     # preview at http://localhost:8080
```

Title, subtitle, album names and the three cover photos (`hero`, photo numbers counted from 0) are set in `tools/albums.json`.

## Credits and licences

- Face detection and landmarks: [@vladmandic/face-api](https://github.com/vladmandic/face-api) (MIT)
- Face recognition: ArcFace MobileFaceNet `w600k_mbf` from [InsightFace](https://github.com/deepinsight/insightface) buffalo_s. The InsightFace pretrained models are for non-commercial research use only.
- Runtime: [ONNX Runtime Web](https://onnxruntime.ai) (MIT), zips: [JSZip](https://stuk.github.io/jszip/) (MIT)
