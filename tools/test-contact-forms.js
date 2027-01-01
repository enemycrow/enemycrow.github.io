'use strict';
// Isolated Chromium test: all requests are intercepted, including reCAPTCHA
// and the two POST endpoints. No production site or email is contacted.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
const origin = 'https://fixture.invalid';

function verifyFooterMarkup(dir = root) {
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) count += verifyFooterMarkup(file);
    else if (entry.isFile() && file.endsWith('.html')) {
      assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /<form\b[^>]*class\s*=\s*["'][^"']*\bnewsletter-form\b/i, path.relative(root, file));
      count++;
    }
  }
  return count;
}

async function fixture(browser, mode, width = 1400, javascriptEnabled = true) {
  const context = await browser.newContext({ javascriptEnabled, serviceWorkers: 'block',
    viewport: { width, height: 850 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const posts = [];
  let postStatus = 200;
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === 'https://www.google.com' && url.pathname === '/recaptcha/api.js') {
      if (mode === 'script-fail') return route.abort();
      return route.fulfill({ contentType: 'text/javascript', body:
        "window.grecaptcha={ready:fn=>window.fixtureCaptchaReady=fn,execute:(_,{action})=>window.fixtureCaptchaFail?Promise.reject(new Error('fixture blocked')):Promise.resolve('fixture-token-'+action)};" });
    }
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/api/recaptcha-site-key.json') {
      return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
    }
    if (url.pathname === '/api/recaptcha-site-key.php') {
      return route.fulfill({ status: mode === 'key-fail' ? 503 : 200,
        contentType: 'application/json', body: JSON.stringify({siteKey: 'fixture-site-key'}) });
    }
    if (['/api/submit.php', '/api/newsletter.php'].includes(url.pathname)) {
      posts.push({ method: request.method(), path: url.pathname, query: url.search, body: request.postData() || '' });
      return route.fulfill({ status: postStatus, contentType: 'application/json', body: '{"ok":true}' });
    }
    if (request.method() !== 'GET' || url.pathname.startsWith('/api/')) return route.abort();
    const file = path.resolve(root, '.' + url.pathname);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      return route.fulfill({ status: 404, body: '' });
    }
    return route.fulfill({ path: file });
  });
  return { context, page, posts, setPostStatus: value => { postStatus = value; } };
}

async function ready(f) {
  await f.page.waitForFunction(() => typeof window.fixtureCaptchaReady === 'function');
  assert.equal(await f.page.locator('#contactForm button[type="submit"]').isDisabled(), true);
  assert.equal(await f.page.locator('#newsletterForm button[type="submit"]').isDisabled(), true);
  // Even a synthetic submit event before readiness must be cancelled.
  for (const id of ['contactForm', 'newsletterForm']) {
    assert.equal(await f.page.evaluate(id => document.getElementById(id)
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })), id), false);
  }
  assert.equal(f.posts.length, 0);
  await f.page.evaluate(() => window.fixtureCaptchaReady());
  await f.page.waitForFunction(() => !document.querySelector('#contactForm fieldset').disabled
    && !document.querySelector('#newsletterForm fieldset').disabled);
}

