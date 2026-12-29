// Outils partagés par les deux pages

const $ = (id) => document.getElementById(id);
const mode = () => MODES[$("mode").value];
const enc = (t) => new TextEncoder().encode(t),
  dec = (b) => new TextDecoder().decode(new Uint8Array(b));
function crc(b) {
  let c = 0xffff;
  for (const x of b) {
    c ^= x << 8;
    for (let i = 0; i < 8; i++) c = (c & 0x8000 ? (c << 1) ^ 0x1021 : c << 1) & 0xffff;
  }
  return c;
}
const fmt = (s) => {
  s = Math.ceil(s);
  const z = (n) => String(n).padStart(2, "0");
  return s < 60
    ? s + " s"
    : s < 3600
      ? Math.floor(s / 60) + " min " + z(s % 60) + " s"
      : Math.floor(s / 3600) + " h " + z(Math.floor(s / 60) % 60);
};
const AC = window.AudioContext || window.webkitAudioContext;
const awake = () => navigator.wakeLock?.request("screen").catch(() => {});
const session = (t) => {
  try {
    navigator.audioSession.type = t;
  } catch (e) {}
};
const bars = Array.from({ length: 64 }, () =>
  $("spec").appendChild(document.createElement("i")),
);
const light = (f) =>
  bars.forEach((b, i) => (b.style.height = Math.max(1, f(i) * 32) + "px"));
const bar = (id, v) => ($(id).style.transform = `scaleX(${Math.max(0, Math.min(1, v))})`);
const pipe = async (b, s) =>
  new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(s)).arrayBuffer());
