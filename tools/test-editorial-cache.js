const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
const blogEntry = fs.readFileSync(path.join(root, 'js/blog-entry.js'), 'utf8');
const origin = 'https://example.test';

function workerFixture() {
  const listeners = new Map();
  const responses = new Map();
  const cacheMaps = new Map();
  const calls = [];
  let offline = false;
  let brokenStorage = false;
  let installDone = false;
  let claimed = false;
  const requestUrl = request => new URL(typeof request === 'string' ? request : request.url, origin).href;
  const cache = name => {
    if (!cacheMaps.has(name)) cacheMaps.set(name, new Map());
    const map = cacheMaps.get(name);
    return {
      match: async request => map.get(requestUrl(request))?.clone(),
      put: async (request, response) => {
        if (brokenStorage) throw new Error('Storage quota exceeded');
        map.set(requestUrl(request), response.clone());
      },
      delete: async request => map.delete(requestUrl(request))
    };
  };
  // Response.clone in Node normally returns type=default, whereas browsers
  // preserve basic for fetch responses. Model this using a recursive wrapper.
  function withBasic(response) {
    const nativeClone = response.clone.bind(response);
    Object.defineProperty(response, 'type', { value: 'basic' });
    Object.defineProperty(response, 'clone', { value: () => withBasic(nativeClone()) });
    return response;
  }
  const context = {
    URL, Response, Headers, console,
    self: {
      location: { origin },
      addEventListener: (event, fn) => listeners.set(event, fn),
      skipWaiting: async () => { installDone = true; },
      clients: { claim: async () => { claimed = true; } }
    },
    caches: {
      open: async name => cache(name),
      keys: async () => [...cacheMaps.keys()],
      delete: async name => cacheMaps.delete(name)
    },
    fetch: async (request, options) => {
      const url = requestUrl(request);
      calls.push({ url, cache: options?.cache });
      if (offline) throw new Error('Sin red');
      const known = responses.get(url);
      if (!known) return withBasic(new Response('missing', { status: 404 }));
      return withBasic(new Response(known.body, { status: known.status, headers: known.headers }));
    }
  };
  vm.runInNewContext(source, context, { filename: 'sw.js' });
  async function lifecycle(name) {
    const work = [];
    listeners.get(name)({ waitUntil: p => work.push(p) });
    await Promise.all(work);
  }
  async function dispatch(pathOrUrl, options = {}) {
    const promises = [];
    let result;
    const request = {
      url: requestUrl(pathOrUrl), method: 'GET', destination: '', mode: 'same-origin',
      cache: 'default', ...options, headers: new Headers(options.headers || {})
    };
    listeners.get('fetch')({
      request, respondWith: p => { result = p; },
      waitUntil: p => promises.push(p)
    });
    // Simulate the browser using the response while the SW completes cache.put.
    try {
      const finalResponse = result && await result;
      await Promise.all(promises);
      return finalResponse;
    } catch (error) {
      await Promise.all(promises);
      throw error;
    }
  }
  return {
    cache, cacheMaps, calls, dispatch, lifecycle,
    putResponse: (url, body, status = 200, headers = {}) => responses.set(requestUrl(url), { body, status, headers }),
    setOffline: value => { offline = value; },
    setBrokenStorage: value => { brokenStorage = value; },
    getInstallDone: () => installDone, getClaimed: () => claimed
  };
}

