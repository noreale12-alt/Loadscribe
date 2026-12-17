// Archivio delle trascrizioni nel dispositivo (IndexedDB): resta anche offline.
const DB = 'loadscribe';
const STORE = 'transcripts';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const result = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(result?.result ?? result);
    t.onerror = () => reject(t.error);
  });
}

export const save = (rec) => tx('readwrite', (s) => s.put(rec));
export const remove = (id) => tx('readwrite', (s) => s.delete(id));
export const get = (id) => tx('readonly', (s) => s.get(id));
export async function list() {
  const all = await tx('readonly', (s) => s.getAll());
  return (all || []).sort((a, b) => b.createdAt - a.createdAt);
}
