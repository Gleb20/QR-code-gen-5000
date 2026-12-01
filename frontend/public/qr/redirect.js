// The fragment identifies a stored QR. Only the API chooses the destination.
(() => {
  const match = /^#\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)$/.exec(window.location.hash);
  if (!match) {
    document.getElementById("status").textContent = "Адрес QR-кода неполный";
    return;
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
  const api = local ? "/qr-api" : "https://index.itsadesign.ru/qr-api";
  const redirect = api + "/r/" + match[1] + "/" + match[2];
  document.getElementById("continue").href = redirect;
  document.getElementById("recovery").hidden = false;
  window.location.replace(redirect);
})();
