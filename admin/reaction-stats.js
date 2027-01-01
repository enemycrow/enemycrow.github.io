'use strict';

// Estadísticas de sólo lectura para el panel editorial local. El catálogo
// se toma del sitio publicado, nunca de borradores del editor local.
const ORIGIN = 'https://plumafarollama.com';
const KEYS = ['toco', 'sumergirme', 'personajes', 'mundo', 'lugares'];
const SEGMENT = /^[a-z0-9_-]+$/i;
const BATCH_SIZE = 20;
const TTL = 60_000;

function segment(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 150 && SEGMENT.test(value);
}
function chileDate(now) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
function normalizeTotals(totals) {
  if (!totals || !KEYS.every(key => (typeof totals[key] === 'number' || typeof totals[key] === 'string' && /^\d+$/.test(totals[key])) && Number.isSafeInteger(Number(totals[key])) && Number(totals[key]) >= 0)) {
    throw new Error('La API devolvió contadores inválidos.');
  }
  return Object.fromEntries(KEYS.map(key => [key, Number(totals[key])]));
}
async function json(fetcher, path) {
  // Todas las rutas se construyen aquí, nunca desde parámetros del visitante.
  const response = await fetcher(ORIGIN + path, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error('El sitio devolvió HTTP ' + response.status + '.');
  return response.json();
}
async function loadCatalog(fetcher, now) {
  const [posts, books] = await Promise.all([
    json(fetcher, '/posts-index.json'),
    json(fetcher, '/assets/books/books_index.json')
  ]);
  if (!Array.isArray(posts) || !Array.isArray(books)) throw new Error('El catálogo publicado no está disponible.');
  const today = chileDate(now);
  const entries = [];
  for (const post of posts) {
    if (!segment(post.slug) || typeof post.fecha !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(post.fecha) || post.fecha > today) continue;
    const works = Array.isArray(post.categoria_libros) ? post.categoria_libros.filter(x => typeof x === 'string' && x.trim()) : [];
    entries.push({ slug: post.slug, type: 'Diario', title: String(post.titulo || post.slug), author: String(post.autor || 'Sin autor'), work: works.join(' / ') || 'Diario general', url: '/blog/' + post.slug + '.html' });
  }
  // Las rutas de capítulos publicadas usan el prefijo de dos dígitos,
  // no sólo el slug literario (igual que reading-gamification.js).
  for (const book of books) {
    const dir = book.dir;
    const canonical = book.metadata?.slug || (typeof dir === 'string' ? dir.toLowerCase() : '');
    if (!segment(dir) || !segment(canonical)) throw new Error('Índice de libros inválido.');
    const chapters = await json(fetcher, '/assets/books/' + encodeURIComponent(dir) + '/chapters_manifest.json');
    if (!Array.isArray(chapters)) throw new Error('Índice de capítulos inválido.');
    for (const chapter of chapters) {
      const order = Number(chapter.order);
      if (!Number.isSafeInteger(order) || order < 1 || !segment(chapter.slug)) continue;
      const name = String(order).padStart(2, '0') + '-' + chapter.slug;
      const slug = 'books/' + canonical + '/' + name;
      if (slug.length > 255) continue;
      entries.push({ slug, type: 'Capítulo', title: String(chapter.title || chapter.slug), author: String(book.metadata?.author || 'Sin autor'), work: String(book.metadata?.title || canonical), url: '/' + slug + '.html' });
    }
  }
  return [...new Map(entries.map(entry => [entry.slug, entry])).values()];
}
async function loadSnapshot(fetcher = fetch, now = new Date()) {
  const entries = await loadCatalog(fetcher, now);
  const counts = new Map();
  for (let i = 0; i < entries.length; i += BATCH_SIZE) {
    const slugs = entries.slice(i, i + BATCH_SIZE).map(entry => entry.slug);
    const data = await json(fetcher, '/api/reactions?slugs=' + encodeURIComponent(slugs.join(',')));
    // No confundir una respuesta antigua o incompleta con cero reacciones.
    if (data.ok !== true || !Array.isArray(data.items) || data.items.length !== slugs.length) throw new Error('El sitio todavía no confirma la consulta por lote. Comprueba el despliegue.');
    for (const row of data.items) {
      if (!slugs.includes(row.slug) || counts.has(row.slug)) throw new Error('Respuesta de reacciones incompleta.');
      counts.set(row.slug, normalizeTotals(row.totals));
    }
    if (!slugs.every(slug => counts.has(slug))) throw new Error('Faltan contadores de publicaciones.');
  }
  return { ok: true, asOf: new Date().toISOString(), entries: entries.map(entry => ({ ...entry, totals: counts.get(entry.slug) })) };
}
function createSnapshotReader(fetcher = fetch) {
  let cached, expires = 0, pending;
  return function readSnapshot() {
    if (cached && Date.now() < expires) return Promise.resolve(cached);
    if (pending) return pending;
    pending = loadSnapshot(fetcher).then(value => {
      cached = value;
      expires = Date.now() + TTL;
      return value;
    }).finally(() => { pending = null; });
    return pending;
  };
}
module.exports = { loadCatalog, loadSnapshot, createSnapshotReader, normalizeTotals, KEYS };
