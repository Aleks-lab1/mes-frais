/* Stockage local (IndexedDB) : les tickets et leurs fichiers restent sur l'appareil. */

const DB_NAME = 'mesfrais';
const DB_VERSION = 1;
let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('receipts')) {
        const s = db.createObjectStore('receipts', { keyPath: 'id' });
        s.createIndex('by_year', 'year');
        s.createIndex('by_date', 'date');
      }
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('previews')) db.createObjectStore('previews', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('La base de données est bloquée par un autre onglet. Fermez les autres onglets de Mes Frais.'));
  });
  return dbPromise;
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Opération annulée'));
  });
}

function reqP(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function allReceipts() {
  const db = await open();
  const tx = db.transaction('receipts', 'readonly');
  return reqP(tx.objectStore('receipts').getAll());
}

export async function getReceipt(id) {
  const db = await open();
  return reqP(db.transaction('receipts', 'readonly').objectStore('receipts').get(id));
}

export async function receiptsOnDate(isoDate) {
  const db = await open();
  const idx = db.transaction('receipts', 'readonly').objectStore('receipts').index('by_date');
  return reqP(idx.getAll(IDBKeyRange.only(isoDate)));
}

/** Prochain numéro libre pour une date (on ne réutilise jamais un numéro déjà donné). */
export async function nextSeq(isoDate, excludeId) {
  const list = await receiptsOnDate(isoDate);
  let max = 0;
  list.forEach((r) => {
    if (r.id !== excludeId && r.seq > max) max = r.seq;
  });
  return max + 1;
}

/** Enregistre un ticket avec son fichier et ses aperçus en une seule opération. */
export async function putReceipt(receipt, file, preview) {
  const db = await open();
  const tx = db.transaction(['receipts', 'files', 'previews'], 'readwrite');
  tx.objectStore('receipts').put(receipt);
  if (file) tx.objectStore('files').put(file);
  if (preview) tx.objectStore('previews').put(preview);
  return done(tx);
}

export async function updateReceipt(receipt) {
  const db = await open();
  const tx = db.transaction('receipts', 'readwrite');
  tx.objectStore('receipts').put(receipt);
  return done(tx);
}

/** Ajoute ou remplace la vignette / l'aperçu d'un ticket sans toucher au reste. */
export async function putPreviewPart(id, parts) {
  const db = await open();
  const cur = (await reqP(db.transaction('previews', 'readonly').objectStore('previews').get(id))) || { id };
  const tx = db.transaction('previews', 'readwrite');
  tx.objectStore('previews').put(Object.assign({}, cur, parts, { id }));
  return done(tx);
}

export async function putFile(file) {
  const db = await open();
  const tx = db.transaction('files', 'readwrite');
  tx.objectStore('files').put(file);
  return done(tx);
}

export async function getFile(id) {
  const db = await open();
  return reqP(db.transaction('files', 'readonly').objectStore('files').get(id));
}

export async function getPreview(id) {
  const db = await open();
  return reqP(db.transaction('previews', 'readonly').objectStore('previews').get(id));
}

/** Supprime un ticket et renvoie ce qui a été supprimé (pour pouvoir annuler). */
export async function deleteReceipt(id) {
  const db = await open();
  const rtx = db.transaction(['receipts', 'files', 'previews'], 'readonly');
  const pr = reqP(rtx.objectStore('receipts').get(id));
  const pf = reqP(rtx.objectStore('files').get(id));
  const pp = reqP(rtx.objectStore('previews').get(id));
  const [r, f, p] = await Promise.all([pr, pf, pp]);
  const tx = db.transaction(['receipts', 'files', 'previews'], 'readwrite');
  tx.objectStore('receipts').delete(id);
  tx.objectStore('files').delete(id);
  tx.objectStore('previews').delete(id);
  await done(tx);
  return { receipt: r, file: f, preview: p };
}

export async function clearAll() {
  const db = await open();
  const tx = db.transaction(['receipts', 'files', 'previews'], 'readwrite');
  tx.objectStore('receipts').clear();
  tx.objectStore('files').clear();
  tx.objectStore('previews').clear();
  return done(tx);
}

export async function getMeta(key) {
  const db = await open();
  const r = await reqP(db.transaction('meta', 'readonly').objectStore('meta').get(key));
  return r ? r.value : undefined;
}

export async function setMeta(key, value) {
  const db = await open();
  const tx = db.transaction('meta', 'readwrite');
  tx.objectStore('meta').put({ key, value });
  return done(tx);
}

/* Boîte de réception du "Partager vers Mes Frais" (Android) : remplie par le service worker. */
export function readInbox() {
  return new Promise((resolve) => {
    let req;
    try {
      req = indexedDB.open('mesfrais-inbox', 1);
    } catch (e) {
      resolve([]);
      return;
    }
    req.onupgradeneeded = () => req.result.createObjectStore('files', { keyPath: 'id' });
    req.onerror = () => resolve([]);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('files', 'readwrite');
      const store = tx.objectStore('files');
      const all = store.getAll();
      all.onsuccess = () => {
        const items = all.result || [];
        store.clear();
        tx.oncomplete = () => {
          db.close();
          resolve(items);
        };
      };
      all.onerror = () => resolve([]);
    };
  });
}
