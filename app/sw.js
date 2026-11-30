/* Service worker de Mes Frais : fonctionnement hors connexion + réception des fichiers partagés (Android). */
const VERSION = '1.4.1';
const CACHE = 'mesfrais-app-' + VERSION;
const RUNTIME = 'mesfrais-runtime-1';

const CORE = [
  './',
  'index.html',
  'manifest.json',
  'css/app.css',
  'js/main.js',
  'js/db.js',
  'js/parser.js',
  'js/util.js',
  'js/imaging.js',
  'js/ocr.js',
  'js/pdftools.js',
  'js/xlsx.js',
  'js/exporter.js',
  'js/cloud.js',
  'js/config.js',
  'js/qr.js',
  'js/fusion.js',
  'lib/jszip.min.js',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-192.png',
  'icons/maskable-512.png',
  'icons/apple-touch-icon.png',
  'icons/favicon-32.png',
  'icons/favicon.svg',
];

// gardées pour le hors-ligne, mais téléchargées sans bloquer l'installation
const EXTRA = [
  'lib/pdf-lib.min.js',
  'lib/pako.min.js',
  'lib/pdfjs/pdf.min.js',
  'lib/pdfjs/pdf.worker.min.js',
  'lib/pdfjs/wasm/openjpeg.wasm',
  'lib/pdfjs/wasm/jbig2.wasm',
  'lib/pdfjs/wasm/qcms_bg.wasm',
  'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
];

const CDN_HOSTS = ['cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'tessdata.projectnaptha.com'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(CORE.map((u) => new Request(u, { cache: 'reload' })));
      const rt = await caches.open(RUNTIME);
      await Promise.all(
        EXTRA.map(async (u) => {
          try {
            const req = new Request(u, u.indexOf('http') === 0 ? { mode: 'cors' } : { cache: 'reload' });
            if (await rt.match(req)) return;
            const res = await fetch(req);
            if (res.ok) await rt.put(req, res);
          } catch (e) {
            /* sera mis en cache à la première utilisation */
          }
        })
      );
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.indexOf('mesfrais-') === 0 && k !== CACHE && k !== RUNTIME).map((k) => caches.delete(k)));
      await self.clients.claim();
    })()
  );
});

/* "Partager" vers Mes Frais (Android) : les fichiers sont gardés puis l'application s'ouvre. */
function saveToInbox(files) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('mesfrais-inbox', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('files', { keyPath: 'id' });
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('files', 'readwrite');
      files.forEach((f, i) => tx.objectStore('files').put(Object.assign({ id: Date.now() + '-' + i }, f)));
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
  });
}

async function handleShare(request) {
  try {
    const form = await request.formData();
    const files = form.getAll('files').filter((f) => f && typeof f !== 'string' && f.size);
    const items = [];
    for (const f of files) items.push({ name: f.name, type: f.type, data: await f.arrayBuffer() });
    if (items.length) await saveToInbox(items);
  } catch (e) {
    /* on ouvre quand même l'application */
  }
  return Response.redirect(new URL('./?partage=1', self.registration.scope).href, 303);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  if (req.method === 'POST' && url.origin === self.location.origin && url.pathname.endsWith('/partage')) {
    event.respondWith(handleShare(req));
    return;
  }
  if (req.method !== 'GET') return;

  if (url.origin === self.location.origin) {
    // pages : l'application en cache (fonctionne hors connexion)
    if (req.mode === 'navigate') {
      event.respondWith(
        (async () => {
          const cached = await caches.match('index.html', { ignoreSearch: true });
          if (cached) return cached;
          try {
            return await fetch(req);
          } catch (e) {
            return new Response('Hors connexion', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
          }
        })()
      );
      return;
    }
    event.respondWith(
      (async () => {
        const cached = await caches.match(req, { ignoreSearch: true });
        if (cached) return cached;
        const res = await fetch(req);
        if (res.ok && url.pathname.indexOf('/lib/') !== -1) {
          const copy = res.clone();
          caches.open(RUNTIME).then((c) => c.put(req, copy));
        }
        return res;
      })()
    );
    return;
  }

  // bibliothèques de lecture automatique (adresses versionnées : elles ne changent jamais)
  if (CDN_HOSTS.indexOf(url.hostname) !== -1) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(RUNTIME);
        const cached = await cache.match(req);
        if (cached) return cached;
        const res = await fetch(req);
        if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
        return res;
      })()
    );
  }
});
