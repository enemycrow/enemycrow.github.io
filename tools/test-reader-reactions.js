'use strict';
// Runs with node, no browser, dependencies or live endpoint required.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { webcrypto } = require('node:crypto');
(async () => {
  const source = fs.readFileSync(path.join(__dirname, '../js/reader-reactions.js'), 'utf8');
  const client = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const memory = new Map();
  const storage = { getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) };
  const chapter = client.chapterSlug('el-mitigador', '01-mitigador');
  assert.equal(chapter, 'books/el-mitigador/01-mitigador');
  storage.setItem('voted-la-propuesta', '{}'); // unrelated key is never read
  storage.setItem('voted_la-propuesta', JSON.stringify({ toco: true, mundo: 'reader', invalid: true }));
  assert.deepEqual(client.readVotes(storage, 'la-propuesta'), { toco: true, mundo: 'reader' });
  assert.deepEqual(client.readVotes(storage, chapter), {});
  const token = client.getReaderToken(storage, chapter, webcrypto);
  assert.match(token, /^[a-f0-9]{32}$/);
  assert.equal(client.getReaderToken(storage, chapter, webcrypto), token);
  assert.notEqual(client.getReaderToken(storage, 'la-propuesta', webcrypto), token);
  const totals = Object.fromEntries(client.REACTION_KEYS.map(k => [k, 0]));
  let calls = [];
  const fake = async (url, options) => {
    calls.push([url, options]);
    const key = options.body?.get('reaction');
    if (key) totals[key] = options.body.get('action') === 'add' ? 1 : 0;
    return { ok: true, json: async () => ({ ok: true, totals: { ...totals }, readerTokens: true, identity: options.body?.has('reader_token') ? 'reader-v1' : 'legacy-ip' }) };
  };
  await client.fetchTotals(fake, chapter);
  assert.equal(calls[0][0], '/api/reactions?slug=books%2Fel-mitigador%2F01-mitigador');
  assert.equal((await client.sendReaction(fake, chapter, 'toco', true, token)).totals.toco, 1);
  assert.equal(calls[1][1].body.get('reader_token'), token);
  assert.equal((await client.sendReaction(fake, chapter, 'toco', false, token)).totals.toco, 0);
  await client.sendReaction(fake, 'la-propuesta', 'toco', false);
  assert.equal(calls.at(-1)[1].body.has('reader_token'), false);
  await assert.rejects(client.fetchTotals(async () => ({ ok: false, status: 503 }), chapter), /503/);
  await assert.rejects(client.sendReaction(async () => ({ ok: true, json: async () => ({ ok: true, totals }) }), chapter, 'mundo', true, token), /identidad/);
  // Exercise the actual click handler: server confirmation gates the count,
  // selected state, local badge event and reversal. Failure must not paint a vote.
  function button(key) {
    const attrs = new Map(), listeners = {}, count = { textContent: '' };
    return {
      key, count, listeners,
      classList: { add() {}, remove() {}, toggle() {} },
      getAttribute: k => attrs.get(k) ?? null, setAttribute: (k,v) => attrs.set(k,v),
      hasAttribute: k => attrs.has(k), removeAttribute: k => attrs.delete(k),
      querySelector: selector => selector === '.reaction-count' ? count : null,
      addEventListener: (name, fn) => { listeners[name] = fn; }
    };
  }
  const buttons = ['toco','mundo'].map(button);
  let confirmed = [], messages = [], failing = false;
  const uiFetch = async (url, options) => {
    if (options.method === 'POST' && failing) return { ok: false, status: 503 };
    return fake(url, options);
  };
  client.mountReactions({ slug: chapter, buttons, getKey: b => b.key,
    onConfirmed: event => confirmed.push(event), notice: message => messages.push(message),
    context: { fetch: uiFetch, localStorage: storage, crypto: webcrypto } });
  await buttons[0].listeners.click();
  assert.equal(buttons[0].count.textContent, '1');
  assert.equal(buttons[0].getAttribute('aria-pressed'), 'true');
  assert.deepEqual(client.readVotes(storage, chapter), { toco: 'reader' });
  assert.deepEqual(confirmed, [{ key: 'toco', add: true }]);
  failing = true;
  await buttons[1].listeners.click();
  assert.equal(buttons[1].count.textContent, '0');
  assert.equal(buttons[1].getAttribute('aria-pressed'), 'false');
  assert.match(messages.at(-1), /No pudimos confirmar/);
  failing = false;
  await buttons[0].listeners.click();
  assert.equal(buttons[0].count.textContent, '0');
  assert.equal(buttons[0].getAttribute('aria-pressed'), 'false');
  assert.deepEqual(client.readVotes(storage, chapter), {});
  console.log('Reacciones: claves, persistencia, carga, alta, retirada, compatibilidad y errores OK.');
})().catch(error => { console.error(error); process.exitCode = 1; });
