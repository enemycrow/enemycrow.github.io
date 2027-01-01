// Browser regression on the real fortune HTML, CSS, data and artwork.
// All requests are intercepted and served from the checkout; no live traffic,
// real clipboard access, or production storage.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const origin = 'https://fortune-test.invalid';
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp', '.png': 'image/png', '.mp3': 'audio/mpeg'
};

async function exists(file) {
  try { await fs.access(file); return true; } catch { return false; }
}

async function openFortune(browser, fortune, data, options = {}) {
  const context = await browser.newContext({
    viewport: options.viewport || { width: 1280, height: 800 },
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
    ...(options.mobile ? { isMobile: true, hasTouch: true } : {})
  });
  const requested = [];
  const blockedScene = options.blockScene || null;
  await context.addInitScript(({ seen }) => {
    if (seen) localStorage.setItem('seenFortunes', JSON.stringify(seen));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text) => { window.__copiedFortune = text; } }
    });
  }, { seen: options.seen });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    requested.push(url.pathname);
    if (blockedScene && url.pathname === '/fortune_cookie/assets/fortune/' + blockedScene) {
      return route.fulfill({ status: 404, body: 'Simulated missing scene' });
    }
    if (options.blockMascot && url.pathname === '/fortune_cookie/mascots/' + fortune.personaje + '.png') {
      return route.fulfill({ status: 404, body: 'Simulated missing mascot' });
    }
    if (options.slowScene && url.pathname.endsWith(options.slowScene)) {
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    const relative = url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname;
    const full = path.resolve(root, '.' + decodeURIComponent(relative));
    if (!full.startsWith(root + path.sep)) return route.abort();
    try {
      await route.fulfill({ body: await fs.readFile(full), contentType: mime[path.extname(full)] || 'application/octet-stream' });
    } catch {
      await route.fulfill({ status: 404, body: 'Not found' });
    }
  });
  const page = await context.newPage();
  await page.goto(origin + '/fortune_cookie/?slug=' + fortune.slug, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(expected => {
    return !document.getElementById('cookieButton').disabled &&
      document.getElementById('fortuneAuthor').textContent.includes(expected);
  }, fortune.personaje);
  assert.equal(await page.locator('#fortune-panel').getAttribute('aria-hidden'), 'true', 'Shared slug must not auto-open');
  return { context, page, requested };
}

async function reveal(page, fortune) {
  await page.locator('#cookieButton').click();
  await page.waitForFunction(() => document.getElementById('fortune-panel').getAttribute('aria-hidden') === 'false');
  assert.equal(await page.locator('#cookieButton').getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('#fortuneMessage p').textContent(), '“' + fortune.mensaje + '”');
  assert.equal(await page.locator('#fortuneAuthor').textContent(), '— ' + fortune.personaje);
}

async function assertArt(page, src, alt) {
  await page.waitForFunction(expected => {
    const img = document.getElementById('fortuneImage');
    return img.getAttribute('src') === expected && img.complete && img.naturalWidth > 0 && !img.hidden;
  }, src);
  assert.equal(await page.locator('#fortuneImage').getAttribute('alt'), alt);
  assert.equal(await page.locator('#fortuneImageWrapper .fallback-text').count(), 0);
}

