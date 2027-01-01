'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { loadSnapshot, normalizeTotals, KEYS, createSnapshotReader, REFRESH_MS } = require('../admin/reaction-stats');
const fixtureToken = 'test-only-not-a-real-token';
const empty = () => Object.fromEntries(KEYS.map(k => [k, 0]));
const posts = Array.from({ length: 21 }, (_, i) => ({
  slug: 'fixture-' + i, fecha: '2020-01-01', titulo: 'Entrada ' + i,
  autor: 'Lauren Cuervo', categoria_libros: ['Obra de prueba']
}));
posts.push({ slug: 'future-draft', fecha: '2099-01-01', titulo: 'Futura', autor: 'Autor' });
const books = [{ dir: 'Fixture-Book', metadata: { slug: 'fixture-book', title: 'Libro de prueba', author: 'A.C. Elysia' }, chapters: 1 }];
const calls = [];
const makeFixture = () => async (input, options) => {
  const url = new URL(input);
  assert.equal(url.origin, 'https://plumafarollama.com');
  assert.equal(options.redirect, 'error');
  if (url.pathname === '/posts-index.json') return Response.json(posts);
  if (url.pathname === '/assets/books/books_index.json') return Response.json(books);
  if (url.pathname === '/assets/books/Fixture-Book/chapters_manifest.json') return Response.json([{ order: 1, slug: 'capitulo', title: 'Capítulo uno' }]);
  if (url.pathname === '/api/reactions') {
    const slugs = url.searchParams.get('slugs').split(',');
    assert.ok(slugs.length <= 20);
    assert.ok(!slugs.includes('future-draft'));
    calls.push(slugs);
    return Response.json({ ok: true, items: slugs.map(slug => ({
      slug, totals: { ...empty(), toco: slug === 'fixture-0' ? 2 : slug === 'books/fixture-book/01-capitulo' ? 3 : 0 }
    })) });
  }
  throw new Error('Unexpected external request: ' + url.pathname);
};

