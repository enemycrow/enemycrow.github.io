// Actual page markup/styles/scripts in a Chromium browser, no network or live site writes.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const origin = 'https://site-navigation.test';
const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml' };

async function openPage(browser, contextOptions, file) {
  const context = await browser.newContext({ ...contextOptions, serviceWorkers: 'block' });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const full = path.resolve(root, '.' + decodeURIComponent(url.pathname));
    if (!full.startsWith(root + path.sep)) return route.abort();
    try {
      await route.fulfill({ body: await fs.readFile(full), contentType: mime[path.extname(full)] || 'application/octet-stream' });
    } catch {
      await route.fulfill({ status: 404, body: 'Not found' });
    }
  });
  const page = await context.newPage();
  await page.goto(origin + '/' + file, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-nav-managed]').waitFor({ state: 'attached' });
  return { page, context };
}

function navParts(page) {
  const navbar = page.locator('nav.navbar');
  return { navbar, hamburger: navbar.locator('.mobile-menu'), links: navbar.locator('.nav-links'),
    toggle: navbar.getByRole('button', { name: 'Diario' }), submenu: navbar.locator('.nav-submenu'),
    blog: navbar.locator('.nav-submenu a').first() };
}

async function assertSubmenu(nav, opened) {
  assert.equal(await nav.toggle.getAttribute('aria-expanded'), String(opened), 'toggle ARIA');
  assert.equal(await nav.submenu.getAttribute('aria-hidden'), String(!opened), 'submenu ARIA');
  assert.equal(await nav.submenu.isVisible(), opened, 'submenu CSS visibility');
  assert.equal(await nav.submenu.evaluate(el => el.hidden), !opened, 'submenu hidden property');
  assert.equal(await nav.navbar.getByRole('link', { name: 'Galletas de la Fortuna' }).count(), Number(opened), 'submenu accessible link');
  assert.equal(await nav.toggle.getAttribute('aria-controls'), await nav.submenu.getAttribute('id'), 'submenu relationship');
}

async function desktop(browser) {
  const { page, context } = await openPage(browser, { viewport: { width: 1348, height: 900 } }, 'shop.html');
  try {
    const nav = navParts(page);
    await assertSubmenu(nav, false);
    // Reproduce the audit: hover then real click must not leave visible links marked hidden.
    await nav.toggle.hover();
    await assertSubmenu(nav, true);
    await nav.toggle.click();
    await assertSubmenu(nav, true);
    // A click pins the disclosure; pointer leaving alone must not close it.
    await page.mouse.move(700, 700);
    await page.waitForTimeout(350);
    await assertSubmenu(nav, true);
    await nav.toggle.click();
    await assertSubmenu(nav, false);
    // Closing while the trigger remains hovered and focused must not re-open by CSS.
    assert.equal(await nav.toggle.evaluate(el => document.activeElement === el), true);
    await nav.toggle.press('Enter');
    await assertSubmenu(nav, true);
    await page.keyboard.press('Tab');
    assert.equal(await nav.blog.evaluate(el => document.activeElement === el), true);
    await page.keyboard.press('Escape');
    await assertSubmenu(nav, false);
    assert.equal(await nav.toggle.evaluate(el => document.activeElement === el), true);
    // A purely hovered disclosure closes on leave and Escape.
    await page.mouse.move(700, 700);
    await nav.toggle.hover();
    await assertSubmenu(nav, true);
    await page.mouse.move(700, 700);
    await nav.submenu.waitFor({ state: 'hidden' });
    await assertSubmenu(nav, false);
    await nav.toggle.hover();
    await page.keyboard.press('Escape');
    await assertSubmenu(nav, false);
    // Outside click closes a pinned disclosure.
    await page.mouse.move(700, 700);
    await nav.toggle.click();
    await page.locator('h1').first().click();
    await assertSubmenu(nav, false);
    console.log('PASS shop desktop: pointer, click pin/close, keyboard focus, Escape, outside click, visible/ARIA state.');
  } finally { await context.close(); }
}

async function mobile(browser, file, label, legacy) {
  const { page, context } = await openPage(browser, {
    viewport: { width: 390, height: 600 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1
  }, file);
  try {
    const nav = navParts(page);
    assert.equal(await nav.hamburger.getAttribute('aria-label'), label);
    assert.equal(await nav.hamburger.getAttribute('aria-controls'), await nav.links.getAttribute('id'));
    assert.equal(await nav.links.isVisible(), false);
    if (legacy) assert.equal(await nav.hamburger.getAttribute('tabindex'), '0');
    await nav.hamburger.focus();
    await page.keyboard.press('Enter');
    assert.equal(await nav.hamburger.getAttribute('aria-expanded'), 'true');
    assert.equal(await nav.links.isVisible(), true);
    // Tab reaches the first item; Escape returns focus to the opener.
    await page.keyboard.press('Tab');
    assert.equal(await nav.links.locator('a').first().evaluate(el => document.activeElement === el), true);
    await page.keyboard.press('Escape');
    assert.equal(await nav.links.isVisible(), false);
    assert.equal(await nav.hamburger.evaluate(el => document.activeElement === el), true);
    // Both legacy and native mobile buttons support Space.
    await page.keyboard.press('Space');
    assert.equal(await nav.links.isVisible(), true);
    await nav.toggle.focus();
    await page.keyboard.press('Space');
    await assertSubmenu(nav, true);
    await page.keyboard.press('Tab');
    assert.equal(await nav.blog.evaluate(el => document.activeElement === el), true);
    await page.keyboard.press('Escape');
    await assertSubmenu(nav, false);
    assert.equal(await nav.links.isVisible(), true);
    assert.equal(await nav.toggle.evaluate(el => document.activeElement === el), true);
    await page.keyboard.press('Escape');
    assert.equal(await nav.links.isVisible(), false);
    assert.equal(await nav.hamburger.getAttribute('aria-expanded'), 'false');
    // Touchscreen: the close control remains above the full-screen overlay.
    await nav.hamburger.tap();
    await nav.toggle.tap();
    await assertSubmenu(nav, true);
    await nav.hamburger.tap();
    assert.equal(await nav.links.isVisible(), false);
    await nav.hamburger.tap();
    await nav.toggle.tap();
    await assertSubmenu(nav, true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no viewport overflow');
    // Navigation links remain real links.
    await Promise.all([page.waitForURL(origin + '/blog.html'), nav.blog.tap()]);
    console.log('PASS ' + file + ' mobile: ' + (legacy ? 'legacy' : 'native') + ' opener, touch, Enter/Space, tab order, Escape, click-through.');
  } finally { await context.close(); }
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    await desktop(browser);
    await mobile(browser, 'shop.html', 'Abrir menú', true);
    await mobile(browser, 'index.html', 'Menú principal', false);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