async function main() {
  const data = JSON.parse(await fs.readFile(path.join(root, 'fortune_cookies.json'), 'utf8'));
  assert.ok(data.length > 0);
  assert.equal(new Set(data.map(f => f.slug)).size, data.length);
  const sceneFortune = data.find(f => f.slug === 'marsheeall-fortune1');
  const missingFortune = data.find(f => f.slug === 'tulipretty-fortune41');
  const slowFortune = data.find(f => f.slug === 'marsheeall-fortune2');
  assert.ok(sceneFortune && missingFortune && slowFortune);

  // Test existing artwork without preventing the author from adding new scenes.
  assert.ok(await exists(path.join(root, 'fortune_cookie/assets/fortune', sceneFortune.imagen)));
  assert.ok(await exists(path.join(root, 'fortune_cookie/mascots', missingFortune.personaje + '.png')));

  const browser = await chromium.launch();
  try {
    {
      // Shared slug, real scene, synthetic copy, and deterministic unseen rotation.
      const seen = data.filter(f => ![sceneFortune.id, missingFortune.id].includes(f.id)).map(f => f.id);
      const { context, page, requested } = await openFortune(browser, sceneFortune, data, { seen, blockScene: missingFortune.imagen });
      await reveal(page, sceneFortune);
      await assertArt(page, '/fortune_cookie/assets/fortune/' + sceneFortune.imagen,
        'Ilustración de la fortuna de ' + sceneFortune.personaje);
      assert.ok(requested.includes('/fortune_cookie/assets/fortune/' + sceneFortune.imagen));
      assert.ok(!requested.some(p => p.startsWith('/assets/fortune/')));
      await page.locator('#shareFortune').click();
      const copied = await page.evaluate(() => window.__copiedFortune);
      assert.ok(copied.includes(sceneFortune.mensaje) && copied.includes('slug=' + sceneFortune.slug));
      await page.locator('#anotherFortune').click();
      await page.waitForFunction(() => !document.getElementById('cookieButton').disabled);
      assert.equal(new URL(page.url()).searchParams.get('slug'), missingFortune.slug);
      assert.equal(await page.locator('#fortune-panel').getAttribute('aria-hidden'), 'true');
      await reveal(page, missingFortune);
      await assertArt(page, '/fortune_cookie/mascots/' + missingFortune.personaje + '.png',
        'Mascota de ' + missingFortune.personaje);
      const seenAfter = await page.evaluate(() => JSON.parse(localStorage.getItem('seenFortunes')));
      assert.ok(seenAfter.includes(sceneFortune.id) && seenAfter.includes(missingFortune.id));
      await context.close();
      console.log('PASS desktop: scene, copy share, unseen rotation and mascot fallback');
    }
    {
      const { context, page, requested } = await openFortune(browser, missingFortune, data, {
        viewport: { width: 390, height: 700 }, mobile: true, blockScene: missingFortune.imagen
      });
      await reveal(page, missingFortune);
      await assertArt(page, '/fortune_cookie/mascots/' + missingFortune.personaje + '.png',
        'Mascota de ' + missingFortune.personaje);
      assert.ok(requested.includes('/fortune_cookie/assets/fortune/' + missingFortune.imagen), 'Try new scenes before falling back');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
      await context.close();
      console.log('PASS mobile 390px: original mascot fallback and no horizontal overflow');
    }
    {
      const { context, page } = await openFortune(browser, missingFortune, data, { blockMascot: true, blockScene: missingFortune.imagen });
      await reveal(page, missingFortune);
      assert.equal(await page.locator('#fortuneImage').getAttribute('src'), null);
      assert.equal(await page.locator('#fortuneImage').isVisible(), false);
      assert.match(await page.locator('#fortuneImageWrapper .fallback-text').textContent(), /no disponible/);
      await context.close();
      console.log('PASS: text fallback when both scene and mascot fail');
    }
    {
      const { context, page } = await openFortune(browser, sceneFortune, data, { slowScene: slowFortune.imagen, blockScene: missingFortune.imagen });
      await page.evaluate(async ({ slow, next }) => {
        const module = await import('/fortune_cookie/fortune.js?v=6');
        const old = module.renderFortune(slow, { reset: true });
        const latest = module.renderFortune(next, { reset: true });
        await Promise.all([old, latest]);
      }, { slow: slowFortune, next: missingFortune });
      await reveal(page, missingFortune);
      await assertArt(page, '/fortune_cookie/mascots/' + missingFortune.personaje + '.png',
        'Mascota de ' + missingFortune.personaje);
      assert.equal(await page.locator('#fortuneAvatarImage').getAttribute('src'), '/fortune_cookie/mascots/' + missingFortune.personaje + '.png');
      await context.close();
      console.log('PASS: late image/author results cannot overwrite a newer fortune');
    }
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