if (process.argv.includes('--serve')) {
  // Only this child process intercepts published-site GETs. No production
  // votes, messages, credentials or database are used by the test.
  global.fetch = makeFixture();
  process.env.ADMIN_TOKEN = fixtureToken;
  require('../admin/server');
} else {
  async function unit() {
    const result = await loadSnapshot(makeFixture(), new Date('2027-01-01T23:30:00Z'));
    assert.equal(result.entries.length, 22);
    assert.deepEqual(calls.map(x => x.length), [20, 2]);
    const chapter = result.entries.find(x => x.type === 'Capítulo');
    assert.equal(chapter.slug, 'books/fixture-book/01-capitulo');
    assert.equal(chapter.work, 'Libro de prueba');
    assert.equal(chapter.totals.toco, 3);
    assert.equal(result.entries.reduce((s,e) => s + e.totals.toco, 0), 5);
    await assert.rejects(loadSnapshot(async (url, opts) => url.includes('/api/reactions') ?
      Response.json({ ok: true, totals: empty() }) : makeFixture()(url, opts)), /no confirma/);
    assert.throws(() => normalizeTotals({ ...empty(), toco: null }), /inválidos/);
    assert.throws(() => normalizeTotals({ ...empty(), toco: -1 }), /inválidos/);
    const read = createSnapshotReader(makeFixture());
    const [one, two] = await Promise.all([read(), read()]);
    assert.equal(one, two);
    assert.equal(await read(), one);
    // Reproduce the real catalog size and the original four refreshes / five
    // minutes finding using an injected clock. No waits or production API.
    let now = Date.parse('2027-01-01T23:00:00Z');
    let batchRequests = 0;
    let limited = false;
    const largePosts = Array.from({ length: 140 }, (_, i) => ({
      slug: 'large-' + i, fecha: '2020-01-01', titulo: 'Entrada ' + i, autor: 'Lauren Cuervo'
    }));
    const largeFetcher = async (url, opts) => {
      if (url.endsWith('/posts-index.json')) return Response.json(largePosts);
      if (url.includes('/api/reactions?')) {
        batchRequests++;
        if (limited) return Response.json({ok:false,code:'RATE_LIMIT'}, { status:429, headers:{'Retry-After':'600'} });
      }
      return makeFixture()(url, opts);
    };
    const readLarge = createSnapshotReader(largeFetcher, () => now);
    const first = await readLarge();
    assert.equal(first.entries.length, 141);
    assert.equal(batchRequests, 8);
    for (let minute = 1; minute <= 5; minute++) {
      now += 60_000;
      assert.equal(await readLarge(), first);
      assert.equal(batchRequests, 8);
    }
    now += 60_000;
    const second = await readLarge();
    assert.equal(batchRequests, 16);
    assert.notEqual(second, first);
    now += REFRESH_MS;
    limited = true;
    const old = await readLarge();
    assert.equal(batchRequests, 17);
    assert.equal(old.stale, true);
    assert.equal(old.rateLimited, true);
    assert.equal(old.asOf, second.asOf);
    assert.deepEqual(old.entries, second.entries);
    assert.equal(Date.parse(old.retryAt), now + 600_000);
    now += REFRESH_MS + 1;
    assert.equal((await readLarge()).stale, true);
    assert.equal(batchRequests, 17);
    now += 600_000 - REFRESH_MS;
    limited = false;
    assert.equal((await readLarge()).stale, undefined);
    assert.equal(batchRequests, 25);
    limited = true;
    const noCache = createSnapshotReader(largeFetcher, () => now);
    await assert.rejects(noCache(), err => err.code === 'RATE_LIMIT' && Date.parse(err.retryAt) === now + 600_000);
    assert.equal(batchRequests, 26);
    await assert.rejects(noCache(), err => err.code === 'RATE_LIMIT');
    assert.equal(batchRequests, 26);
    console.log('PASS 141-entry snapshot: 8 calls per six minutes; 429 retains confirmed data and honors Retry-After, including cold start.');
    console.log('PASS catalog, 20-item batches, public chapter slug, real totals, incomplete/error states and cache.');
  }
  async function nodeRoute() {
    // Inject only the fixture DB for this route, never a real config.
    const dbPath = require.resolve('../server/db');
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: {
      getPool: () => ({ execute: async (query, params) => {
        assert.ok(query.includes('reactions_totals'));
        assert.ok(query.includes('?'));
        return [params.includes('fixture-0') ? [{ slug: 'fixture-0', ...empty(), toco: 2 }] : []];
      } })
    }};
    const app = require('express')();
    app.use('/api/reactions', require('../server/routes/reactions'));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
      const base = 'http://127.0.0.1:' + server.address().port + '/api/reactions?';
      const response = await fetch(base + 'slugs=fixture-0,books/fixture-book/01-capitulo');
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const data = await response.json();
      assert.deepEqual(data.items.map(item => item.totals.toco), [2,0]);
      assert.equal((await fetch(base + 'slugs=' + encodeURIComponent(Array(21).fill('x').join(',')))).status, 400);
      assert.equal((await fetch(base + 'slugs=' + encodeURIComponent("x');DROP--"))).status, 400);
      assert.equal((await fetch(base + 'slugs=x&slug=x')).status, 400);
    } finally { await new Promise(resolve => server.close(resolve)); }
    console.log('PASS Node batch route uses only parameterized public totals and validates input.');
  }
  async function browser() {
    const { chromium } = require('playwright');
    const child = spawn(process.execPath, [__filename, '--serve'], { stdio: 'inherit' });
    const origin = 'http://127.0.0.1:3000';
    const browser = await chromium.launch();
    try {
      let ready = false;
      for (let i = 0; i < 50; i++) {
        try { if ((await fetch(origin + '/')).ok) { ready = true; break; } } catch (_) {}
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.ok(ready, 'admin did not start');
      assert.equal((await fetch(origin + '/reaction-stats')).status, 401);
      assert.equal((await fetch(origin + '/reaction-stats', { headers: { 'x-admin-token': 'bad' } })).status, 401);
      for (const viewport of [{width: 1280, height: 900}, {width: 390, height: 700}]) {
        const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
        await context.addInitScript(token => { if (location.hostname === '127.0.0.1') sessionStorage.setItem('adminToken', token); }, fixtureToken);
        await context.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
        const page = await context.newPage();
        await page.goto(origin + '/');
        await page.getByRole('button', { name: 'Estadísticas', exact: true }).click();
        await page.locator('#stats-results').waitFor({state:'visible'});
        assert.match(await page.locator('#stats-kpis .stats-kpi').first().innerText(), /5\s*Reacciones activas/);
        assert.equal(await page.locator('#stats-rows-body tr').count(), 22);
        await page.locator('#stats-type').selectOption({ label: 'Capítulo' });
        assert.match(await page.locator('#stats-kpis .stats-kpi').first().innerText(), /3\s*Reacciones activas/);
        assert.equal(await page.locator('#stats-rows-body tr').count(), 1);
        assert.match(await page.locator('#stats-rows-body').innerText(), /Capítulo uno/);
        await page.locator('#stats-type').selectOption('');
        await page.locator('#stats-author').selectOption('Lauren Cuervo');
        assert.match(await page.locator('#stats-kpis .stats-kpi').first().innerText(), /2\s*Reacciones activas/);
        await page.locator('#stats-search').fill('inexistente');
        assert.match(await page.locator('#stats-rows-body').innerText(), /Sin publicaciones/);
        await page.locator('#stats-search').fill('');
        await page.locator('#stats-author').selectOption('');
        await page.route('**/reaction-stats', route => route.fulfill({status:502,contentType:'application/json',body:JSON.stringify({ok:false,error:'fixture offline'})}));
        await page.locator('#stats-refresh').click();
        await page.locator('#stats-status[data-error="true"]').waitFor();
        assert.match(await page.locator('#stats-status').innerText(), /última consulta válida/);
        assert.match(await page.locator('#stats-kpis .stats-kpi').first().innerText(), /5\s*Reacciones activas/);
        const last = await (await fetch(origin + '/reaction-stats', { headers: { 'x-admin-token': fixtureToken } })).json();
        await page.unroute('**/reaction-stats');
        await page.route('**/reaction-stats', route => route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({ ...last, stale:true, rateLimited:true, retryAt:new Date(Date.now()+600000).toISOString() })}));
        await page.locator('#stats-refresh').click();
        await page.locator('#stats-status[data-error="true"]').waitFor();
        assert.match(await page.locator('#stats-status').innerText(), /límite temporal de consultas/);
        assert.match(await page.locator('#stats-status').innerText(), /última consulta válida/);
        assert.match(await page.locator('#stats-kpis .stats-kpi').first().innerText(), /5\s*Reacciones activas/);
        // Tables scroll internally; the page never requires horizontal scrolling.
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        await context.close();
      }
      console.log('PASS actual admin localhost: token required, desktop/mobile, filters, totals, error preserves prior confirmed data.');
    } finally {
      await browser.close();
      child.kill();
    }
  }
  (async () => { await unit(); await nodeRoute(); if (process.argv.includes('--browser')) await browser(); })().catch(err => { console.error(err); process.exitCode = 1; });
}
