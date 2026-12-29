// Page émetteur : préparer les données puis les jouer

// en milieu bruyant, tout le message est envoyé trois fois
const passes = () => ($("noisy").checked ? 3 : 1);
let tx,
  timer,
  raf,
  nodes = [];
const le = (v, n) =>
  String.fromCharCode(...Array.from({ length: n }, (_, i) => (v >> (8 * i)) & 255));
// un son muet en boucle fait passer l’iPhone en mode lecture
const hush = new Audio(
  "data:audio/wav;base64," +
    btoa(
      "RIFF" +
        le(8036, 4) +
        "WAVEfmt " +
        le(16, 4) +
        le(1, 2) +
        le(1, 2) +
        le(8000, 4) +
        le(8000, 4) +
        le(1, 2) +
        le(8, 2) +
        "data" +
        le(8000, 4) +
        "\x80".repeat(8000),
    ),
);
hush.loop = true;
const wake = () => {
  session("playback");
  hush.play().catch(() => {});
  tx = tx || new AC({ sampleRate: FS });
  tx.resume();
};
$("test").onclick = () => {
  stopTx();
  wake();
  const o = tx.createOscillator();
  o.frequency.value = 1000;
  o.connect(tx.destination);
  o.start();
  o.stop(tx.currentTime + 1);
  $("sTx").textContent = "Bip…";
};
function stopTx() {
  clearInterval(timer);
  cancelAnimationFrame(raf);
  hush.pause();
  nodes.forEach((s) => {
    s.onended = null;
    s.stop();
  });
  nodes = [];
  bar("pTx", 0);
  light(() => 0);
}
async function prepare() {
  const f = $("file").files[0];
  let name = "",
    type = "",
    bytes,
    note = "";
  if (f) {
    let blob = f;
    name = f.name;
    type = f.type || "application/octet-stream";
    const max = +$("size").value;
    if (max && /^image\/(?!gif|svg)/.test(type))
      try {
        const im = await load(f),
          k = Math.min(1, max / Math.max(im.width, im.height)),
          c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(im.width * k));
        c.height = Math.max(1, Math.round(im.height * k));
        const g = c.getContext("2d");
        g.fillStyle = "#fff";
        g.fillRect(0, 0, c.width, c.height);
        g.drawImage(im, 0, 0, c.width, c.height);
        note = `${c.width} × ${c.height} px, `;
        if ($("lossless").checked) {
          const raw = packPixels(g.getImageData(0, 0, c.width, c.height)),
            z = cm(raw);
          if (z.length < f.size) {
            blob = new Blob([z]);
            type = `m${raw.length}:x-delta`;
            name = name.replace(/\.\w+$/, "") + ".png";
            note += "sans perte, ";
          } else note = "original envoyé (plus léger), ";
        } else {
          blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.6));
          type = "image/jpeg";
          name = name.replace(/\.\w+$/, "") + ".jpg";
          const flat = palette(g.getImageData(0, 0, c.width, c.height));
          if (flat && cm(flat).length < blob.size) {
            blob = new Blob([flat]);
            type = "x-pal";
            name = name.replace(/jpg$/, "png");
            note += "envoi par couleurs, ";
          }
        }
      } catch (e) {
        note = "image non réductible ici, original envoyé, ";
      }
    bytes = new Uint8Array(await blob.arrayBuffer());
  } else bytes = enc($("input").value);
  const size = bytes.length;
  if (size && !/^((image|video|audio)\/|m\d)/.test(type)) {
    let best = bytes,
      tag = "";
    if (window.CompressionStream)
      try {
        const z = await pipe(bytes, new CompressionStream("deflate-raw"));
        if (z.length + 4 < best.length) {
          best = z;
          tag = "d:";
        }
      } catch (e) {}
    if (size < 5e5) {
      const z = cm(bytes);
      if (z.length + 8 < best.length) {
        best = z;
        tag = "m" + size + ":";
      }
    }
    if (tag) {
      bytes = best;
      type = tag + type;
    }
  }
  if (!bytes.length) return { error: "Écrivez un texte ou choisissez un fichier." };
  const n = enc(name).slice(0, 100),
    t = enc(type).slice(0, 100),
    data = new Uint8Array(2 + n.length + t.length + bytes.length);
  data.set([n.length, ...n, t.length, ...t]);
  data.set(bytes, 2 + n.length + t.length);
  const m = mode();
  return {
    data,
    info: `${note}${size > bytes.length ? (size / 1000).toFixed(1).replace(".", ",") + " Ko compressés en " : ""}${(bytes.length / 1000).toFixed(1).replace(".", ",")} Ko, environ ${fmt((Math.ceil(data.length / m.P) * passes() * pktLen(m)) / FS)}`,
  };
}
let asked = 0;
const estimate = async () => {
  stopTx();
  const n = ++asked;
  if (!$("file").files[0] && !$("input").value) return;
  $("sTx").textContent = "Calcul…";
  const p = await prepare();
  if (n === asked) $("sTx").textContent = p.error || p.info;
};
$("input").onchange = estimate;
$("file").onchange = $("size").onchange = $("lossless").onchange = $("noisy").onchange = estimate;
$("stopTx").onclick = () => {
  stopTx();
  $("sTx").textContent = "Émission arrêtée.";
};
$("send").onclick = async () => {
  stopTx();
  wake();
  const p = await prepare();
  if (p.error) {
    $("sTx").textContent = p.error;
    return;
  }
  awake();
  const m = mode(),
    data = p.data,
    total = Math.ceil(data.length / m.P),
    count = total * passes(),
    id = crc(data),
    tail = 0.8 * FS,
    dur = (count * pktLen(m) + tail) / FS,
    an = tx.createAnalyser(),
    d = new Uint8Array(512);
  an.fftSize = 1024;
  an.connect(tx.destination);
  let idx = 0,
    next = tx.currentTime + 0.2;
  const t0 = next;
  const play = (o) => {
    const b = tx.createBuffer(1, o.length, FS);
    b.getChannelData(0).set(o);
    const s = tx.createBufferSource();
    s.buffer = b;
    s.connect(an);
    s.onended = () => nodes.splice(nodes.indexOf(s), 1);
    s.start(next);
    next += o.length / FS;
    nodes.push(s);
    return s;
  };
  const pump = () => {
    while (idx <= count && next < tx.currentTime + 3) {
      if (idx === count) {
        play(
          Float32Array.from(
            { length: tail },
            (_, i) =>
              0.6 *
              Math.min(1, i / 400, (tail - i) / 400) *
              Math.sin((2 * Math.PI * m.end * i) / FS),
          ),
        ).onended = () => {
          stopTx();
          bar("pTx", 1);
          $("sTx").textContent = "Envoi terminé.";
        };
        idx++;
        break;
      }
      const block = idx % total,
        part = data.subarray(block * m.P, (block + 1) * m.P),
        by = new Uint8Array(m.P + 14);
      by[0] = id >> 8;
      by[1] = id;
      const put32 = (at, v) => {
        by[at] = Math.floor(v / 0x1000000) & 255;
        by[at + 1] = (v >>> 16) & 255;
        by[at + 2] = (v >>> 8) & 255;
        by[at + 3] = v & 255;
      };
      put32(2, block);
      put32(6, total);
      by[10] = part.length >> 8;
      by[11] = part.length;
      by.set(part, 12);
      const c = crc(by.subarray(0, m.P + 12));
      by[m.P + 12] = c >> 8;
      by[m.P + 13] = c;
      play(modulate(by, m));
      idx++;
    }
  };
  const anim = () => {
    const t = tx.currentTime - t0;
    bar("pTx", t / dur);
    $("sTx").textContent =
      `Émission, temps restant ${fmt(Math.max(0, Math.min(dur, dur - t)))}.`;
    an.getByteFrequencyData(d);
    light((j) => d[m.lo + ((j * m.C) >> 6)] / 255);
    raf = requestAnimationFrame(anim);
  };
  pump();
  anim();
  timer = setInterval(pump, 100);
};
