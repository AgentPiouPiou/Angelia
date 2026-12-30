// Texte en FSK, PDF en OFDM, image et vidéo en SSTV
const M = MODES.s, BIT = 960, HOP = 96, PX = 24, SYNC = 240;
let ctx, src, rx, anim, loop, received;
const type = () => $("type").value;
const say = (id, t) => ($(id).textContent = t);
const join = (parts) => {
  const o = new Float32Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) { o.set(p, at); at += p.length; }
  return o;
};

/* ---------- Émission ---------- */
function tones(list) { // [fréquence, nombre d'échantillons]
  const o = new Float32Array(list.reduce((a, t) => a + t[1], 0));
  let p = 0, i = 0;
  for (const [f, n] of list)
    for (let k = 0; k < n; k++) { p += (2 * Math.PI * f) / FS; o[i++] = 0.6 * Math.sin(p); }
  return o;
}
function fsk(text) { // 400 Hz = 0, 1000 Hz = 1
  const l = [[1000, FS / 2]];
  for (const b of enc(text)) {
    l.push([400, BIT]);
    for (let i = 0; i < 8; i++) l.push([(b >> i) & 1 ? 1000 : 400, BIT]);
    l.push([1000, 2 * BIT]);
  }
  l.push([1000, FS / 4]);
  return tones(l);
}
async function ofdm(file) {
  const z = await pipe(file, new CompressionStream("deflate-raw"));
  if (z.length > 2e5) throw new Error("Fichier trop lourd (200 Ko maximum après compression).");
  const name = enc(file.name).slice(0, 100), data = new Uint8Array(1 + name.length + z.length);
  data.set([name.length, ...name]);
  data.set(z, 1 + name.length);
  const total = Math.ceil(data.length / M.P), id = crc(data), parts = [];
  for (let i = 0; i < total; i++) {
    const by = new Uint8Array(M.P + 14), d = new DataView(by.buffer),
      part = data.subarray(i * M.P, (i + 1) * M.P);
    d.setUint16(0, id); d.setUint32(2, i); d.setUint32(6, total); d.setUint16(10, part.length);
    by.set(part, 12);
    d.setUint16(M.P + 12, crc(by.subarray(0, M.P + 12)));
    parts.push(modulate(by, M));
  }
  const all = $("noisy").checked ? [...parts, ...parts, ...parts] : parts;
  return join([...all, new Float32Array(FS / 2)]);
}
function pixels(el, w, h) {
  const c = document.createElement("canvas"), ew = el.videoWidth || el.width, eh = el.videoHeight || el.height,
    k = Math.min(w / ew, h / eh);
  c.width = w; c.height = h;
  const g = c.getContext("2d");
  g.fillRect(0, 0, w, h);
  g.drawImage(el, (w - ew * k) / 2, (h - eh * k) / 2, ew * k, eh * k);
  return g.getImageData(0, 0, w, h);
}
// 1500 Hz = noir, 2300 Hz = blanc ; la durée du signal de départ indique image ou vidéo
function sstv({ width: w, height: h, data: d }, lead) {
  const l = [[1900, 9600], [1200, lead]];
  for (let y = 0; y < h; y++) {
    l.push([1200, SYNC]);
    for (let c = 0; c < 3; c++)
      for (let x = 0; x < w; x++) l.push([1500 + (d[4 * (y * w + x) + c] * 800) / 255, PX]);
  }
  return tones(l);
}
async function video(file) {
  const v = document.createElement("video");
  v.muted = v.playsInline = true;
  v.preload = "auto";
  v.src = URL.createObjectURL(file);
  await new Promise((ok, ko) => { v.onloadeddata = ok; v.onerror = ko; v.load(); });
  const fps = +$("fps").value, n = Math.min(8, Math.max(1, Math.floor(v.duration * fps))), parts = [];
  for (let i = 0; i < n; i++) {
    await new Promise((ok) => { v.onseeked = ok; v.currentTime = i / fps + 0.01; });
    parts.push(sstv(pixels(v, 80, 60), 2880));
  }
  return join(parts);
}
function stopTx() {
  if (src) { src.onended = null; src.stop(); src = null; }
  cancelAnimationFrame(anim);
  bar("pTx", 0);
  light(() => 0);
}
function play(o) {
  const b = ctx.createBuffer(1, o.length, FS);
  b.getChannelData(0).set(o);
  src = ctx.createBufferSource();
  src.buffer = b;
  src.connect(ctx.destination);
  src.onended = () => { stopTx(); bar("pTx", 1); say("sTx", "Envoi terminé."); };
  const t0 = ctx.currentTime;
  src.start();
  const tick = () => {
    const t = ctx.currentTime - t0, at = Math.floor(t * FS);
    bar("pTx", t / b.duration);
    say("sTx", `Émission, temps restant ${fmt(Math.max(0, b.duration - t))}.`);
    light((j) => Math.abs(o[at + j * 8] || 0));
    anim = requestAnimationFrame(tick);
  };
  tick();
}

