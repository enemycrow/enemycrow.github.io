'use strict';

const express     = require('express');
const { getPool } = require('../db');
const { genericLimiter } = require('../middleware/rateLimiter');

const router = express.Router();
const EMPTY = { toco: 0, sumergirme: 0, personajes: 0, mundo: 0, lugares: 0 };
const PUBLIC_SLUG = /^(?:[a-z0-9_-]+|books\/[a-z0-9_-]+\/[a-z0-9_-]+)$/i;

router.get('/', genericLimiter, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (Object.hasOwn(req.query, 'slugs')) {
    const raw = req.query.slugs;
    if (typeof raw !== 'string' || Buffer.byteLength(raw) > 5120 || Object.hasOwn(req.query, 'slug')) {
      return res.status(400).json({ ok: false, error: 'slugs inválidos' });
    }
    const requested = raw.split(',');
    if (requested.length > 20 || requested.some(s => Buffer.byteLength(s) > 255 || !PUBLIC_SLUG.test(s))) {
      return res.status(400).json({ ok: false, error: 'máximo 20 slugs válidos' });
    }
    const slugs = [...new Set(requested)];
    try {
      const [rows] = await getPool().execute(
        'SELECT slug, toco, sumergirme, personajes, mundo, lugares FROM reactions_totals WHERE slug IN (' +
        slugs.map(() => '?').join(',') + ')', slugs
      );
      const bySlug = new Map(rows.map(({ slug, ...totals }) => [slug, totals]));
      return res.json({ ok: true, items: slugs.map(slug => ({ slug, totals: bySlug.get(slug) ?? EMPTY })) });
    } catch (err) {
      console.error('DB error (reactions batch):', err.message);
      return res.status(500).json({ ok: false, error: 'DB' });
    }
  }

  const slug = String(req.query.slug ?? '').trim();

  if (!slug || Buffer.byteLength(slug) > 255) {
    return res.status(400).json({ ok: false, error: 'slug requerido' });
  }

  try {
    const pool = getPool();
    const [rows] = await pool.execute(
      'SELECT toco, sumergirme, personajes, mundo, lugares FROM reactions_totals WHERE slug = ?',
      [slug],
    );

    const totals = rows[0] ?? { toco: 0, sumergirme: 0, personajes: 0, mundo: 0, lugares: 0 };
    return res.json({ ok: true, slug, totals, readerTokens: true });
  } catch (err) {
    console.error('DB error (reactions):', err.message);
    return res.status(500).json({ ok: false, error: 'DB' });
  }
});

module.exports = router;
