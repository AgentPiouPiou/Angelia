// Compression des textes, fichiers et images

// compression sans perte : prédit chaque bit d’après les 0 à 4 octets précédents
function cm(input, len) {
  // tables arrondies en entiers : mêmes calculs sur tous les appareils
  const ST = Int16Array.from({ length: 4096 }, (_, i) =>
      Math.round(256 * Math.log((i + 0.5) / (4095.5 - i))),
    ),
    SQ = Uint16Array.from({ length: 4096 }, (_, i) =>
      Math.round(65536 / (1 + Math.exp((2048 - i) / 256))),
    );
  const P = new Uint16Array(6 << 18).fill(32768),
    C = new Uint8Array(6 << 18),
    W = new Float64Array(56).fill(0.25),
    S = [0, 0, 0, 0, 0, 0, 0.5],
    ix = [],
    un = len != null,
    out = [];
  let c4 = 0,
    word = 0,
    x1 = 0,
    x2 = 0xffffffff,
    x = 0,
    pos = 0;
  const get = () => (pos < input.length ? input[pos++] : 255);
  if (un) for (let i = 0; i < 4; i++) x = (x * 256 + get()) >>> 0;
  for (let k = 0, n = un ? len : input.length; k < n; k++) {
    let node = 1;
    for (let b = 7; b >= 0; b--) {
      let dot = 0;
      for (let o = 0; o < 6; o++) {
        const i = (ix[o] =
          (o << 18) |
          (Math.imul(
            Math.imul(o < 4 ? c4 & ((1 << (8 * o)) - 1) : o < 5 ? c4 : word, 0x2f0b3a49) +
              node,
            0x9e3779b1,
          ) >>>
            14));
        S[o] = ST[P[i] >>> 4] / 256;
      }
      for (let j = 0; j < 7; j++) dot += W[b * 7 + j] * S[j];
      const q = SQ[Math.max(0, Math.min(4095, Math.floor(dot * 256) + 2048))],
        mid = x1 + Math.floor(((x2 - x1) * q) / 65536),
        bit = un ? +(x <= mid) : (input[k] >> b) & 1;
      if (bit) x2 = mid;
      else x1 = mid + 1;
      for (let j = 0; j < 7; j++) W[b * 7 + j] += 0.02 * (bit - q / 65536) * S[j];
      for (const i of ix) {
        P[i] += ((bit ? 65535 : 0) - P[i]) / (C[i] + 1.3);
        if (C[i] < 30) C[i]++;
      }
      while (!((x1 ^ x2) & 0xff000000)) {
        if (un) x = ((x << 8) | get()) >>> 0;
        else out.push(x2 >>> 24);
        x1 = (x1 << 8) >>> 0;
        x2 = ((x2 << 8) | 255) >>> 0;
      }
      node = (node << 1) | bit;
    }
    const c = node & 255;
    if (un) out.push(c);
    c4 = ((c4 << 8) | c) >>> 0;
    word =
      c > 127 || ((c | 32) > 96 && (c | 32) < 123)
        ? Math.imul(word + c + 1, 0x2c9277b5)
        : 0;
  }
  if (!un) out.push(x1 >>> 24);
  return Uint8Array.from(out);
}
// dessins et logos : regroupe les couleurs proches ; null pour une photo
function palette({ data: d, width: w, height: h }) {
  const seen = new Map();
  for (let i = 0; i < d.length; i += 4) {
    const k = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4),
      e = seen.get(k) || [0, 0, 0, 0];
    e[0] += d[i];
    e[1] += d[i + 1];
    e[2] += d[i + 2];
    e[3]++;
    seen.set(k, e);
  }
  const far = (p, r, g, b) =>
      Math.abs(p[0] - r) + Math.abs(p[1] - g) + Math.abs(p[2] - b),
    pal = [];
  for (const [r, g, b, n] of [...seen.values()].sort((a, b) => b[3] - a[3])) {
    const c = [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
    if (pal.length < 32 && pal.every((p) => far(p, ...c) > 48)) pal.push(c);
  }
  const out = new Uint8Array(5 + 3 * pal.length + w * h);
  out.set([w >> 8, w & 255, h >> 8, h & 255, pal.length]);
  pal.forEach((p, j) => out.set(p, 5 + 3 * j));
  let lost = 0;
  for (let i = 0, n = 5 + 3 * pal.length; i < d.length; i += 4, n++) {
    let best = 0,
      m = 1e9;
    pal.forEach((p, j) => {
      const x = far(p, d[i], d[i + 1], d[i + 2]);
      if (x < m) {
        m = x;
        best = j;
      }
    });
    out[n] = best;
    if (m > 24) lost++;
  }
  return lost < w * h * 0.02 ? out : null;
}
// Sans perte : chaque couleur est notée comme un écart (+x / -x) avec ses voisines.
// Les couleurs identiques donnent des zéros, que la compression regroupe.
const predict = (p, x, y, w) => {
  const i = y * w + x;
  if (!y) return x ? p[i - 1] : 128;
  if (!x) return p[i - w];
  const a = p[i - 1],
    b = p[i - w],
    c = p[i - w - 1];
  return c >= Math.max(a, b)
    ? Math.min(a, b)
    : c <= Math.min(a, b)
      ? Math.max(a, b)
      : a + b - c;
};
function packPixels({ data, width, height }) {
  const size = width * height,
    green = new Uint8Array(size),
    red = new Uint8Array(size),
    blue = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    green[i] = data[4 * i + 1];
    red[i] = data[4 * i] - green[i] + 128;
    blue[i] = data[4 * i + 2] - green[i] + 128;
  }
  const out = new Uint8Array(4 + 3 * size);
  out.set([width >> 8, width & 255, height >> 8, height & 255]);
  [green, red, blue].forEach((plane, n) => {
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        out[4 + n * size + y * width + x] =
          plane[y * width + x] - predict(plane, x, y, width);
  });
  return out;
}
function unpackPixels(bytes) {
  const width = (bytes[0] << 8) | bytes[1],
    height = (bytes[2] << 8) | bytes[3],
    size = width * height;
  const [green, red, blue] = [0, 1, 2].map((n) => {
    const plane = new Uint8Array(size);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        plane[y * width + x] =
          bytes[4 + n * size + y * width + x] + predict(plane, x, y, width);
    return plane;
  });
  const data = new Uint8ClampedArray(4 * size);
  for (let i = 0; i < size; i++)
    data.set(
      [(red[i] + green[i] - 128) & 255, green[i], (blue[i] + green[i] - 128) & 255, 255],
      4 * i,
    );
  return { data, width, height };
}
const toPng = async ({ data, width, height }) => {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  c.getContext("2d").putImageData(new ImageData(data, width, height), 0, 0);
  return new Uint8Array(await (await new Promise((r) => c.toBlob(r))).arrayBuffer());
};
const load = (f) =>
  createImageBitmap(f).catch(async () => {
    const im = new Image();
    im.src = URL.createObjectURL(f);
    await im.decode();
    return im;
  });