async function main() {
  console.log('Páginas y plantillas sin formulario incompleto en el pie:', verifyFooterMarkup());
  const browser = await chromium.launch({ headless: true });
  try {
    const noJs = await fixture(browser, 'ok', 390, false);
    await noJs.page.goto(origin + '/books.html');
    const link = noJs.page.locator('.footer-newsletter a').first();
    assert.equal(await link.getAttribute('href'), '/contact.html#newsletter-section');
    await link.click();
    await noJs.page.waitForURL(origin + '/contact.html#newsletter-section');
    for (const id of ['contactForm', 'newsletterForm']) {
      assert.equal(await noJs.page.locator('#' + id).getAttribute('method'), 'post');
      assert.equal(await noJs.page.locator('#' + id + ' button[type="submit"]').isDisabled(), true);
      assert.equal(await noJs.page.locator('#' + id + ' input[type="email"]').isDisabled(), true);
    }
    assert.equal(noJs.posts.length, 0);
    await noJs.context.close();

    for (const mode of ['key-fail', 'script-fail']) {
      const failed = await fixture(browser, mode);
      await failed.page.goto(origin + '/contact.html');
      for (const id of ['contactForm', 'newsletterForm']) {
        await failed.page.waitForFunction(id => document.getElementById(id + 'Status').textContent.includes('No pudimos cargar'), id);
        assert.equal(await failed.page.locator('#' + id + ' button[type="submit"]').isDisabled(), true);
        assert.match(await failed.page.locator('#' + id + 'Status').innerText(), /no se ha enviado información/i);
      }
      assert.equal(failed.posts.length, 0);
      assert.equal(failed.page.url(), origin + '/contact.html');
      await failed.context.close();
    }

    const f = await fixture(browser, 'ok', 390);
    const page = f.page;
    await page.goto(origin + '/contact.html');
    await ready(f);
    await page.locator('#name').fill('Persona de prueba');
    await page.locator('#email').fill('fixture@example.invalid');
    await page.locator('#subject').fill('Prueba aislada');
    await page.locator('#message').fill('Mensaje ficticio, nunca enviado.');
    assert.equal(await page.locator('#privacy').evaluate(input => input.validity.valueMissing), true);
    await page.locator('#contactForm button[type="submit"]').click();
    assert.equal(f.posts.length, 0);
    await page.locator('#privacy').check();
    await page.evaluate(() => { window.fixtureCaptchaFail = true; });
    await page.locator('#contactForm button[type="submit"]').click();
    await page.waitForFunction(() => document.getElementById('contactFormStatus').textContent.includes('No pudimos completar'));
    assert.equal(f.posts.length, 0);
    assert.equal(await page.locator('#email').inputValue(), 'fixture@example.invalid');

    await page.evaluate(() => { window.fixtureCaptchaFail = false; });
    f.setPostStatus(503);
    await page.locator('#contactForm button[type="submit"]').click();
    await page.waitForFunction(() => document.getElementById('contactFormStatus').textContent.includes('No pudimos confirmar'));
    assert.equal(f.posts.length, 1);
    assert.equal(await page.locator('#email').inputValue(), 'fixture@example.invalid');
    f.setPostStatus(200);
    // A second simultaneous submit cannot send a duplicate.
    await page.evaluate(() => {
      const form = document.getElementById('contactForm');
      form.requestSubmit();
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(() => document.getElementById('contactFormStatus').textContent.includes('Mensaje enviado con éxito'));
    assert.equal(f.posts.length, 2);
    assert.equal(await page.locator('#email').inputValue(), '');
    for (const request of f.posts) {
      assert.equal(request.method, 'POST');
      assert.equal(request.path, '/api/submit.php');
      assert.equal(request.query, '');
      assert.match(request.body, /fixture@example.invalid/);
      assert.match(request.body, /fixture-token-submit/);
    }

    await page.locator('#nl-name').fill('Suscriptor de prueba');
    await page.locator('#nl-email').fill('newsletter@example.invalid');
    assert.equal(await page.locator('#nl-privacy').evaluate(input => input.validity.valueMissing), true);
    await page.locator('#newsletterForm button[type="submit"]').click();
    assert.equal(f.posts.length, 2);
    await page.locator('#nl-privacy').check();
    await page.locator('#newsletterForm button[type="submit"]').click();
    await page.waitForFunction(() => document.getElementById('newsletterFormStatus').textContent.includes('Gracias por suscribirte'));
    assert.equal(f.posts.length, 3);
    const newsletter = f.posts[2];
    assert.equal(newsletter.method, 'POST');
    assert.equal(newsletter.path, '/api/newsletter.php');
    assert.equal(newsletter.query, '');
    assert.match(newsletter.body, /newsletter@example.invalid/);
    assert.match(newsletter.body, /fixture-token-newsletter/);
    assert.equal(await page.locator('#nl-email').inputValue(), '');
    assert.equal(page.url(), origin + '/contact.html');
    await f.context.close();
    console.log('Chromium de escritorio y móvil: CTA sin JavaScript, protección previa, errores de clave/script/token y servidor, POST aislado y envío único OK.');
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
