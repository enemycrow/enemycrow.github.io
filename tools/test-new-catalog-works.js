'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname,'..');
const origin = 'https://obra-fixture.test';
const mime = {'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.webp':'image/webp','.png':'image/png','.svg':'image/svg+xml','.xml':'application/xml'};
async function open(context, route) {
  const page=await context.newPage();
  await page.goto(origin+route,{waitUntil:'domcontentloaded'});
  return page;
}
async function assertLicense(scope, expected) {
  const copyright=scope.locator('.obra-copyright');
  assert.match(await copyright.innerText(),expected);
  assert.equal(await copyright.getByRole('link',{name:'CC BY-NC-ND 4.0'}).getAttribute('href'),'https://creativecommons.org/licenses/by-nc-nd/4.0/');
}
async function main() {
  const browser=await chromium.launch();
  try {
    for (const viewport of [{width:1280,height:900},{width:390,height:700}]) {
      const context=await browser.newContext({viewport,serviceWorkers:'block'});
      await context.route('**/*',async route=>{
        const url=new URL(route.request().url());
        if(url.origin!==origin)return route.abort();
        const file=path.resolve(root,'.'+decodeURIComponent(url.pathname));
        if(!file.startsWith(root+path.sep))return route.abort();
        try { await route.fulfill({body:await fs.readFile(file),contentType:mime[path.extname(file)]||'application/octet-stream'}); }
        catch { await route.fulfill({status:404,body:'Not found'}); }
      });
      const page=await open(context,'/portfolio.html');
      const catalog=page.locator('.portfolio-grid--catalog');
      const emp=catalog.locator('.portfolio-item--catalog').filter({has:page.getByRole('heading',{name:'Cuando Empeñoso se hizo Libélula',exact:true})});
      const comic=catalog.locator('.portfolio-item--catalog').filter({has:page.getByRole('heading',{name:'Sórdida (y) Decorosa',exact:true})});
      assert.equal(await emp.count(),1);
      assert.equal(await comic.count(),1);
      await page.locator('.filter-btn[data-filter="sahir"]').click();
      assert.ok(await emp.isVisible());
      assert.ok(!(await comic.isVisible()));
      assert.match(await emp.locator('.portfolio-item__image').evaluate(el=>getComputedStyle(el).backgroundImage),/empenoso-catalogo/);
      assert.equal(await emp.locator('.portfolio-item__image').evaluate(el=>getComputedStyle(el).backgroundSize),'cover');
      await emp.getByRole('link',{name:'Conocer la obra'}).click();
      const empModal=page.getByRole('dialog',{name:'Cuando Empeñoso se hizo Libélula'});
      await empModal.waitFor({state:'visible'});
      assert.match(await empModal.innerText(),/Tendemos a valorarnos por lo que hacemos/);
      await assertLicense(empModal,/© 2026 Draco Sahir/);
      assert.equal(await empModal.locator('.obra-entry__cover img').getAttribute('alt'),'Portada oficial de Cuando Empeñoso se hizo Libélula');
      await empModal.locator('.obra-entry__cover img').evaluate(async img=>{await img.decode();});
      assert.ok(await empModal.locator('.obra-entry__cover img').evaluate(img=>img.naturalWidth>0));
      assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('aria-label')),'Cerrar ficha');
      await page.keyboard.press('Escape');
      assert.ok(!(await empModal.isVisible()));
      assert.match(await page.evaluate(()=>document.activeElement.textContent),/Conocer la obra/);
      await emp.getByRole('link',{name:'Conocer la obra'}).click();
      await empModal.getByRole('link',{name:'Ver ficha completa'}).click();
      await page.waitForURL(origin+'/cuando-empenoso-se-hizo-libelula.html');
      assert.equal(await page.getByRole('heading',{level:1}).innerText(),'Cuando Empeñoso se hizo Libélula');
      assert.match(await page.locator('.work-copy').innerText(),/Manuscrito terminado en 2026/);
      await assertLicense(page.locator('.work-copy'),/© 2026 Draco Sahir/);
      assert.match(await page.locator('.work-copy').innerText(),/Tendemos a valorarnos por lo que hacemos, pero habrá un minuto en que te mirarán simplemente por lo que has sido\./);
      assert.match(await page.locator('blockquote').innerText(),/Valora el regalo de vivir\./);
      await page.locator('.work-cover img').evaluate(async img=>{await img.decode();});
      assert.ok(await page.locator('.work-cover img').evaluate(img=>img.naturalWidth>0&&img.naturalHeight>0));
      assert.equal(await page.getByRole('link',{name:'Leer la reflexión del autor'}).getAttribute('href'),'blog/una-transcendencia-que-perdona.html');
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await page.getByRole('link',{name:'Volver a Obras'}).click();
      await page.waitForURL(origin+'/portfolio.html');
      await page.locator('.filter-btn[data-filter="elysia"]').click();
      assert.ok(await comic.isVisible());
      assert.ok(!(await emp.isVisible()));
      assert.match(await comic.locator('.portfolio-item__image').evaluate(el=>getComputedStyle(el).backgroundImage),/sordida-decorosa-catalogo/);
      assert.equal(await comic.locator('.portfolio-item__image').evaluate(el=>getComputedStyle(el).backgroundSize),'cover');
      assert.match(await comic.innerText(),/abuso premeditado/);
      await comic.getByRole('link',{name:'Conocer'}).click();
      const comicModal=page.getByRole('dialog',{name:'Sórdida (y) Decorosa'});
      await comicModal.waitFor({state:'visible'});
      assert.match(await comicModal.innerText(),/nuestras socias en el crimen/);
      await assertLicense(comicModal,/© 2026–2027 A\.C\. Elysia/);
      await comicModal.locator('.obra-entry__cover img').evaluate(async img=>{await img.decode();});
      await comicModal.getByRole('button',{name:'Cerrar ficha'}).click();
      assert.ok(!(await comicModal.isVisible()));
      await comic.getByRole('link',{name:'Conocer'}).click();
      await comicModal.getByRole('link',{name:'Leer las historietas'}).click();
      await page.waitForURL(origin+'/sordida-y-decorosa.html');
      assert.match(await page.locator('#comics-reader').innerText(),/abuso premeditado/);
      await assertLicense(page.locator('#comics-reader'),/© 2026–2027 A\.C\. Elysia/);
      assert.equal(await page.getByRole('heading',{level:1}).innerText(),'Sórdida (y) Decorosa');
      assert.ok(await page.getByRole('heading',{name:'Viaje a la playa',exact:true}).isVisible());
      assert.ok(await page.getByRole('heading',{name:'La cecina',exact:true}).isVisible());
      const cabala=page.getByRole('heading',{name:'Cábala',exact:true});
      assert.ok(await cabala.isVisible());
      await cabala.click();
      await page.waitForURL(origin+'/sordida-y-decorosa-cabala.html');
      assert.equal(await page.getByRole('heading',{level:1}).innerText(),'Cábala');
      await assertLicense(page.locator('#comics-reader'),/© 2026–2027 A\.C\. Elysia/);
      const strip=page.locator('#comic-strip');
      await strip.locator('img').evaluate(img=>img.decode());
      assert.ok(await strip.locator('img').evaluate(img=>img.naturalWidth===2163&&img.naturalHeight===727));
      assert.equal(await page.getByRole('link',{name:'abrir la imagen completa y ampliarla'}).getAttribute('href'),'assets/images/historietas/cabala.webp');
      if(viewport.width===390) assert.ok(await strip.evaluate(el=>el.scrollWidth>el.clientWidth));
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await page.getByText('Leer la transcripción',{exact:true}).click();
      assert.ok(await page.getByText('Decorosa piensa: ¡Pero si no hizo ninguna cábala!',{exact:true}).isVisible());
      await page.getByRole('link',{name:'← La cecina'}).click();
      await page.waitForURL(origin+'/sordida-y-decorosa-la-cecina.html');
      assert.equal(await page.getByRole('link',{name:'Cábala →'}).getAttribute('href'),'sordida-y-decorosa-cabala.html');
      await assertLicense(page.locator('#comics-reader'),/© 2026–2027 A\.C\. Elysia/);
      await page.goto(origin+'/sordida-y-decorosa-viaje-a-la-playa.html');
      await assertLicense(page.locator('#comics-reader'),/© 2026–2027 A\.C\. Elysia/);
      await page.goto(origin+'/books.html');
      assert.match(await page.locator('#historietas .license').innerText(),/© 2026–2027 A\.C\. Elysia/);
      await context.close();
      console.log('PASS Obras '+viewport.width+'px: author filters, full-bleed artwork, shared modals, keyboard close, exact cover, excerpt and all three comic links including Cábala.');
    }
    const sitemap=await fs.readFile(path.join(root,'sitemap.xml'),'utf8');
    assert.ok(sitemap.includes('https://plumafarollama.com/cuando-empenoso-se-hizo-libelula.html'));
    assert.ok(sitemap.includes('https://plumafarollama.com/sordida-y-decorosa-cabala.html'));
    console.log('PASS new work and Cábala in generated sitemap.');
  } finally { await browser.close(); }
}
main().catch(err=>{console.error(err);process.exitCode=1;});
