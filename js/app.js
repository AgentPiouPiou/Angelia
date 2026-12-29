// Navigation entre les deux pages

function route() {
  const r = location.hash === "#recepteur";
  stopTx();
  if (!r) closeRx();
  $("emetteur").hidden = r;
  $("recepteur").hidden = !r;
  document
    .querySelectorAll("nav a")
    .forEach((a) =>
      a.hash === (r ? "#recepteur" : "#emetteur")
        ? a.setAttribute("aria-current", "page")
        : a.removeAttribute("aria-current"),
    );
}
$("mode").onchange = () => {
  closeRx();
  estimate();
};
onhashchange = route;
route();
