// Tout passe par l’OFDM : un nom, puis le contenu compressé
let ctx, src, rx, anim, loop, received, flash;
const isQr = () => $("via").value === "qr";
const M = () => MODES[$("speed").value], type = () => $("type").value;
const say = (id, t) => ($(id).textContent = t);
function canvas(w, h) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  return c;
}
const toBlob = (c) => new Promise((ok) => {
  const f = $("format").value;
  const t = "image/" + (f === "original" ? "jpeg" : f), q = +$("quality").value;
  // Safari ne sait pas créer de WebP : on repasse alors en JPEG
  c.toBlob((b) => (b.type === t ? ok(b) : c.toBlob(ok, "image/jpeg", q)), t, q);
});
const ext = (b) => b.type.split("/")[1];

async function content() {
  const t = type(), f = $("file").files[0], max = +$("size").value;
  if (t === "texte") {
    if (!$("input").value) throw new Error("Écrivez un texte.");
    return ["t", enc($("input").value)];
  }
  if (!f) throw new Error("Choisissez un fichier.");
  if (t === "fichier" || (t === "image" && $("format").value === "original")) return [f.name, f];
  if (t === "image") {
    const img = await createImageBitmap(f), k = Math.min(1, max / Math.max(img.width, img.height)),
      c = canvas(Math.round(img.width * k), Math.round(img.height * k));
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    // découpe en bandes, pour voir l’image se former ; l’en-tête commun n’est envoyé qu’une fois
    const bh = 16 * Math.max(1, Math.ceil(c.height / 480)), n = Math.ceil(c.height / bh),
      band = canvas(c.width, bh), g = band.getContext("2d"), parts = [],
      table = new DataView(new ArrayBuffer(2 + 6 * n));
    table.setUint16(0, n);
    let first, e;
    for (let i = 0; i < n; i++) {
      g.drawImage(c, 0, -i * bh);
      const b = await toBlob(band), u = new Uint8Array(await b.arrayBuffer());
      let same = 0;
      if (first) while (same < u.length && same < 65535 && u[same] === first[same]) same++;
      else { first = u; e = ext(b); }
      table.setUint16(2 + 6 * i, same);
      table.setUint32(4 + 6 * i, u.length - same);
      parts.push(u.subarray(same));
    }
    // « / » ne peut pas figurer dans un vrai nom de fichier
    return [`/${c.width}_${c.height}_${bh}.${e}`, new Blob([table, ...parts])];
  }
  // vidéo : les images sont rangées sur une seule planche, bien plus légère
  const v = document.createElement("video");
  v.muted = v.playsInline = true;
  v.preload = "auto";
  v.src = URL.createObjectURL(f);
  await new Promise((ok, ko) => { v.onloadeddata = ok; v.onerror = ko; v.load(); });
  const fps = +$("fps").value, n = Math.min(24, Math.max(1, Math.floor(v.duration * fps))),
    w = Math.min(320, max), h = Math.round((w * v.videoHeight) / v.videoWidth),
    c = canvas(4 * w, Math.ceil(n / 4) * h), g = c.getContext("2d");
  for (let i = 0; i < n; i++) {
    await new Promise((ok) => { v.onseeked = ok; v.currentTime = i / fps + 0.01; });
    g.drawImage(v, (i % 4) * w, Math.floor(i / 4) * h, w, h);
  }
  const b = await toBlob(c);
  return [`v_${n}_${fps}.${ext(b)}`, b];
}
async function packets() {
  const m = M(), [name, body] = await content(),
    z = name[0] === "/" ? new Uint8Array(await body.arrayBuffer()) : await pipe(body, new CompressionStream("deflate-raw")),
    head = enc(name).slice(0, 100), data = new Uint8Array(1 + head.length + z.length);
  data.set([head.length, ...head]);
  data.set(z, 1 + head.length);
  const P = isQr() ? +$("density").value : m.P, total = Math.ceil(data.length / P);
  return { m, P, data, total, secs: isQr() ? total / +$("rate").value : (total * pktLen(m)) / FS };
}
async function estimate() {
  try {
    const p = await packets();
    say("sTx", `${(p.data.length / 1024).toFixed(1)} Ko, environ ${fmt(p.secs)}.`);
  } catch (e) {
    say("sTx", "");
  }
}

