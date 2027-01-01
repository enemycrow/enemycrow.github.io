(() => {
  'use strict';
  const keys = ['toco', 'sumergirme', 'personajes', 'mundo', 'lugares'];
  const labels = { toco: 'Esta historia me tocó', sumergirme: 'Quiero sumergirme en la trama', personajes: 'Quiero conocer a los personajes', mundo: 'Me intriga el mundo', lugares: 'Llévame a esos lugares' };
  const $ = id => document.getElementById(id);
  const num = n => Number(n).toLocaleString('es-CL');
  const empty = () => Object.fromEntries(keys.map(k => [k, 0]));
  const total = totals => keys.reduce((sum, k) => sum + totals[k], 0);
  const add = (a, b) => { keys.forEach(k => { a[k] += b[k]; }); return a; };
  const normalize = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  let snapshot = null;
  let loading = false;
  const formatTime = date => new Intl.DateTimeFormat('es-CL', { dateStyle:'medium', timeStyle:'short', timeZone:'America/Santiago' }).format(new Date(date));

  function showStatus(text, error = false) {
    $('stats-status').textContent = text;
    $('stats-status').dataset.error = String(error);
  }
  function choices(id, values, defaultLabel) {
    const select = $(id), previous = select.value;
    select.replaceChildren(new Option(defaultLabel, ''));
    [...new Set(values)].sort((a, b) => a.localeCompare(b, 'es')).forEach(value => select.add(new Option(value, value)));
    if ([...select.options].some(option => option.value === previous)) select.value = previous;
  }
  function cell(row, text) {
    const td = document.createElement('td');
    td.textContent = text;
    row.append(td);
    return td;
  }
  function counts(row, totals) {
    keys.forEach(k => cell(row, num(totals[k])));
    cell(row, num(total(totals)));
  }
  function blankRow(tbody) {
    const row = document.createElement('tr');
    const td = cell(row, 'Sin publicaciones que coincidan con estos filtros.');
    td.colSpan = 7;
    tbody.append(row);
  }
  function safeLink(entry) {
    const link = document.createElement('a');
    link.textContent = entry.title;
    if (/^\/(?:blog\/[a-z0-9_-]+|books\/[a-z0-9_-]+\/[a-z0-9_-]+)\.html$/i.test(entry.url)) {
      link.href = 'https://plumafarollama.com' + entry.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
    return link;
  }
  function render() {
    if (!snapshot) return;
    const type = $('stats-type').value, author = $('stats-author').value, work = $('stats-work').value;
    const query = normalize($('stats-search').value.trim());
    const rows = snapshot.entries.filter(e => (!type || e.type === type) && (!author || e.author === author) && (!work || e.work === work) &&
      (!query || normalize(e.title + ' ' + e.work + ' ' + e.author).includes(query)));
    rows.sort((a, b) => total(b.totals) - total(a.totals) || a.title.localeCompare(b.title, 'es'));
    const aggregate = rows.reduce((a, e) => add(a, e.totals), empty());
    const kpis = $('stats-kpis'); kpis.replaceChildren();
    const pairs = [['Reacciones activas', total(aggregate)], ...keys.map(k => [labels[k], aggregate[k]])];
    for (const [label, value] of pairs) {
      const box = document.createElement('div'); box.className = 'stats-kpi';
      const number = document.createElement('strong'); number.textContent = num(value);
      const name = document.createElement('span'); name.textContent = label;
      box.append(number, name); kpis.append(box);
    }
    const groups = new Map();
    for (const item of rows) {
      const group = item.type + ' · ' + item.work;
      if (!groups.has(group)) groups.set(group, empty());
      add(groups.get(group), item.totals);
    }
    const workBody = $('stats-works-body'); workBody.replaceChildren();
    [...groups].sort((a, b) => total(b[1]) - total(a[1]) || a[0].localeCompare(b[0], 'es')).forEach(([label, values]) => {
      const row = document.createElement('tr'); cell(row, label); counts(row, values); workBody.append(row);
    });
    if (!groups.size) blankRow(workBody);
    const detail = $('stats-rows-body'); detail.replaceChildren();
    for (const entry of rows) {
      const row = document.createElement('tr');
      const first = document.createElement('td');
      first.append(safeLink(entry));
      const meta = document.createElement('span'); meta.className = 'stats-meta'; meta.textContent = entry.type + ' · ' + entry.author + ' · ' + entry.work;
      first.append(meta); row.append(first); counts(row, entry.totals); detail.append(row);
    }
    if (!rows.length) blankRow(detail);
    $('stats-coverage').textContent = num(rows.length) + ' de ' + num(snapshot.entries.length) + ' publicaciones del catálogo · ordenadas por total de reacciones.';
    $('stats-results').hidden = false;
  }
  async function refresh() {
    if (loading) return;
    if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
      showStatus('Este panel se utiliza desde tu servidor editorial local (localhost:3000). No hay una ruta pública de administración.', true);
      return;
    }
    loading = true; $('stats-refresh').disabled = true;
    showStatus('Consultando el catálogo y las reacciones confirmadas…');
    try {
      const data = await api('/reaction-stats', { cache: 'no-store' });
      if (!data || data.ok !== true || !Array.isArray(data.entries)) {
        const retry = data?.retryAt ? ' Próxima consulta a partir del ' + formatTime(data.retryAt) + ' (Chile).' : '';
        throw new Error((data?.error || 'No se pudieron confirmar los datos.') + retry);
      }
      if (!data.entries.every(e => e && typeof e.title === 'string' && typeof e.work === 'string' && typeof e.author === 'string' && keys.every(k => Number.isSafeInteger(e.totals?.[k]) && e.totals[k] >= 0))) throw new Error('Respuesta inválida.');
      snapshot = data;
      choices('stats-author', data.entries.map(e => e.author), 'Todos');
      choices('stats-work', data.entries.map(e => e.work), 'Todas');
      render();
      const checked = formatTime(data.asOf);
      if (data.stale) {
        const reason = data.rateLimited ? 'El sitio alcanzó su límite temporal de consultas.' : 'El sitio no respondió correctamente.';
        showStatus(reason + ' Se mantiene la última consulta válida: ' + checked + '. Próxima consulta a partir del ' + formatTime(data.retryAt) + ' (Chile).', true);
      } else {
        showStatus('Datos confirmados: ' + checked + ' (Chile). Próxima consulta de red a partir del ' + formatTime(data.nextRefreshAt) + '. El botón usa la última consulta durante seis minutos.');
      }
    } catch (error) {
      showStatus('No fue posible actualizar las estadísticas. ' + (snapshot ? 'Se mantiene la última consulta válida. ' : '') + (error.message || ''), true);
    } finally {
      loading = false; $('stats-refresh').disabled = false;
    }
  }
  const tab = document.querySelector('[data-tab="estadisticas"]');
  if (!tab) return;
  tab.addEventListener('click', () => { if (!snapshot) void refresh(); });
  $('stats-refresh').addEventListener('click', refresh);
  ['stats-type','stats-author','stats-work'].forEach(id => $(id).addEventListener('change', render));
  $('stats-search').addEventListener('input', render);
})();