/* ---------- Réception ---------- */
function fskRx() {
  const s = [], v = [], bytes = [];
  let cal = 0, noise = 0;
  const power = (at, f) => {
    let re = 0, im = 0;
    for (let k = 0; k < 480; k++) {
      const a = (2 * Math.PI * f * k) / FS;
      re += s[at + k] * Math.cos(a); im += s[at + k] * Math.sin(a);
    }
    return Math.hypot(re, im) / 240;
  };
  return (x) => {
    s.push(...x);
    let at = 0;
    for (; at + 480 <= s.length; at += HOP) {
      const a = power(at, 400), b = power(at, 1000), top = Math.max(a, b);
      if (cal < 1000) { // 2 secondes de bruit ambiant
        noise += top;
        if (++cal === 1000) { noise = Math.max(0.004, noise / 250); say("sRx", "J’écoute."); }
        continue;
      }
      v.push(top < noise ? -1 : b > a ? 1 : 0);
    }
    s.splice(0, at);
    let i = 1;
    while (i + 96 < v.length) {
      if (v[i - 1] === 1 && v[i] === 0 && v[i + 5] === 0 && v[i + 95] === 1) {
        let c = 0;
        for (let k = 0; k < 8; k++) if (v[i + 15 + 10 * k] === 1) c |= 1 << k;
        bytes.push(c);
        $("output").value = dec(bytes);
        i += 92;
      } else i++;
    }
    v.splice(0, i - 1);
  };
}
function ofdmRx() {
  const ref = makeRef(M), L = pktLen(M), noise = new Float64Array(M.C), got = new Map(), memory = [], s = [];
  let cal = 0, hit = -1, id;
  const packet = async (x) => {
    const by = receive(x, noise, M, (c) => {
      const d = new DataView(c.buffer);
      return crc(c.subarray(0, M.P + 12)) === d.getUint16(M.P + 12) &&
        d.getUint32(2) < d.getUint32(6) && d.getUint16(10) <= M.P;
    }, memory);
    if (!by) return;
    const d = new DataView(by.buffer), total = d.getUint32(6);
    if (d.getUint16(0) !== id) { id = d.getUint16(0); got.clear(); }
    got.set(d.getUint32(2), Array.from(by.subarray(12, 12 + d.getUint16(10))));
    bar("pRx", got.size / total);
    say("sRx", `${got.size} blocs reçus sur ${total}.`);
    if (got.size < total) return;
    const all = Uint8Array.from(Array.from({ length: total }, (_, i) => got.get(i)).flat());
    closeRx();
    if (crc(all) !== id) return say("sRx", "Vérification échouée, relancez.");
    const n = all[0], name = dec(all.slice(1, 1 + n)),
      out = await pipe(all.slice(1 + n), new DecompressionStream("deflate-raw")),
      a = $("save");
    received = { filename: name, data: new Blob([out], { type: /\.pdf$/i.test(name) ? "application/pdf" : "application/octet-stream" }) };
    a.textContent = "Enregistrer " + name;
    a.hidden = false;
    say("sRx", "Reçu et vérifié.");
  };
  return (x) => {
    s.push(...x);
    for (;;) {
      if (hit >= 0) {
        if (s.length < hit + L) return;
        const block = Float32Array.from(s.slice(hit, hit + L));
        s.splice(0, hit + L - 512);
        hit = -1;
        packet(block);
        continue;
      }
      if (s.length < 8192) return;
      const [r, i] = spectrum(s.slice(0, 8192));
      if (cal < 23) {
        for (let k = 0; k < M.C; k++) noise[k] += r[8 * (M.lo + k)] ** 2 + i[8 * (M.lo + k)] ** 2;
        if (++cal === 23) {
          const av = noise.reduce((a, v) => a + v) / M.C;
          noise.forEach((v, k) => (noise[k] = v + av + 1e-9));
          say("sRx", "J’écoute.");
        }
      } else hit = findChirp(r, i, M, ref);
      if (hit < 0) s.splice(0, 4096);
    }
  };
}
function sstvRx() {
  const ma = () => {
    const r = new Float64Array(14);
    let sum = 0, i = 0;
    return (v) => { sum += v - r[i]; r[i] = v; i = (i + 1) % 14; return sum / 14; };
  };
  const i1 = ma(), i2 = ma(), q1 = ma(), q2 = ma(), tv = $("tv"), g = tv.getContext("2d"), frames = [];
  let n = 0, pr = 0, pi = 0, cal = 0, gate = 0, run = 0, img = null, q = [], shown = 0;
  clearInterval(loop);
  const draw = () => {
    const { w, h, y } = img, L = SYNC + 3 * w * PX;
    let t = 100;
    if (y) // recalage sur la synchro de ligne
      for (let i = 4; i < 196; i++)
        if (q[i - 1] < 1350 && q[i] >= 1350) { t = i; break; }
    const row = g.createImageData(w, 1);
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) {
        const at = t + (c * w + x) * PX;
        let f = 0;
        for (let k = 4; k < 20; k++) f += q[at + k];
        row.data[4 * x + c] = ((f / 16 - 1500) * 255) / 800;
      }
      row.data[4 * x + 3] = 255;
    }
    g.putImageData(row, 0, y);
    q.splice(0, t + L - 100);
    bar("pRx", ++img.y / h);
    if (img.y < h) return;
    if (w === 80) {
      frames.push(g.getImageData(0, 0, w, h));
      const c = $("replay");
      c.hidden = false;
      clearInterval(loop);
      loop = setInterval(() => c.getContext("2d").putImageData(frames[shown++ % frames.length], 0, 0), 500);
      say("sRx", `${frames.length} images de la vidéo reçues.`);
    } else say("sRx", "Image reçue.");
    img = null;
    q = [];
  };
  return (x) => {
    for (const v of x) {
      const a = (2 * Math.PI * 1900 * (n++ % 480)) / FS,
        re = i2(i1(v * Math.cos(a))), im = q2(q1(-v * Math.sin(a))), amp = Math.hypot(re, im);
      const f = amp > gate ? 1900 + (Math.atan2(im * pr - re * pi, re * pr + im * pi) * FS) / (2 * Math.PI) : 1900;
      pr = re; pi = im;
      if (cal < 2 * FS) {
        gate += amp;
        if (++cal === 2 * FS) { gate = Math.max(0.002, (3 * gate) / cal); say("sRx", "J’écoute."); }
      } else if (img) {
        q.push(f);
        if (q.length > SYNC + 3 * img.w * PX + 200) draw();
      } else if (f < 1350) run++;
      else {
        if (run > 960) {
          const small = run > 2400;
          img = { w: small ? 80 : 160, h: small ? 60 : 120, y: 0 };
          tv.width = img.w; tv.height = img.h;
          q = [...Array(100).fill(1200), f];
          say("sRx", "Réception de l’image…");
        }
        run = 0;
      }
    }
  };
}
function closeRx() {
  if (!rx) return;
  rx.node.onaudioprocess = null;
  rx.source.disconnect();
  rx.stream.getTracks().forEach((t) => t.stop());
  rx.ac.close();
  rx = null;
}

