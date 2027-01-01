const getTrustedTypesPolicy = () => {
  if (!window.trustedTypes) return null;
  if (window.__trustedTypesPolicy) return window.__trustedTypesPolicy;
  try {
    window.__trustedTypesPolicy = window.trustedTypes.createPolicy('default', {
      createHTML: (input) => input,
      createScriptURL: (input) => input
    });
  } catch (error) {
    window.__trustedTypesPolicy = null;
  }
  return window.__trustedTypesPolicy;
};

const toTrustedHTML = (html) => {
  const policy = getTrustedTypesPolicy();
  return policy ? policy.createHTML(String(html)) : String(html);
};

document.addEventListener('DOMContentLoaded', async () => {
  const params = new URLSearchParams(window.location.search);
  const bodyEl = document.body;
  const slugFromDataset = bodyEl?.dataset?.postSlug;
  const slugFromQuery = params.get('slug');
  const slug = slugFromDataset || slugFromQuery;
  if (!slug) return;

  const isPrerendered = bodyEl?.dataset?.prerendered === 'true';

  // El registro de votos no depende de la carga editorial.
  const reactionButtons = Array.from(document.querySelectorAll('.reaction[data-reaction]'));
  import('/js/reader-reactions.js?v=20270101').then(({ mountReactions }) => {
    mountReactions({ slug, buttons: reactionButtons, getKey: button => button.dataset.reaction });
  }).catch(() => {
    const group = reactionButtons[0]?.parentElement;
    if (!group) return;
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    status.textContent = 'No pudimos cargar las reacciones. Recarga e intenta de nuevo.';
    group.insertAdjacentElement('afterend', status);
  });
  try {
    // ---- Cargar datos del post
    // Revalidar en cada visita. Si no hay conexión, el service worker
    // conserva la última copia pública; no consultar postsData obsoleto.
    const res = await fetch('/posts.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`No se pudo cargar posts.json (${res.status})`);
    const posts = await res.json();
    if (!Array.isArray(posts)) throw new Error('posts.json no contiene una lista');
    const entry = posts.find(p => p.slug === slug);
    if (!entry) return;

    const titleEl    = document.getElementById('entry-title');
    const dateEl     = document.getElementById('entry-date');
    const contentEl  = document.getElementById('entry-content');
    const authorEl   = document.getElementById('entry-author');
    const licenseEl  = document.getElementById('entry-license');
    const imgEl      = document.getElementById('entry-image');
    const timeEl     = document.getElementById('entry-time');
    const catEl      = document.getElementById('entry-categories');
    const catElBlock = document.getElementById('entry-categories-block');
    const imageBaseName = entry.imagenBase ?? (typeof entry.imagen === 'string' ? entry.imagen.replace(/\.webp$/i, '') : null);

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const publishDate = new Date(entry.fecha);
    publishDate.setHours(0, 0, 0, 0);

    if (!isNaN(publishDate) && publishDate > today) {
      [titleEl, dateEl, authorEl, licenseEl, timeEl].forEach(el => {
        if (el) el.textContent = '';
      });
      if (contentEl) {
        contentEl.innerHTML = toTrustedHTML('<p>Esta entrada estará disponible pronto. Puedes explorar otras publicaciones en <a href="blog.html">el blog</a>.</p>');
      }
      if (imgEl) {
        imgEl.removeAttribute('src');
        imgEl.removeAttribute('srcset');
        imgEl.removeAttribute('sizes');
        imgEl.alt = '';
      }
      if (catEl) catEl.innerHTML = toTrustedHTML('');
      if (catElBlock) catElBlock.innerHTML = toTrustedHTML('');
      return;
    }

    const fecha = publishDate;
    const fechaTexto = fecha.toLocaleDateString('es-ES', {
      day: '2-digit',
      month: 'long',
      year: 'numeric'
    });

    if (titleEl) titleEl.textContent = entry.titulo;
    if (dateEl)  dateEl.textContent  = fechaTexto;
    if (timeEl)  timeEl.textContent  = entry.tiempo;
    if (contentEl && !isPrerendered) contentEl.innerHTML = toTrustedHTML(entry.contenido_html);
    if (authorEl && !isPrerendered)  authorEl.textContent = `— ${entry.autor}`;

    if (imgEl) {
      if (imageBaseName) {
        imgEl.src = `/assets/images/blog/${imageBaseName}.webp`;
        imgEl.srcset = `
        /assets/images/responsive/blog/${imageBaseName}-400.webp 400w,
        /assets/images/responsive/blog/${imageBaseName}-800.webp 800w,
        /assets/images/responsive/blog/${imageBaseName}-1200.webp 1200w,
        /assets/images/blog/${imageBaseName}.webp 1600w`;
        imgEl.sizes = "(max-width: 600px) 100vw, 1200px";
      } else {
        imgEl.removeAttribute('srcset');
        imgEl.removeAttribute('sizes');
      }
      imgEl.alt = entry.titulo || imgEl.alt || '';
    }

    if (catEl) {
      const catsHtml = (entry.categoria_temas || [])
        .map(c => `<span class="category-tag">${c}</span>`)
        .join(' ');
      catEl.innerHTML = toTrustedHTML(catsHtml);
    }

    if (catElBlock) {
      const booksHtml = (entry.categoria_libros || [])
        .map(c => `<span class="category-tag">${c}</span>`)
        .join(' ');
      catElBlock.innerHTML = toTrustedHTML(booksHtml);
    }

    const siteName = 'La Pluma, el Faro y la Llama';
    const plainHtml = typeof entry.contenido_html === 'string' ? entry.contenido_html : '';
    const generatedDescription = plainHtml
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const socialSnippet = (typeof entry.fragmento_social === 'string' && entry.fragmento_social.trim())
      ? entry.fragmento_social.trim()
      : '';
    const fallbackSnippet = (typeof entry.fragmento === 'string' && entry.fragmento.trim())
      ? entry.fragmento.trim()
      : '';
    const description = socialSnippet
      || fallbackSnippet
      || generatedDescription
      || entry.titulo
      || '';
    const canonicalUrl = entry.slug
      ? new URL(`blog/${entry.slug}.html`, window.location.origin).href
      : window.location.href;
    if (entry.titulo) {
      document.title = `${entry.titulo} | ${siteName}`;
    }

    const setMetaContent = (selector, value) => {
      const el = document.querySelector(selector);
      if (!el) return;
      el.setAttribute('content', value || '');
    };

    setMetaContent('meta[name="description"]', description);
    setMetaContent('meta[property="og:title"]', entry.titulo || '');
    setMetaContent('meta[property="og:description"]', description);
    setMetaContent('meta[property="og:type"]', 'article');
    setMetaContent('meta[property="og:url"]', canonicalUrl);

    let socialImageUrl = '';
    if (imageBaseName) {
      socialImageUrl = new URL(`assets/images/responsive/blog/${imageBaseName}-1200.webp`, window.location.origin).href;
    }
    setMetaContent('meta[property="og:image"]', socialImageUrl);
    setMetaContent('meta[property="og:image:alt"]', entry.titulo || '');
    setMetaContent('meta[name="twitter:card"]', 'summary_large_image');
    setMetaContent('meta[name="twitter:title"]', entry.titulo || '');
    setMetaContent('meta[name="twitter:description"]', description);
    setMetaContent('meta[name="twitter:image"]', socialImageUrl);
    setMetaContent('meta[name="twitter:image:alt"]', entry.titulo || '');

    const canonicalEl = document.querySelector('link[rel="canonical"]');
    if (canonicalEl) {
      canonicalEl.setAttribute('href', canonicalUrl);
    }

    if (licenseEl) {
      const year = fecha.getFullYear();
      const link = window.location.href;
      const titleWork = `Entrada de blog: ${entry.titulo}`;
      licenseEl.innerHTML =
        toTrustedHTML(
        `<a href="${link}">${titleWork}</a> © ${year} by ` +
        `<a href="https://plumafarollama.com">${entry.autor}</a> is licensed under ` +
        `<a href="https://creativecommons.org/licenses/by-nc-nd/4.0/">CC BY-NC-ND 4.0</a>` +
        `<img loading="lazy" src="https://mirrors.creativecommons.org/presskit/icons/cc.svg" alt="" style="max-width: 1em;max-height:1em;margin-left: .2em;">` +
        `<img loading="lazy" src="https://mirrors.creativecommons.org/presskit/icons/by.svg" alt="" style="max-width: 1em;max-height:1em;margin-left: .2em;">` +
        `<img loading="lazy" src="https://mirrors.creativecommons.org/presskit/icons/nc.svg" alt="" style="max-width: 1em;max-height:1em;margin-left: .2em;">` +
        `<img loading="lazy" src="https://mirrors.creativecommons.org/presskit/icons/nd.svg" alt="" style="max-width: 1em;max-height:1em;margin-left: .2em;">`
        );
    }

  } catch (err) {
    console.error('Error al cargar la entrada', err);
  }
}); // ← cierra el DOMContentLoaded
