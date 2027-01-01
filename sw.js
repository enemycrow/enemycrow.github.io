const CACHE_PREFIX = 'site-cache-v';
const CACHE_NAME = `${CACHE_PREFIX}18`;
const urlsToCache = [
  '/',
  '/index.html',
  '/404.html',
  '/about.html',
  '/contact.html',
  '/donate.html',
  '/portfolio.html',
  '/privacy.html',
  '/services.html',
  '/shop.html',
  '/blog.html',
  '/books.html',
  '/blog-entry.html',
  '/posts.json',
  '/posts-index.json',
  '/featured.json',
  '/css/styles.227c2ed157.css',
  '/css/styles.227c2ed157.css?v=20260122',
  '/js/main.1715605436.js',
  '/js/about.js',
  '/js/about.js?v=20260122',
  '/js/contact.js',
  '/js/portfolio.js',
  '/js/services.js',
  '/js/shop.js',
  '/js/blog.js',
  '/js/blog-entry.js',
  '/assets/images/site/plumafaroyllama.webp',
];

/* --- IndexedDB tiny logger for SW ---
   We store a small ring buffer of logs to inspect them from pages.
*/
const LOG_DB_NAME = 'sw-logs-db';
const LOG_STORE = 'logs';
const MAX_LOGS = 500;

function openLogDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(LOG_DB_NAME, 1);
    req.onupgradeneeded = e => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(LOG_STORE)) {
        db.createObjectStore(LOG_STORE, { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

async function writeLog(message) {
  try {
    const db = await openLogDB();
    const tx = db.transaction(LOG_STORE, 'readwrite');
    const store = tx.objectStore(LOG_STORE);
    const item = { ts: Date.now(), msg: String(message) };
    await new Promise((res, rej) => {
      const r = store.add(item);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    // Trim if too many logs
    const countReq = store.count();
    await new Promise((res, rej) => {
      countReq.onsuccess = () => res(countReq.result);
      countReq.onerror = () => rej(countReq.error);
    }).then(async count => {
      if (count > MAX_LOGS) {
        const toDelete = count - MAX_LOGS;
        // delete oldest
        const getReq = store.openCursor();
        let deleted = 0;
        await new Promise((res, rej) => {
          getReq.onsuccess = e => {
            const cur = e.target.result;
            if (!cur || deleted >= toDelete) return res();
            store.delete(cur.primaryKey);
            deleted++;
            cur.continue();
          };
          getReq.onerror = () => rej(getReq.error);
        });
      }
    });
    tx.oncomplete = () => db.close();
  } catch (err) {
    // IndexedDB might be unavailable in some contexts; avoid throwing
    console.debug('SW log write failed', err && err.message ? err.message : err);
  }
}

async function readAllLogs(limit = 200) {
  try {
    const db = await openLogDB();
    const tx = db.transaction(LOG_STORE, 'readonly');
    const store = tx.objectStore(LOG_STORE);
    const items = [];
    const req = store.openCursor(null, 'prev'); // newest first
    return await new Promise((resolve, reject) => {
      req.onsuccess = e => {
        const cur = e.target.result;
        if (!cur || items.length >= limit) {
          resolve(items);
          db.close();
          return;
        }
        items.push(cur.value);
        cur.continue();
      };
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.debug('SW readAllLogs failed', err && err.message ? err.message : err);
    return [];
  }
}


// Solo almacenamos recursos públicos del mismo origen. Los formularios/API,
// peticiones con credenciales explícitas y documentos con datos en la URL
// nunca se guardan en Cache Storage.
function isPublicStatic(request, url) {
  if (request.headers.has('Authorization') || request.headers.has('Range')) return false;
  if (request.cache === 'no-store') return false;

  const isDocument = request.destination === 'document' || request.mode === 'navigate';
  const isStatic = /\.(?:html|css|m?js|json|webmanifest|xml|txt|svg|webp|avif|png|jpe?g|gif|ico|woff2?|ttf|otf)$/i.test(url.pathname);
  const isDirectoryDocument = isDocument && url.pathname.endsWith('/');
  if (!isStatic && !isDirectoryDocument) return false;

  if (url.search && !isDocument) {
    // Las variantes de versión de los assets son públicas, no cualquier
    // consulta arbitraria que una página pudiera enviar.
    const values = [...url.searchParams.entries()];
    return values.length === 1 && values[0][0] === 'v' &&
      /^[a-z0-9._-]{1,80}$/i.test(values[0][1]);
  }

  if (isDocument && url.search) {
    // Las únicas consultas públicas admitidas son los enlaces de lectura
    // y de galletas compartidas por slug. Nunca cachear parámetros de contacto.
    const sharePage = ['/blog-entry.html', '/fortune_cookie/', '/fortune_cookie/index.html'].includes(url.pathname);
    const values = [...url.searchParams.entries()];
    return sharePage && values.length === 1 && values[0][0] === 'slug' &&
      /^[a-z0-9_-]{1,150}$/i.test(values[0][1]);
  }
  return true;
}

function canStore(response) {
  if (!response || response.status !== 200 || response.type !== 'basic') return false;
  return !/(?:^|,)\s*(?:no-store|private)\b/i.test(response.headers.get('cache-control') || '');
}

async function storeResponse(cache, request, response) {
  if (canStore(response)) {
    await cache.put(request, response);
  } else if (response && (response.status === 404 || response.status === 410 ||
    /(?:^|,)\s*(?:no-store|private)\b/i.test(response.headers.get('cache-control') || ''))) {
    // Si retiramos una publicación o la respuesta deja de ser pública, no
    // queremos volver a mostrar una copia antigua en una futura visita offline.
    await cache.delete(request);
  }
}

async function precache(cache, paths) {
  // Un recurso opcional ausente (p. ej. featured.json) no debe impedir
  // instalar la revisión nueva ni bloquear el resto de la precarga.
  await Promise.allSettled(paths.map(async path => {
    const response = await fetch(path, { cache: 'no-cache' });
    await storeResponse(cache, path, response);
  }));
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(CACHE_NAME);
      await precache(cache, urlsToCache);
      const response = await cache.match('/posts.json');
      if (response) {
        const posts = await response.json();
        const blogPages = Array.isArray(posts)
          ? posts.map(post => post && typeof post.slug === 'string' &&
            /^[a-z0-9_-]+$/i.test(post.slug) ? `/blog/${post.slug}.html` : null).filter(Boolean)
          : [];
        if (blogPages.length) await precache(cache, blogPages);
      }
    } catch (error) {
      console.warn('SW: No se pudieron precachear todos los recursos', error);
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.filter(key => /^site-cache-v\d+$/.test(key) && key !== CACHE_NAME)
        .map(key => caches.delete(key)));
    } catch (error) {
      console.warn('SW: No se pudieron limpiar todas las revisiones antiguas', error);
    }
    await self.clients.claim();
  })());
});

async function offlineResponse(request) {
  try {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);
    if (cached) return cached;
  } catch (error) {
    console.debug('SW: caché no disponible', error);
  }
  const isDocument = request.destination === 'document' || request.mode === 'navigate';
  return new Response(isDocument ? 'Sin conexión. Vuelve a intentarlo cuando recuperes Internet.' : '', {
    status: 503,
    statusText: 'Service Unavailable',
    headers: { 'Content-Type': 'text/plain; charset=utf-8' }
  });
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !['http:', 'https:'].includes(url.protocol)) return;

  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    // Los totales de reacciones y demás API nunca se cachean, tampoco en
    // la caché HTTP del navegador. Sin respuesta antigua si falla la red.
    event.respondWith(fetch(request, { cache: 'no-store' }));
    return;
  }

  if (!isPublicStatic(request, url)) return;

  // Todas las publicaciones y assets de ruta fija (incluidas las imágenes)
  // consultan red primero. no-cache fuerza revalidar también la caché HTTP
  // del navegador, en vez de confiar en una fecha de expiración de un año.
  // Un servidor que ofrezca ETag/Last-Modified puede responder con 304.
  const network = fetch(request, { cache: 'no-cache' });

  // Clonar antes de devolver la respuesta y prolongar el evento hasta
  // completar la escritura. Un fallo de almacenamiento no oculta la red.
  event.waitUntil(network.then(response => {
    const copy = response.clone();
    return caches.open(CACHE_NAME).then(cache => storeResponse(cache, request, copy));
  }).catch(() => {}));
  event.respondWith(network.catch(() => offlineResponse(request)));
});

// Escucha mensajes desde páginas clientes para consultas de logs
self.addEventListener('message', event => {
  const data = event.data || {};
  if (!data || !data.type) return;
  const source = event.source || null;
  if (data.type === 'get-sw-logs') {
    // dev: devolver los últimos logs al cliente que lo solicitó
    readAllLogs(data.limit || 200).then(logs => {
      // responder al cliente por postMessage
      event.source && event.source.postMessage && event.source.postMessage({ type: 'sw-logs', logs });
    });
    return;
  }
  if (data.type === 'clear-sw-logs') {
    // limpiar la store de logs
    openLogDB().then(db => {
      const tx = db.transaction(LOG_STORE, 'readwrite');
      tx.objectStore(LOG_STORE).clear();
      tx.oncomplete = () => db.close();
      event.source && event.source.postMessage && event.source.postMessage({ type: 'sw-logs-cleared' });
    }).catch(() => {
      event.source && event.source.postMessage && event.source.postMessage({ type: 'sw-logs-cleared', ok: false });
    });
    return;
  }
});
