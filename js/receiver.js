// Page récepteur : écouter, décoder, afficher

let rx, file, url;
function closeRx() {
  if (!rx) return;
  rx.node.onaudioprocess = null;
  rx.node.disconnect();
  rx.source.disconnect();
  rx.stream.getTracks().forEach((t) => t.stop());
  rx.ctx.close();
  rx = null;
  light(() => 0);
}
async function show(data) {
  const nl = data[0],
    tl = data[1 + nl],
    name = dec(data.slice(1, 1 + nl));
  let type = dec(data.slice(2 + nl, 2 + nl + tl)),
    content = new Uint8Array(data.slice(2 + nl + tl));
  const z = type.match(/^([dm])(\d*):(.*)$/);
  if (z) {
    type = z[3];
    content =
      z[1] === "d"
        ? await pipe(content, new DecompressionStream("deflate-raw"))
        : cm(content, +z[2]);
  }
  if (type === "x-delta") {
    content = await toPng(unpackPixels(content));
    type = "image/png";
  }
  if (type === "x-pal") {
    const a = content,
      w = (a[0] << 8) | a[1],
      h = (a[2] << 8) | a[3],
      n = a[4],
      c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d"),
      im = g.createImageData(w, h);
    for (let i = 0; i < w * h; i++) {
      const q = 5 + 3 * a[5 + 3 * n + i];
      im.data.set([a[q], a[q + 1], a[q + 2], 255], 4 * i);
    }
    g.putImageData(im, 0, 0);
    content = new Uint8Array(await (await new Promise((r) => c.toBlob(r))).arrayBuffer());
    type = "image/png";
  }
  if (!name) {
    $("output").value = dec(content);
    return;
  }
  file = { filename: name, data: new Blob([content], { type }) };
  url = URL.createObjectURL(file.data);
  const kind = type.split("/")[0];
  if (["image", "video", "audio"].includes(kind)) {
    const el = document.createElement(kind === "image" ? "img" : kind);
    el.src = url;
    el.controls = true;
    el.playsInline = true;
    $("preview").replaceChildren(el);
  }
  $("save").hidden = false;
}
$("save").onclick = async () => {
  try {
    if (window.claude?.use) {
      const d = await claude.use("downloads");
      if (!d) throw 0;
      await d.save(file);
    } else {
      const a = document.createElement("a");
      a.href = url;
      a.download = file.filename;
      a.click();
    }
  } catch (e) {
    $("sRx").textContent = "Enregistrement impossible.";
  }
};
// Affiche le préfixe contigu déjà reçu, même si la transmission est incomplète.
// Les fichiers compressés/binaires ne sont pas interprétés avant d’avoir leur intégralité.
function showPartial(blocks) {
  const chunks = [];
  for (let i = 0; blocks.has(i); i++) chunks.push(...blocks.get(i));
  if (!chunks.length) return;
  const d = Uint8Array.from(chunks), nl = d[0];
  if (nl == null || d.length < 2 + nl) return;
  const tl = d[1 + nl];
  if (tl == null || d.length < 2 + nl + tl) return;
  const type = dec(d.slice(2 + nl, 2 + nl + tl));
  const start = 2 + nl + tl;
  if (!type || /^[dm]/.test(type) || /^(image|video|audio)\//.test(type)) return;
  const text = dec(d.slice(start));
  if (text) {
    $("output").value = text;
    $("sRx").textContent = "Aperçu partiel : le contenu reçu est affiché, la transmission n’est pas complète.";
  }
}

$("listen").onclick = async () => {
  closeRx();
  $("output").value = "";
  $("preview").textContent = "";
  $("save").hidden = true;
  $("map").hidden = true;
  bar("pRx", 0);
  const say = (t) => ($("sRx").textContent = t);
  let stream;
  try {
    session("play-and-record");
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  } catch (e) {
    say("Micro indisponible : ouvrez dans Chrome ou Safari.");
    return;
  }
  const ctx = new AC({ sampleRate: FS });
  await ctx.resume();
  awake();
  const m = mode(),
    ref = makeRef(m),
    L = pktLen(m),
    eb = Math.round((m.end * 8192) / FS);
  const buf = new Float32Array(1 << 19),
    noise = new Float64Array(m.C),
    got = new Map(),
    memory = [];
  let len = 0,
    pos = 0,
    hit = -1,
    cal = 0,
    floor = 0,
    endN = 0,
    fid,
    total = 0,
    seen = 0,
    eta = 0,
    done = false;
  const peek = () => {
    let n = 0;
    while (got.has(n)) n++;
    if (n <= seen) return;
    seen = n;
    const d = Array.from({ length: n }, (_, i) => got.get(i)).flat(),
      nl = d[0],
      tl = d[1 + nl],
      start = 2 + nl + tl;
    if (tl === undefined || d.length <= start) return;
    if (!nl) {
      if (!tl) $("output").value = dec(d.slice(start));
      return;
    }
    const type = dec(d.slice(2 + nl, start));
    // Le format palette contient les dimensions et la palette avant les pixels :
    // on peut donc dessiner les pixels déjà reçus, sans attendre le dernier bloc.
    if (type === "x-pal") {
      const a = d.slice(start);
      if (a.length < 5) return;
      const w = (a[0] << 8) | a[1], h = (a[2] << 8) | a[3], n = a[4];
      const pixelStart = 5 + 3 * n;
      if (!w || !h || !n || a.length < pixelStart) return;
      let c = $("preview").querySelector("canvas[data-progressive]");
      if (!c || c.width !== w || c.height !== h) {
        $("preview").replaceChildren();
        c = document.createElement("canvas");
        c.dataset.progressive = "true";
        c.width = w; c.height = h;
        $("preview").append(c);
      }
      const g = c.getContext("2d"), im = g.createImageData(w, h);
      const count = Math.min(w * h, a.length - pixelStart);
      for (let i = 0; i < count; i++) {
        const q = 5 + 3 * a[pixelStart + i];
        im.data.set([a[q], a[q + 1], a[q + 2], 255], 4 * i);
      }
      g.putImageData(im, 0, 0);
      $("sRx").textContent = `Image en formation : ${Math.floor(100 * count / (w * h))} % des pixels reçus.`;
      return;
    }
    if (!type.startsWith("image/")) return;
    let im = $("preview").querySelector("img");
    if (!im) {
      im = document.createElement("img");
      $("preview").append(im);
    }
    URL.revokeObjectURL(im.src);
    im.src = URL.createObjectURL(new Blob([new Uint8Array(d.slice(start))], { type }));
  };
  const packet = (x) => {
    let o;
    const u = (i) => (o[i] << 8) | o[i + 1],
      u32 = (i) => o[i] * 0x1000000 + (o[i + 1] << 16) + (o[i + 2] << 8) + o[i + 3],
      by = receive(x, noise, m, (c) => {
        o = c;
        return crc(o.subarray(0, m.P + 12)) === u(m.P + 12) && u32(2) < u32(6) && u(10) <= m.P;
      }, memory);
    if (!by) return;
    if (u(0) !== fid) {
      fid = u(0);
      got.clear();
      seen = 0;
      $("preview").textContent = "";
      $("output").value = "";
    }
    total = u32(6);
    const block = u32(2);
    got.set(block, Array.from(by.subarray(12, 12 + u(10))));
    eta = ctx.currentTime + ((total - 1 - block) * L) / FS;
    bar("pRx", got.size / total);
    const map = $("map"),
      g = map.getContext("2d"),
      w = map.width / total;
    map.hidden = false;
    g.clearRect(0, 0, map.width, 24);
    g.fillStyle = getComputedStyle(map).getPropertyValue("--ok");
    for (const i of got.keys()) g.fillRect(i * w, 0, Math.max(1, w), 24);
    peek();
    if (got.size < total) return;
    done = true;
    closeRx();
    const data = Array.from({ length: total }, (_, i) => got.get(i)).flat();
    if (crc(data) !== fid) {
      say("Vérification globale échouée : tentative d’affichage des données récupérées.");
      showPartial(got);
      return;
    }
    say("Reçu et vérifié.");
    show(data).catch(() => {
      say("Données reçues, mais format non reconnu. Les données récupérées sont conservées autant que possible.");
    });
  };
  const pump = () => {
    while (!done) {
      if (hit >= 0) {
        if (len < hit + L) return;
        const x = buf.subarray(hit, hit + L);
        pos = hit + L - 512;
        hit = -1;
        packet(x);
        continue;
      }
      if (len - pos < 8192) return;
      const [r, i] = spectrum(buf.subarray(pos, pos + 8192)),
        pw = (k) => r[k] * r[k] + i[k] * i[k],
        e = pw(eb - 1) + pw(eb) + pw(eb + 1);
      light((j) =>
        Math.max(
          0,
          Math.min(
            1,
            (10 * Math.log10(pw(8 * (m.lo + ((j * m.C) >> 6))) + 1e-12) + 20) / 60,
          ),
        ),
      );
      if (cal < 117) {
        for (let k = 0; k < m.C; k++) noise[k] += pw(8 * (m.lo + k));
        floor += e;
        pos += 4096;
        bar("pRx", ++cal / 117);
        say(`Calibrage, encore ${fmt(((117 - cal) * 4096) / FS)}.`);
        if (cal === 117) {
          const av = noise.reduce((a, v) => a + v) / m.C;
          noise.forEach((v, k) => (noise[k] = v + av + 1e-9));
          bar("pRx", 0);
          say("J’écoute.");
        }
        continue;
      }
      const f = findChirp(r, i, m, ref);
      if (f >= 0) {
        hit = pos + f;
        continue;
      }
      // la fin : seule sa fréquence compte, comparée à ses voisines immédiates
      const near = [-12, -9, -6, 6, 9, 12].reduce((a, d) => a + pw(eb + d), 0) / 6;
      endN = e > (30 * floor) / 117 && e > 30 * near ? endN + 1 : 0;
      if (endN === 3) {
        eta = 0;
        say(
          total
            ? `Il manque ${total - got.size} blocs sur ${total}. Aperçu des données récupérées ci-dessous.`
            : "Rien de lisible. Relancez.",
        );
        showPartial(got);
      }
      pos += 4096;
    }
  };
  const source = ctx.createMediaStreamSource(stream),
    node = ctx.createScriptProcessor(4096, 1, 1);
  node.onaudioprocess = (ev) => {
    const x = ev.inputBuffer.getChannelData(0);
    if (len + x.length > buf.length) {
      buf.copyWithin(0, pos, len);
      len -= pos;
      if (hit >= 0) hit -= pos;
      pos = 0;
    }
    buf.set(x, len);
    len += x.length;
    pump();
    if (eta && !done)
      say(
        `Réception : ${got.size} blocs sur ${total}, temps restant ${fmt(Math.max(0, eta - ctx.currentTime))}.`,
      );
  };
  rx = { ctx, stream, source, node };
  source.connect(node);
  node.connect(ctx.destination);
};
$("stopRx").onclick = () => {
  closeRx();
  $("sRx").textContent = "Écoute arrêtée.";
};
