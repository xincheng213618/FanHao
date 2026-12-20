// Same-origin tabs share only a timestamp. No titles, queries, task IDs or
// credentials are needed. Old feeds never refresh underneath a player.
const IMPORT_KEY = "fanhao.shortVideo.lastCatalogImport.v1";

export function announceCatalogImport() {
  try { localStorage.setItem(IMPORT_KEY, String(Date.now())); } catch {}
}

export function observeCatalogImports(button) {
  let readAt = 0;
  function check() {
    let importedAt = 0;
    try { importedAt = Number(localStorage.getItem(IMPORT_KEY)); } catch {}
    button.hidden = !readAt || !(importedAt > readAt);
  }
  function changed(event) {
    if (event.key === IMPORT_KEY) check();
  }
  window.addEventListener("storage", changed);
  return {
    update(value) { readAt = value; check(); },
    dispose() { window.removeEventListener("storage", changed); }
  };
}
