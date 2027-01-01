// Shared by the Diario and book chapters. Only confirmed votes change the UI.
export const REACTION_KEYS = ['toco', 'sumergirme', 'personajes', 'mundo', 'lugares'];
export const chapterSlug = (book, chapter) => `books/${book}/${chapter}`;

export function readVotes(storage, slug) {
  try {
    const value = JSON.parse(storage.getItem(`voted_${slug}`) || '{}');
    return Object.fromEntries(REACTION_KEYS.filter(key => value?.[key] === true || value?.[key] === 'reader').map(key => [key, value[key]]));
  } catch (_) { return {}; }
}

export function getReaderToken(storage, slug, crypto) {
  const key = `reaction-reader-v1:${slug}`;
  let token = storage.getItem(key);
  if (!/^[a-f0-9]{32}$/.test(token || '')) {
    token = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    storage.setItem(key, token);
  }
  return token;
}

async function request(fetcher, url, options = {}) {
  const response = await fetcher(url, { cache: 'no-store', credentials: 'same-origin', ...options });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const payload = await response.json();
  if (!payload.ok || !payload.totals || !REACTION_KEYS.every(key => Number.isSafeInteger(Number(payload.totals[key])) && Number(payload.totals[key]) >= 0)) {
    throw new Error('Respuesta de reacciones inválida');
  }
  return payload;
}

export async function fetchTotals(fetcher, slug) {
  return request(fetcher, `/api/reactions?slug=${encodeURIComponent(slug)}`);
}

export async function sendReaction(fetcher, slug, reaction, add, token) {
  const body = new URLSearchParams({ slug, reaction, action: add ? 'add' : 'remove' });
  if (token) body.set('reader_token', token);
  const payload = await request(fetcher, '/api/react', { method: 'POST', body });
  if (token && payload.identity !== 'reader-v1') throw new Error('La API no confirmó la identidad del navegador');
  return payload;
}

export function mountReactions({ slug, buttons, getKey, onConfirmed = () => {}, notice, context = window }) {
  if (!buttons.length) return;
  const storage = context.localStorage;
  const fetcher = context.fetch.bind(context);
  let votes = readVotes(storage, slug);
  let busy = false;
  let ready = null;
  const status = notice || (() => {
    const parent = buttons[0].parentElement;
    const node = document.createElement('p');
    node.setAttribute('role', 'status');
    node.setAttribute('aria-live', 'polite');
    node.style.fontSize = '.85rem';
    node.style.margin = '.5rem 0';
    parent.insertAdjacentElement('afterend', node);
    return message => { node.textContent = message; };
  })();

  const baseLabels = new Map(buttons.map(button => [button, button.getAttribute('aria-label') || button.querySelector('.reaction-tooltip')?.textContent?.trim() || getKey(button)]));
  function paint(totals) {
    for (const button of buttons) {
      const key = getKey(button);
      let count = button.querySelector('.reaction-count');
      if (!count) {
        count = document.createElement('span');
        count.className = 'reaction-count';
        count.setAttribute('aria-hidden', 'true');
        button.appendChild(count);
      }
      count.textContent = totals ? String(totals[key]) : '—';
      button.setAttribute('aria-label', `${baseLabels.get(button)}: ${totals ? totals[key] : 'total no disponible'}`);
      const active = Boolean(votes[key]);
      button.setAttribute('aria-pressed', String(active));
      button.classList.toggle('reacted', active);
      button.classList.toggle('selected', active);
    }
  }

  const init = () => fetchTotals(fetcher, slug).then(payload => {
    ready = payload;
    paint(payload.totals);
    return payload;
  });

  paint(null);
  let initial = init().catch(() => { status('No pudimos cargar las reacciones. Puedes reintentar.'); });

  for (const button of buttons) {
    const key = getKey(button);
    if (!REACTION_KEYS.includes(key)) continue;
    if (!button.hasAttribute('tabindex')) button.tabIndex = 0;
    if (!button.hasAttribute('aria-label')) {
      button.setAttribute('aria-label', button.querySelector('.reaction-tooltip')?.textContent?.trim() || key);
    }
    async function activate() {
      if (busy) return;
      busy = true;
      button.classList.add('is-loading');
      for (const other of buttons) other.setAttribute('aria-busy', 'true');
      try {
        await initial;
        if (!ready) await init();
        votes = readVotes(storage, slug);
        const add = !votes[key];
        let token;
        // Existing boolean votes were stored by the original IP-based client.
        // Withdraw them using the legacy API, rather than inventing a new vote.
        if (votes[key] === 'reader' && ready.readerTokens !== true) throw new Error('API de reacciones no actualizada');
        if (votes[key] === 'reader' || (add && ready.readerTokens === true)) {
          token = getReaderToken(storage, slug, context.crypto);
        }
        // Probe persistence before sending, so a failed local save does not create orphan votes.
        storage.setItem(`voted_${slug}`, JSON.stringify(votes));
        const updated = await sendReaction(fetcher, slug, key, add, token);
        if (add) votes[key] = token ? 'reader' : true;
        else delete votes[key];
        ready.totals = updated.totals;
        paint(updated.totals);
        try {
          storage.setItem(`voted_${slug}`, JSON.stringify(votes));
        } catch (_) {
          status('La reacción llegó al servidor, pero no pudimos guardar tu selección en el navegador.');
          return;
        }
        onConfirmed({ key, add });
        if (updated.changed === false) {
          status(add ? 'Esta reacción ya estaba registrada.' : 'No había una reacción de este navegador o red para retirar.');
        } else {
          status(add ? 'Reacción registrada. ¡Gracias!' : 'Reacción retirada.');
        }
      } catch (error) {
        status('No pudimos confirmar la reacción. Intenta de nuevo.');
        console.warn('Error al registrar reacción:', error.message);
      } finally {
        busy = false;
        button.classList.remove('is-loading');
        for (const other of buttons) other.removeAttribute('aria-busy');
      }
    }
    button.addEventListener('click', activate);
    button.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        activate();
      }
    });
  }
}
