// Tout passe par l’OFDM : un nom, puis le contenu compressé
let ctx, src, rx, anim, loop, received;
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
    const b = await toBlob(c);
    return ["i." + ext(b), b];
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
    z = await pipe(body, new CompressionStream("deflate-raw")),
    head = enc(name).slice(0, 100), data = new Uint8Array(1 + head.length + z.length);
  data.set([head.length, ...head]);
  data.set(z, 1 + head.length);
  const total = Math.ceil(data.length / m.P);
  return { m, data, total, secs: (total * pktLen(m)) / FS };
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
async function finish(all) {
  const n = all[0], name = dec(all.slice(1, 1 + n)),
    out = await pipe(all.slice(1 + n), new DecompressionStream("deflate-raw"));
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
function decoder(m) {
  const ref = makeRef(m), L = pktLen(m), noise = new Float64Array(m.C), got = new Map(), memory = [], s = [];
  let cal = 0, hit = -1, id;
  const packet = (x) => {
    const by = receive(x, noise, m, (c) => {
      const d = new DataView(c.buffer);
      return crc(c.subarray(0, m.P + 12)) === d.getUint16(m.P + 12) &&
        d.getUint32(2) < d.getUint32(6) && d.getUint16(10) <= m.P;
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
    finish(all);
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
  if (!rx) return;
  rx.node.onaudioprocess = null;
  rx.source.disconnect();
  rx.stream.getTracks().forEach((t) => t.stop());
  rx.ac.close();
  rx = null;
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
  $("fpsL").hidden = t !== "video";
  document.querySelectorAll("nav a").forEach((a) =>
    a.hash === (r ? "#recepteur" : "#emetteur") ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
}
for (const id of ["type", "speed"]) {
  try { $(id).value = localStorage.getItem(id) || $(id).value; } catch (e) {}
  if ($(id).selectedIndex < 0) $(id).selectedIndex = 0;
  $(id).onchange = () => {
    try { localStorage.setItem(id, $(id).value); } catch (e) {}
    if (id === "type") $("file").value = "";
    ui();
    if (location.hash !== "#recepteur") estimate();
  };
}
for (const id of ["input", "file", "format", "size", "quality", "fps"]) $(id).onchange = estimate;
onhashchange = ui;
ui();
$("send").onclick = async () => {
  stopTx(); closeRx();
  session("playback");
  ctx = ctx || new AC({ sampleRate: FS });
  ctx.resume(); awake();
  say("sTx", "Préparation…");
  try {
    const { m, data, total, secs } = await packets();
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