function stopTx() {
  clearInterval(flash);
  $("qr").hidden = true;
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
  src.loop = $("repeat").checked;
  src.connect(ctx.destination);
  src.onended = () => { stopTx(); bar("pTx", 1); say("sTx", "Envoi terminé."); };
  const t0 = ctx.currentTime;
  src.start();
  const tick = () => {
    const e = ctx.currentTime - t0, t = e % b.duration, at = Math.floor(t * FS);
    bar("pTx", t / b.duration);
    say("sTx", `${e > b.duration ? "Répétition" : "Émission"}, temps restant ${fmt(b.duration - t)}.`);
    light((j) => Math.abs(o[at + j * 8] || 0));
    anim = requestAnimationFrame(tick);
  };
  tick();
}

async function show(blob, name) {
  const img = await createImageBitmap(blob), tv = $("tv"), g = tv.getContext("2d"),
    [kind, n, fps] = name.split(/[_.]/), video = kind === "v" && +n > 0,
    w = video ? img.width / 4 : img.width, h = video ? img.height / Math.ceil(n / 4) : img.height;
  tv.width = w; tv.height = h; tv.hidden = false;
  let i = 0;
  const draw = () => {
    const k = video ? i++ % n : 0;
    g.drawImage(img, (k % 4) * w, Math.floor(k / 4) * h, w, h, 0, 0, w, h);
  };
  draw();
  if (video) loop = setInterval(draw, 1000 / fps);
}
async function finish(all, drawing) {
  const n = all[0], name = dec(all.slice(1, 1 + n));
  if (name[0] === "/") {
    await drawing;
    const png = name.endsWith("png"),
      data = await new Promise((ok) => $("tv").toBlob(ok, png ? "image/png" : "image/jpeg", 0.92));
    received = { filename: png ? "image.png" : "image.jpg", data };
    $("save").textContent = "Enregistrer " + received.filename;
    $("save").hidden = false;
    return say("sRx", "Reçu et vérifié.");
  }
  const out = await pipe(all.slice(1 + n), new DecompressionStream("deflate-raw"));
  say("sRx", "Reçu et vérifié.");
  if (name === "t") {
    $("output").value = dec(out);
    $("output").hidden = false;
    return;
  }
  const e = name.split(".").pop().toLowerCase().replace("jpg", "jpeg"),
    mime = e === "pdf" ? "application/pdf" : /^(jpeg|png|webp|gif)$/.test(e) ? "image/" + e : "application/octet-stream",
    blob = new Blob([out], { type: mime });
  received = { filename: name, data: blob };
  $("save").textContent = "Enregistrer " + name;
  $("save").hidden = false;
  if (mime.startsWith("image/")) show(blob, name);
}
// dessine chaque bande dès que tous ses blocs sont arrivés
async function paint(got, P, done) {
  const read = (a, b) => {
    const o = new Uint8Array(b - a);
    for (let i = a; i < b; i++) {
      const part = got.get(Math.floor(i / P));
      if (!part) return null;
      o[i - a] = part[i % P];
    }
    return o;
  };
  const len = read(0, 1), raw = len && read(1, 1 + len[0]);
  if (!raw || dec(raw)[0] !== "/") return;
  const name = dec(raw), [w, h, bh] = name.slice(1).split(/[_.]/).map(Number),
    base = 1 + len[0], count = read(base, base + 2);
  if (!count) return;
  const n = count[0] * 256 + count[1], table = read(base + 2, base + 2 + 6 * n);
  if (!table) return;
  const d = new DataView(table.buffer), tv = $("tv");
  if (!done.has(-1)) { done.add(-1); tv.width = w; tv.height = h; tv.hidden = false; }
  let at = base + 2 + 6 * n, first;
  for (let i = 0; i < n; i++) {
    const same = d.getUint16(6 * i), size = d.getUint32(6 * i + 2), rest = read(at, at + size);
    at += size;
    if (!i) { if (!rest) return; first = rest; }
    if (!rest || done.has(i)) continue;
    done.add(i);
    const img = await createImageBitmap(new Blob([first.subarray(0, same), rest], { type: "image/" + name.split(".").pop() }));
    tv.getContext("2d").drawImage(img, 0, i * bh);
  }
}
function decoder(m) {
  const ref = makeRef(m), L = pktLen(m), noise = new Float64Array(m.C), memory = [], s = [], add = assembler();
  let cal = 0, hit = -1;
  const packet = (x) => {
    const by = receive(x, noise, m, (c) => {
      const d = new DataView(c.buffer);
      return crc(c.subarray(0, m.P + 12)) === d.getUint16(m.P + 12) &&
        d.getUint32(2) < d.getUint32(6) && d.getUint16(10) <= m.P;
    }, memory);
    if (!by) return;
    const d = new DataView(by.buffer);
    add(d.getUint16(0), d.getUint32(2), d.getUint32(6), m.P, by.subarray(12, 12 + d.getUint16(10)));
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
        for (let k = 0; k < m.C; k++) noise[k] += r[8 * (m.lo + k)] ** 2 + i[8 * (m.lo + k)] ** 2;
        if (++cal === 23) {
          const av = noise.reduce((a, v) => a + v) / m.C;
          noise.forEach((v, k) => (noise[k] = v + av + 1e-9));
          say("sRx", "J’écoute.");
        }
      } else hit = findChirp(r, i, m, ref);
      if (hit < 0) s.splice(0, 4096);
    }
  };
}
function closeRx() {
  rx?.stop();
  rx = null;
}
// réunit les blocs reçus, quel que soit le support
function assembler() {
  const got = new Map();
  let id, done, drawing;
  return (key, index, total, P, part) => {
    if (key !== id) { id = key; got.clear(); done = new Set(); drawing = Promise.resolve(); }
    if (got.has(index)) return;
    got.set(index, Array.from(part));
    const seen = done;
    drawing = drawing.then(() => paint(got, P, seen)).catch(() => {});
    bar("pRx", got.size / total);
    say("sRx", `${got.size} blocs reçus sur ${total}.`);
    if (got.size < total) return;
    const all = Uint8Array.from(Array.from({ length: total }, (_, i) => got.get(i)).flat());
    closeRx();
    if (crc(all) !== id) return say("sRx", "Vérification échouée, relancez.");
    finish(all, drawing);
  };
}
// QR code animé : [id, numéro, total, taille de bloc, données]
function sendQr({ data, P, total }) {
  const id = crc(data), cv = $("qr"), g = cv.getContext("2d"), cache = [];
  let order = [], k = 0, sent = 0;
  const frame = (i) => {
    const part = data.subarray(i * P, (i + 1) * P), by = new Uint8Array(12 + part.length), d = new DataView(by.buffer);
    d.setUint16(0, id); d.setUint32(2, i); d.setUint32(6, total); d.setUint16(10, P);
    by.set(part, 12);
    const q = qrcode(0, "L");
    q.addData(Array.from(by, (c) => String.fromCharCode(c)).join(""), "Byte");
    q.make();
    const n = q.getModuleCount(), img = new ImageData(n + 8, n + 8), px = new Uint32Array(img.data.buffer);
    px.fill(0xffffffff);
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) if (q.isDark(y, x)) px[(y + 4) * (n + 8) + x + 4] = 0xff000000;
    return img;
  };
  const next = () => {
    if (k === order.length) { // ordre mélangé après le premier tour, pour rattraper les images ratées
      order = Array.from({ length: total }, (_, i) => i);
      if (sent) order.sort(() => Math.random() - 0.5);
      k = 0;
    }
    const i = order[k++], img = cache[i] || (cache[i] = frame(i));
    if (cv.width !== img.width) cv.width = cv.height = img.width;
    g.putImageData(img, 0, 0);
    bar("pTx", ++sent / total);
    say("sTx", `QR ${k} sur ${total}, tour ${Math.ceil(sent / total)}.`);
  };
  cv.hidden = false;
  next();
  flash = setInterval(next, 1000 / +$("rate").value);
}
async function scan() {
  let stream, frame;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } },
    });
  } catch (e) {
    return say("sRx", "Caméra indisponible ici : ouvrez la page dans Safari ou Chrome. Si vous venez de l’autoriser, touchez à nouveau le bouton.");
  }
  const v = $("cam"), c = canvas(720, 720), g = c.getContext("2d", { willReadFrequently: true }), add = assembler();
  v.srcObject = stream;
  v.hidden = false;
  rx = { stop: () => { cancelAnimationFrame(frame); stream.getTracks().forEach((t) => t.stop()); v.hidden = true; } };
  await v.play();
  awake();
  say("sRx", "Visez le QR code.");
  const tick = () => {
    const s = Math.min(v.videoWidth, v.videoHeight);
    if (s) {
      g.drawImage(v, (v.videoWidth - s) / 2, (v.videoHeight - s) / 2, s, s, 0, 0, 720, 720);
      const r = jsQR(g.getImageData(0, 0, 720, 720).data, 720, 720, { inversionAttempts: "dontInvert" });
      if (r && r.binaryData.length > 12) {
        const by = Uint8Array.from(r.binaryData), d = new DataView(by.buffer),
          index = d.getUint32(2), total = d.getUint32(6);
        if (index < total && total < 1e6) add(d.getUint16(0), index, total, d.getUint16(10), by.subarray(12));
      }
    }
    if (rx) frame = requestAnimationFrame(tick);
  };
  tick();
}
function clear() {
  clearInterval(loop);
  bar("pRx", 0);
  $("output").hidden = $("tv").hidden = $("save").hidden = true;
}
function ui() {
  const t = type(), r = location.hash === "#recepteur", visual = t === "image" || t === "video";
  stopTx(); closeRx(); clear(); say("sRx", ""); say("sTx", "");
  $("emetteur").hidden = r;
  $("recepteur").hidden = !r;
  $("input").hidden = t !== "texte";
  $("fileL").hidden = t === "texte";
  $("file").accept = { image: "image/*", video: "video/*" }[t] || "";
  $("opts").hidden = !visual;
  $("speedL").hidden = $("repeatL").hidden = $("spec").hidden = isQr();
  $("qrOpts").hidden = !isQr();
  $("cam").hidden = true;
  $("listen").textContent = isQr() ? "Scanner avec la caméra" : "Calibrer et écouter";
  $("fpsL").hidden = t !== "video";
  document.querySelectorAll("nav a").forEach((a) =>
    a.hash === (r ? "#recepteur" : "#emetteur") ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
}
for (const id of ["type", "speed", "via"]) {
  try { $(id).value = localStorage.getItem(id) || $(id).value; } catch (e) {}
  if ($(id).selectedIndex < 0) $(id).selectedIndex = 0;
  $(id).onchange = () => {
    try { localStorage.setItem(id, $(id).value); } catch (e) {}
    if (id === "type") $("file").value = "";
    ui();
    if (location.hash !== "#recepteur") estimate();
  };
}
for (const id of ["input", "file", "format", "size", "quality", "fps", "density", "rate"]) $(id).onchange = estimate;
onhashchange = ui;
ui();
$("send").onclick = async () => {
  stopTx(); closeRx();
  session("playback");
  ctx = ctx || new AC({ sampleRate: FS });
  ctx.resume(); awake();
  say("sTx", "Préparation…");
  try {
    const p = await packets(), { m, data, total, secs } = p;
    if (isQr()) return sendQr(p);
    if (secs > 600) throw new Error("Plus de 10 min : réduisez le fichier ou accélérez.");
    const id = crc(data), L = pktLen(m), o = new Float32Array(total * L + FS / 4);
    for (let i = 0; i < total; i++) {
      const by = new Uint8Array(m.P + 14), d = new DataView(by.buffer),
        part = data.subarray(i * m.P, (i + 1) * m.P);
      d.setUint16(0, id); d.setUint32(2, i); d.setUint32(6, total); d.setUint16(10, part.length);
      by.set(part, 12);
      d.setUint16(m.P + 12, crc(by.subarray(0, m.P + 12)));
      o.set(modulate(by, m), i * L);
    }
    play(o);
  } catch (e) {
    say("sTx", e.message || "Fichier illisible.");
  }
};
$("stopTx").onclick = () => { stopTx(); say("sTx", "Émission arrêtée."); };
$("listen").onclick = async () => {
  stopTx(); closeRx(); clear();
  if (isQr()) return scan();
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
  const feed = decoder(M()), node = ac.createScriptProcessor(4096, 1, 1), source = ac.createMediaStreamSource(stream);
  node.onaudioprocess = (e) => feed(e.inputBuffer.getChannelData(0));
  source.connect(node);
  node.connect(ac.destination);
  rx = { stop: () => {
    node.onaudioprocess = null;
    source.disconnect();
    stream.getTracks().forEach((t) => t.stop());
    ac.close();
  } };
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
