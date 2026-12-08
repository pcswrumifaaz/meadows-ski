// First run on a new browser/address: storage is empty, so fetch the baked packs that ship with the site, import them, and carry on.
// entries: [{ name, store, file, bases }]. store needs ready(), reload(), importPack(blob) and info.status ('ok' when data is loaded).
export async function autoLoad(entries, onStatus = () => {}, fetchFn = (...a) => fetch(...a)) {
  for (const { name, store, file, bases } of entries) {
    await store.ready();
    if (store.info.status === 'ok') continue;      // already stored in this browser
    let got = false;
    for (const base of bases) {
      try {
        onStatus(`Downloading ${name} data...`);
        const r = await fetchFn(base + file); if (!r.ok) continue;
        await store.importPack(await r.blob()); await store.reload();
        if (store.info.status === 'ok') { got = true; break; }
      } catch { /* try the next location */ }
    }
    onStatus(got ? `${name} data loaded.` : `${name}: no pack found online, using the fallback.`);
  }
}