/* ---------- Interface ---------- */
function ui() {
  const t = type(), r = location.hash === "#recepteur", sstvMode = t === "image" || t === "video";
  stopTx(); closeRx(); clearInterval(loop); bar("pRx", 0); say("sRx", ""); say("sTx", "");
  $("emetteur").hidden = r;
  $("recepteur").hidden = !r;
  $("input").hidden = $("output").hidden = t !== "texte";
  $("fileL").hidden = t === "texte";
  $("file").accept = { pdf: ".pdf", image: "image/*", video: "video/*" }[t] || "";
  $("noisyL").hidden = t !== "pdf";
  $("fpsL").hidden = t !== "video";
  $("tv").hidden = !sstvMode;
  $("replay").hidden = $("save").hidden = true;
  document.querySelectorAll("nav a").forEach((a) =>
    a.hash === (r ? "#recepteur" : "#emetteur") ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
}
$("type").onchange = () => { $("file").value = ""; try { localStorage.setItem("type", type()); } catch (e) {} ui(); };
try { $("type").value = localStorage.getItem("type") || "texte"; } catch (e) {}
onhashchange = ui;
ui();
$("send").onclick = async () => {
  stopTx(); closeRx();
  session("playback");
  ctx = ctx || new AC({ sampleRate: FS });
  ctx.resume(); awake();
  const t = type(), f = $("file").files[0];
  if (t === "texte" ? !$("input").value : !f)
    return say("sTx", t === "texte" ? "Écrivez un texte." : "Choisissez un fichier.");
  say("sTx", "Préparation…");
  try {
    play(t === "texte" ? fsk($("input").value)
      : t === "pdf" ? await ofdm(f)
      : t === "image" ? sstv(pixels(await createImageBitmap(f), 160, 120), 1440)
      : await video(f));
  } catch (e) {
    say("sTx", e.message || "Fichier illisible.");
  }
};
$("stopTx").onclick = () => { stopTx(); say("sTx", "Émission arrêtée."); };
$("listen").onclick = async () => {
  stopTx(); closeRx();
  $("output").value = "";
  $("save").hidden = $("replay").hidden = true;
  let stream;
  try {
    session("play-and-record");
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  } catch (e) {
    return say("sRx", "Micro indisponible ici : ouvrez la page dans Safari ou Chrome. Si vous venez de l’autoriser, touchez à nouveau le bouton.");
  }
  const ac = new AC({ sampleRate: FS });
  await ac.resume(); awake();
  const t = type(), feed = t === "texte" ? fskRx() : t === "pdf" ? ofdmRx() : sstvRx(),
    node = ac.createScriptProcessor(4096, 1, 1), source = ac.createMediaStreamSource(stream);
  node.onaudioprocess = (e) => feed(e.inputBuffer.getChannelData(0));
  source.connect(node);
  node.connect(ac.destination);
  rx = { ac, stream, node, source };
  say("sRx", "Calibrage du bruit, 2 secondes…");
};
$("stopRx").onclick = () => { closeRx(); say("sRx", "Écoute arrêtée."); };
$("save").onclick = async () => {
  try {
    if (window.claude?.use) {
      const d = await claude.use("downloads");
      if (!d) throw 0;
      await d.save(received);
    } else {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(received.data);
      a.download = received.filename;
      a.click();
    }
  } catch (e) {
    say("sRx", "Enregistrement impossible ou annulé.");
  }
};
