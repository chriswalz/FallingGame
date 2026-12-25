// Saved scenes live in this browser's IndexedDB: compact particle data plus a thumbnail.
const open = () => new Promise((ok, no) => {
  const r = indexedDB.open('silt', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('saves', { keyPath: 'id' });
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
const run = async (mode, fn) => {
  const db = await open();
  try { return await new Promise((ok, no) => { const r = fn(db.transaction('saves', mode).objectStore('saves')); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); } finally { db.close(); }
};
export const listSaves = async () => (await run('readonly', (s) => s.getAll())).sort((a, b) => b.id - a.id);
export const putSave = (rec) => run('readwrite', (s) => s.put(rec));
export const dropSave = (id) => run('readwrite', (s) => s.delete(id));
