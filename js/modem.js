// Modem : transforme des octets en sons (OFDM) et inversement

const FS = 48000,
  NF = 1024,
  CP = 512,
  SL = NF + CP,
  CH = 2048,
  HEAD = 2560;
const MODES = {
  s: { lo: 32, C: 96, P: 64 },
  r: { lo: 32, C: 256, P: 512, cp: 256, k: 2 / 3 },
  t: { lo: 32, C: 320, P: 1024, cp: 128, k: 2 / 3 },
  u: { lo: 384, C: 64, P: 128, k: 2 / 3, cut: 17500 },
};
const KEEP = [1, 1, 0, 1, 1, 0], // poinçonnage : taux 3/4
  cpl = (m) => m.cp || CP,
  slen = (m) => NF + cpl(m);
function fft(re, im, inv) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let b = n >> 1;
    for (; j & b; b >>= 1) j ^= b;
    j |= b;
    if (i < j) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let l = 2; l <= n; l *= 2) {
    const a = ((inv ? 2 : -2) * Math.PI) / l,
      wr = Math.cos(a),
      wi = Math.sin(a);
    for (let i = 0; i < n; i += l) {
      let cr = 1,
        ci = 0;
      for (let k = i, m = i + l / 2; m < i + l; k++, m++) {
        const xr = re[m] * cr - im[m] * ci,
          xi = re[m] * ci + im[m] * cr;
        re[m] = re[k] - xr;
        im[m] = im[k] - xi;
        re[k] += xr;
        im[k] += xi;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
}
// code convolutif K=7, taux 1/2, décodage de Viterbi souple
const par = (x) => {
  x ^= x >> 4;
  x ^= x >> 2;
  x ^= x >> 1;
  return x & 1;
};
function encode(bits) {
  let s = 0;
  const o = [];
  for (const b of [...bits, 0, 0, 0, 0, 0, 0]) {
    s = ((s << 1) | b) & 127;
    o.push(par(s & 121), par(s & 91));
  }
  return o;
}
function viterbi(l) {
  const n = l.length / 2,
    back = [];
  let pm = new Float64Array(64).fill(-1e30);
  pm[0] = 0;
  for (let t = 0; t < n; t++) {
    const nm = new Float64Array(64).fill(-1e30),
      bp = new Uint8Array(64);
    for (let s = 0; s < 64; s++)
      for (let b = 0; b < 2; b++) {
        const r = (s << 1) | b,
          q = r & 63,
          v =
            pm[s] +
            (par(r & 121) ? -l[2 * t] : l[2 * t]) +
            (par(r & 91) ? -l[2 * t + 1] : l[2 * t + 1]);
        if (v > nm[q]) {
          nm[q] = v;
          bp[q] = s;
        }
      }
    pm = nm;
    back.push(bp);
  }
  let s = 0;
  const bits = [];
  for (let t = n - 1; t >= 0; t--) {
    bits[t] = s & 1;
    s = back[t][s];
  }
  return bits.slice(0, -6);
}
const SCR = (() => {
  let x = 12345;
  return Array.from({ length: 16000 }, () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return x & 1;
  });
})();
const nsym = (m) => Math.ceil((((m.P + 14) * 8 + 6) * (m.k || 1)) / m.C),
  pktLen = (m) => HEAD + (nsym(m) + 1) * slen(m);
function chirp(m) {
  const f0 = (m.lo * FS) / NF,
    f1 = ((m.lo + m.C) * FS) / NF,
    T = CH / FS;
  return Float32Array.from({ length: CH }, (_, i) => {
    const t = i / FS;
    return (
      0.6 *
      Math.min(1, i / 96, (CH - i) / 96) *
      Math.sin(2 * Math.PI * (f0 * t + ((f1 - f0) * t * t) / (2 * T)))
    );
  });
}
function modulate(by, m) {
  const ns = nsym(m),
    nb = ns * 2 * m.C,
    bits = [];
  for (const b of by) for (let i = 7; i >= 0; i--) bits.push((b >> i) & 1);
  const code = encode(bits).filter((_, i) => !m.k || KEEP[i % 6]),
    air = new Uint8Array(nb);
  for (let j = 0; j < nb; j++) air[(j * 389) % nb] = (code[j] || 0) ^ SCR[j];
  const out = new Float32Array(pktLen(m)),
    re = new Float64Array(NF),
    im = new Float64Array(NF),
    ph = Array.from({ length: m.C }, (_, k) => (Math.PI * k * k) / m.C),
    g = 0.22 / Math.sqrt(m.C / 2);
  out.set(chirp(m));
  for (let s = 0; s <= ns; s++) {
    re.fill(0);
    im.fill(0);
    for (let k = 0; k < m.C; k++) {
      if (s) {
        const j = ((s - 1) * m.C + k) * 2;
        ph[k] += Math.atan2(air[j + 1] ? -1 : 1, air[j] ? -1 : 1);
      }
      re[m.lo + k] = Math.cos(ph[k]);
      im[m.lo + k] = Math.sin(ph[k]);
    }
    fft(re, im, true);
    for (let n = 0; n < slen(m); n++)
      out[HEAD + s * slen(m) + n] = Math.max(-0.9, Math.min(0.9, re[(n + NF - cpl(m)) % NF] * g));
  }
  if (m.cut) highpass(out, m.cut);
  return out;
}
// supprime tout ce qui est audible dans le signal émis (claquements compris)
function highpass(o, f) {
  const N = 32768,
    re = new Float64Array(N),
    im = new Float64Array(N);
  re.set(o);
  fft(re, im);
  const k0 = Math.ceil((f * N) / FS);
  for (let k = 0; k < N; k++) if (k < k0 || k > N - k0) re[k] = im[k] = 0;
  fft(re, im, true);
  for (let n = 0; n < o.length; n++)
    o[n] =
      (re[n] / N) *
      (0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, n / 96, (o.length - 1 - n) / 96)));
}
function demodulate(x, noise, m, h, careful) {
  const Q = Math.PI / 2;
  let first = h * Q;
  const ns = nsym(m),
    nb = ns * 2 * m.C,
    llr = new Float64Array(nb),
    x1 = new Float64Array(ns * m.C),
    y1 = new Float64Array(ns * m.C);
  let pr, pi;
  for (let s = 0; s <= ns; s++) {
    const re = new Float64Array(NF),
      im = new Float64Array(NF),
      at = HEAD + s * slen(m) + cpl(m) - Math.min(96, cpl(m) / 4);
    for (let n = 0; n < NF; n++) re[n] = x[at + n];
    fft(re, im);
    const R = re.slice(m.lo, m.lo + m.C),
      I = im.slice(m.lo, m.lo + m.C);
    if (s) {
      const D = [];
      for (let k = 0; k < m.C; k++)
        D.push(R[k] * pr[k] + I[k] * pi[k], I[k] * pr[k] - R[k] * pi[k]);
      // h nul : rotation commune (immobile) ; sinon suivi par groupes de porteuses (en mouvement)
      const G = h == null ? m.C : 32;
      let last = first;
      for (let g = 0; g < m.C; g += G) {
        const end = Math.min(g + G, m.C);
        let a = 0,
          b = 0;
        for (let k = g; k < end; k++) {
          const dr = D[2 * k],
            di = D[2 * k + 1],
            n = Math.hypot(dr, di) || 1e-12,
            c = dr / n,
            d = di / n,
            c2 = c * c - d * d,
            s2 = 2 * c * d;
          a -= n * (c2 * c2 - s2 * s2);
          b -= n * 2 * c2 * s2;
        }
        let t = Math.atan2(b, a) / 4;
        if (h != null) {
          t += Math.round((last - t) / Q) * Q;
          last = t;
          if (!g) first = t;
        }
        const ct = Math.cos(t),
          st = Math.sin(t);
        for (let k = g; k < end; k++) {
          const j = (s - 1) * m.C + k;
          x1[j] = D[2 * k] * ct + D[2 * k + 1] * st;
          y1[j] = D[2 * k + 1] * ct - D[2 * k] * st;
          llr[2 * j] = x1[j] / noise[k];
          llr[2 * j + 1] = y1[j] / noise[k];
        }
      }
    }
    pr = R;
    pi = I;
  }
  if (careful) weigh(x1, y1, noise, m.C, ns, llr);
  const soft = new Float64Array(2 * ((m.P + 14) * 8 + 6));
  for (let j = 0, a = 0; j < soft.length; j++)
    if (!m.k || KEEP[j % 6]) {
      soft[j] = llr[(a * 389) % nb] * (SCR[a] ? -1 : 1);
      a++;
    }
  return soft;
}
function toBytes(soft, m) {
  const by = new Uint8Array(m.P + 14);
  viterbi(soft).forEach((b, i) => (by[i >> 3] |= b << (7 - (i & 7))));
  return by;
}
// Confiance accordée à chaque bit : faible pour les symboles et les fréquences
// brouillés par un bruit passager (voix, porte, vaisselle).
function weigh(x, y, noise, C, ns, llr) {
  const size = x.map((v, j) => Math.hypot(v, y[j]) || 1e-12),
    symbol = new Float64Array(ns).fill(0.02),
    carrier = new Float64Array(C).fill(0.02);
  size.forEach((v, j) => {
    const off = 1 - (Math.abs(x[j]) + Math.abs(y[j])) / v / Math.SQRT2;
    symbol[(j / C) | 0] += off / C;
    carrier[j % C] += off / ns;
  });
  const gain = Array.from({ length: C }, (_, k) =>
    Array.from({ length: ns }, (_, s) => size[s * C + k]).sort((a, b) => a - b)[ns >> 1],
  );
  size.forEach((v, j) => {
    const k = j % C,
      w = gain[k] / noise[k] / symbol[(j / C) | 0] / carrier[k] / v;
    llr[2 * j] = x[j] * w;
    llr[2 * j + 1] = y[j] * w;
  });
}
// synchronisation : corrélation avec le balayage de début de paquet
const spectrum = (w) => {
  const r = Float64Array.from(w),
    i = new Float64Array(w.length);
  fft(r, i);
  return [r, i];
};
const band = (r, i, m) => {
  for (let k = 0; k < 8192; k++)
    if (k < 8 * m.lo - 16 || k > 8 * (m.lo + m.C) + 16) r[k] = i[k] = 0;
};
function makeRef(m) {
  const w = new Float64Array(8192);
  w.set(chirp(m));
  const [re, im] = spectrum(w);
  band(re, im, m);
  let E = 0;
  for (let k = 0; k < 8192; k++) E += re[k] ** 2 + im[k] ** 2;
  return { re, im, E: E / 8192 };
}
function findChirp(Xr, Xi, m, ref) {
  const N = 8192,
    r = Float64Array.from(Xr),
    i = Float64Array.from(Xi),
    cr = new Float64Array(N),
    ci = new Float64Array(N);
  band(r, i, m);
  for (let k = 0; k < N; k++) {
    cr[k] = r[k] * ref.re[k] + i[k] * ref.im[k];
    ci[k] = i[k] * ref.re[k] - r[k] * ref.im[k];
  }
  fft(r, i, true);
  fft(cr, ci, true);
  const p = (n) => (r[n] * r[n] + i[n] * i[n]) / (N * N);
  let E = 0,
    best = -1,
    top = 0.35;
  for (let n = 0; n < CH; n++) E += p(n);
  for (let l = 0; l < 4096; l++) {
    const q = Math.hypot(cr[l], ci[l]) / N / Math.sqrt(E * ref.E + 1e-20);
    if (q > top) {
      top = q;
      best = l;
    }
    E += p(l + CH) - p(l);
  }
  return best;
}
// compense le déplacement des appareils (effet Doppler) en rééchantillonnant le paquet
const stretch = (x, k) =>
  Float32Array.from(x, (_, n) => {
    const q = n * k,
      i = Math.floor(q);
    let y = 0;
    for (let j = i - 11; j <= i + 12; j++) {
      const d = q - j;
      y +=
        (x[j] || 0) *
        (d ? Math.sin(Math.PI * d) / (Math.PI * d) : 1) *
        (0.5 + 0.5 * Math.cos((Math.PI * d) / 12));
    }
    return y;
  });