async function testWorker() {
  const sw = workerFixture();
  sw.cache('site-cache-v17');
  sw.cache('other-app-cache');
  sw.putResponse('/posts.json', '[{"slug":"la-propuesta"}]');
  sw.putResponse('/blog/la-propuesta.html', '<h1>La propuesta</h1>');
  await sw.lifecycle('install'); // most optional precache resources return 404
  assert.equal(sw.getInstallDone(), true, 'missing optional resource must not stop installation');
  const current = [...sw.cacheMaps.keys()].find(key => /^site-cache-v\d+$/.test(key) && key !== 'site-cache-v17');
  assert.ok(current, 'new site cache created');
  assert.equal(await (await sw.cache(current).match('/blog/la-propuesta.html')).text(), '<h1>La propuesta</h1>');
  await sw.lifecycle('activate');
  assert.equal(sw.getClaimed(), true);
  assert.equal(sw.cacheMaps.has('site-cache-v17'), false);
  assert.equal(sw.cacheMaps.has('other-app-cache'), true);

  // Same URL, new content: the old SW always returned the first picture.
  const image = '/assets/images/authors/elysia.webp';
  sw.putResponse(image, 'old image');
  assert.equal(await (await sw.dispatch(image, { destination: 'image' })).text(), 'old image');
  sw.putResponse(image, 'new image');
  assert.equal(await (await sw.dispatch(image, { destination: 'image' })).text(), 'new image');
  assert.equal(sw.calls.at(-1).cache, 'no-cache');
  sw.setOffline(true);
  assert.equal(await (await sw.dispatch(image, { destination: 'image' })).text(), 'new image');
  assert.equal((await sw.dispatch('/never-loaded.webp')).status, 503);
  sw.setOffline(false);

  // Same route and asset version in returning sessions must revalidate.
  for (const resource of ['/about.html', '/posts-index.json', '/js/contact.js?v=20270101', '/css/styles.css', '/fortune_cookie/data.json']) {
    sw.putResponse(resource, 'v1');
    assert.equal(await (await sw.dispatch(resource)).text(), 'v1');
    sw.putResponse(resource, 'v2');
    assert.equal(await (await sw.dispatch(resource)).text(), 'v2');
    assert.equal(sw.calls.at(-1).cache, 'no-cache');
    sw.setOffline(true);
    assert.equal(await (await sw.dispatch(resource)).text(), 'v2');
    sw.setOffline(false);
  }

  // Removed content isn't resurrected offline.
  sw.putResponse(image, 'gone', 404);
  assert.equal((await sw.dispatch(image)).status, 404);
  sw.setOffline(true);
  assert.equal((await sw.dispatch(image)).status, 503);
  sw.setOffline(false);

  const api = '/api/reactions?slug=la-propuesta';
  await sw.cache(current).put(api, new Response('obsolete totals'));
  sw.putResponse(api, 'fresh totals');
  assert.equal(await (await sw.dispatch(api)).text(), 'fresh totals');
  assert.equal(sw.calls.at(-1).cache, 'no-store');
  sw.setOffline(true);
  await assert.rejects(sw.dispatch(api), /Sin red/);
  sw.setOffline(false);

  // No cross-origin, POST, partial, dynamic, or arbitrary query handling.
  for (const [url, options] of [
    ['https://othersite.test/photo.webp', {}],
    ['/contact.html?email=example%40example.test', { destination: 'document', mode: 'navigate' }],
    ['/about.html?token=secret', { destination: 'document' }],
    ['/posts.json?secret=secret', {}],
    ['/api/submit.php', { method: 'POST' }],
    ['/dynamic.php', {}],
    ['/assets/images/authors/elysia.webp', { headers: { Range: 'bytes=0-55' } }],
    ['/posts.json', { headers: { Authorization: 'Bearer synthetic-token' } }],
    ['/posts.json', { cache: 'no-store' }]
  ]) {
    const count = sw.calls.length;
    assert.equal(await sw.dispatch(url, options), undefined, url);
    assert.equal(sw.calls.length, count, url);
  }

  const share = '/fortune_cookie/?slug=una-galleta';
  sw.putResponse(share, '<html>Fortune</html>');
  assert.equal(await (await sw.dispatch(share, { destination: 'document' })).text(), '<html>Fortune</html>');
  sw.setOffline(true);
  assert.equal(await (await sw.dispatch(share, { destination: 'document' })).text(), '<html>Fortune</html>');
  const unavailable = await sw.dispatch('/uncached.html', { destination: 'document' });
  assert.equal(unavailable.status, 503);
  assert.match(await unavailable.text(), /Sin conexión/);
  sw.setOffline(false);

  // Honor private/no-store response and keep useful online response if storage fails.
  for (const directive of ['private, max-age=300', 'max-age=0, no-store']) {
    sw.putResponse('/about.html', 'public old');
    await sw.dispatch('/about.html');
    sw.putResponse('/about.html', 'not cacheable', 200, { 'Cache-Control': directive });
    assert.equal(await (await sw.dispatch('/about.html')).text(), 'not cacheable');
    sw.setOffline(true);
    assert.equal((await sw.dispatch('/about.html')).status, 503);
    sw.setOffline(false);
  }
  sw.setBrokenStorage(true);
  sw.putResponse('/assets/logo.webp', 'fresh despite quota');
  assert.equal(await (await sw.dispatch('/assets/logo.webp')).text(), 'fresh despite quota');
  console.log('OK: service worker freshness, offline, cleanup and isolation');
}

async function testBlog() {
  let onPageReady;
  const fetched = [];
  const titleEl = { textContent: '' };
  const staleLocalStorage = { getItem: () => { throw new Error('Obsolete localStorage consulted'); } };
  const window = { location: { search: '?slug=nueva', origin, href: origin + '/blog-entry.html?slug=nueva' } };
  const document = {
    addEventListener: (type, fn) => { if (type === 'DOMContentLoaded') onPageReady = fn; },
    body: { dataset: {} }, title: '',
    querySelectorAll: () => [], querySelector: () => null,
    getElementById: id => id === 'entry-title' ? titleEl : null
  };
  const context = {
    window, document, URL, URLSearchParams, console, localStorage: staleLocalStorage,
    fetch: async (url, options) => {
      fetched.push({ url, cache: options.cache });
      return new Response(JSON.stringify([{ slug: 'nueva', titulo: 'Entrada recién publicada', fecha: '2000-01-01' }]), { status: 200 });
    }
  };
  vm.runInNewContext(blogEntry, context, { filename: 'blog-entry.js' });
  await onPageReady();
  assert.equal(titleEl.textContent, 'Entrada recién publicada');
  assert.equal(document.title, 'Entrada recién publicada | La Pluma, el Faro y la Llama');
  assert.equal(fetched.length, 1);
  assert.equal(fetched[0].url, '/posts.json');
  assert.equal(fetched[0].cache, 'no-cache');
  console.log('OK: Diario detail revalidates and ignores legacy postsData');
}

(async () => {
  await testWorker();
  await testBlog();
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
