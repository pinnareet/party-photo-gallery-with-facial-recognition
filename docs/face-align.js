/* Face alignment + embedding prep shared by the website and tools/index-faces.mjs,
   so a selfie and the party photos go through exactly the same steps.
   Takes 68 face landmarks (face-api), picks the 5 ArcFace points (eye centres,
   nose tip, mouth corners), warps the face onto ArcFace's 112x112 template and
   returns the network input (RGB, NCHW, scaled to -1..1). */
(function (root) {
  const TEMPLATE = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];
  const SIZE = 112;

  function five(pts) { // pts: [{x,y}] x68 in image pixels
    const mean = (a, b) => { let x = 0, y = 0; for (let i = a; i <= b; i++) { x += pts[i].x; y += pts[i].y; } const n = b - a + 1; return [x / n, y / n]; };
    return [mean(36, 41), mean(42, 47), [pts[30].x, pts[30].y], [pts[48].x, pts[48].y], [pts[54].x, pts[54].y]];
  }

  // Least-squares similarity transform mapping template points -> image points:
  // X = a*u - b*v + tx ; Y = b*u + a*v + ty
  function similarity(src, dst) {
    const A = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]], B = [0, 0, 0, 0];
    const add = (row, val) => { for (let i = 0; i < 4; i++) { B[i] += row[i] * val; for (let j = 0; j < 4; j++) A[i][j] += row[i] * row[j]; } };
    for (let k = 0; k < src.length; k++) {
      const [u, v] = src[k], [X, Y] = dst[k];
      add([u, -v, 1, 0], X); add([v, u, 0, 1], Y);
    }
    // Gaussian elimination
    for (let i = 0; i < 4; i++) {
      let p = i; for (let r = i + 1; r < 4; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
      [A[i], A[p]] = [A[p], A[i]]; [B[i], B[p]] = [B[p], B[i]];
      for (let r = 0; r < 4; r++) if (r !== i) { const f = A[r][i] / A[i][i]; for (let c = i; c < 4; c++) A[r][c] -= f * A[i][c]; B[r] -= f * B[i]; }
    }
    return B.map((b, i) => b / A[i][i]); // [a, b, tx, ty]
  }

  // rgba: Uint8(Clamped)Array of width*height*4 (or *3 when channels=3)
  function alignInput(rgba, width, height, landmarks68, channels = 4) {
    const [a, b, tx, ty] = similarity(TEMPLATE, five(landmarks68));
    const out = new Float32Array(3 * SIZE * SIZE), plane = SIZE * SIZE;
    const px = (x, y, c) => rgba[(y * width + x) * channels + c];
    for (let v = 0; v < SIZE; v++) for (let u = 0; u < SIZE; u++) {
      const X = a * u - b * v + tx, Y = b * u + a * v + ty;
      const x0 = Math.floor(X), y0 = Math.floor(Y), fx = X - x0, fy = Y - y0;
      const o = v * SIZE + u;
      for (let c = 0; c < 3; c++) {
        let s = 0;
        if (x0 >= 0 && y0 >= 0 && x0 + 1 < width && y0 + 1 < height) {
          s = px(x0, y0, c) * (1 - fx) * (1 - fy) + px(x0 + 1, y0, c) * fx * (1 - fy) + px(x0, y0 + 1, c) * (1 - fx) * fy + px(x0 + 1, y0 + 1, c) * fx * fy;
        }
        out[c * plane + o] = (s - 127.5) / 127.5;
      }
    }
    return out;
  }

  function normalize(v) {
    let n = 0; for (let i = 0; i < v.length; i++) n += v[i] * v[i];
    n = Math.sqrt(n) || 1; const o = new Float32Array(v.length);
    for (let i = 0; i < v.length; i++) o[i] = v[i] / n; return o;
  }

  const api = {alignInput, normalize, SIZE};
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.FaceAlign = api;
})(typeof self !== 'undefined' ? self : globalThis);