// Décodage d’origine d’abord ; les secours pour le bruit ne servent que s’il échoue.
function receive(x, noise, m, ok, memory = []) {
  const attempt = (soft) => {
    const by = toBytes(soft, m);
    return ok(by) ? by : null;
  };
  let by = attempt(demodulate(x, noise, m, null));
  if (by) return by;
  const soft = demodulate(x, noise, m, null, true);
  if ((by = attempt(soft) || combine(soft, memory, attempt))) return by;
  // appareils en mouvement
  for (const v of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6]) {
    const y = v ? stretch(x, 1 + v * 0.0003) : x;
    if ((by = attempt(demodulate(y, noise, m, v ? null : 0)))) return by;
  }
  return null;
}
// Deux copies abîmées d’un même bloc se complètent, car leurs bruits diffèrent :
// on les additionne avant de décoder.
function combine(soft, memory, attempt) {
  const size = soft.reduce((a, v) => a + Math.abs(v), 0) / soft.length || 1,
    copy = soft.map((v) => v / size);
  let best = -1,
    top = 0.12;
  memory.forEach((old, i) => {
    let same = 0;
    for (let j = 0; j < copy.length; j++) same += copy[j] > 0 === old[j] > 0 ? 1 : -1;
    if (same / copy.length > top) {
      top = same / copy.length;
      best = i;
    }
  });
  if (best < 0) {
    memory.push(copy);
    if (memory.length > 64) memory.shift();
    return null;
  }
  const sum = memory[best].map((v, j) => v + copy[j]),
    by = attempt(sum);
  if (by) memory.splice(best, 1);
  else memory[best] = sum;
  return by;
}
