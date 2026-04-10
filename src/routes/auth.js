/**
 * routes/auth.js
 * Handles Telegram Mini App authentication.
 * Validates initData using HMAC-SHA256 per Telegram's spec.
 * NEVER trusts initDataUnsafe – always re-validates server-side.
 */

const express = require('express');
const crypto = require('crypto');
const { query } = require('../db');
const { upsertUser } = require('../telegram/bot');

const router = express.Router();

// ─────────────────────────────────────────────────────────
// POST /auth/telegram/verify
// Called by the Mini App on load, with raw initData string.
// Returns a user object if valid.
// ─────────────────────────────────────────────────────────
router.post('/telegram/verify', async (req, res) => {
  try {
    const { initData } = req.body;

    if (!initData || typeof initData !== 'string') {
      return res.status(400).json({ error: 'initData is required' });
    }

    // ── Step 1: Parse the initData query string ──────────────
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');

    if (!hash) {
      return res.status(400).json({ error: 'Missing hash in initData' });
    }

    // ── Step 2: Build the data-check string ──────────────────
    // All key=value pairs sorted alphabetically, joined by \n, excluding "hash"
    const dataCheckString = Array.from(params.entries())
      .filter(([key]) => key !== 'hash')
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, val]) => `${key}=${val}`)
      .join('\n');

    // ── Step 3: Derive the secret key ────────────────────────
    // secretKey = HMAC-SHA256( key="WebAppData", data=bot_token )
    const secretKey = crypto
      .createHmac('sha256', 'WebAppData')
      .update(process.env.TELEGRAM_BOT_TOKEN)
      .digest();

    // ── Step 4: Compute expected hash ────────────────────────
    const expectedHash = crypto
      .createHmac('sha256', secretKey)
      .update(dataCheckString)
      .digest('hex');

    // ── Step 5: Constant-time comparison ─────────────────────
    if (
      expectedHash.length !== hash.length ||
      !crypto.timingSafeEqual(Buffer.from(expectedHash), Buffer.from(hash))
    ) {
      return res.status(401).json({ error: 'Invalid initData signature' });
    }

    // ── Step 6: Check timestamp (reject if > 1 hour old) ─────
    const authDate = parseInt(params.get('auth_date') || '0', 10);
    const now = Math.floor(Date.now() / 1000);
    if (now - authDate > 3600) {
      return res.status(401).json({ error: 'initData has expired' });
    }

    // ── Step 7: Extract user ──────────────────────────────────
    const userJson = params.get('user');
    if (!userJson) {
      return res.status(400).json({ error: 'No user in initData' });
    }

    const tgUser = JSON.parse(userJson);
    const chatId = tgUser.id; // In Mini App, user.id === chat_id for private

    // ── Step 8: Upsert user in DB ─────────────────────────────
    const user = await upsertUser(tgUser, chatId);

    return res.json({
      success: true,
      user: {
        id: user.id,
        telegram_user_id: user.telegram_user_id,
        name: user.name,
        username: user.username,
      },
    });
  } catch (err) {
    console.error('[Auth] /telegram/verify error:', err.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// ─────────────────────────────────────────────────────────
// GET /auth/me – Get current user info by telegram_user_id
// Used by the web app when it already has the tg user id
// ─────────────────────────────────────────────────────────
router.get('/me', async (req, res) => {
  try {
    const { telegram_user_id } = req.query;
    if (!telegram_user_id) {
      return res.status(400).json({ error: 'telegram_user_id is required' });
    }

    const { rows } = await query(
      'SELECT id, telegram_user_id, name, username, created_at FROM users WHERE telegram_user_id = $1',
      [parseInt(telegram_user_id, 10)]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    return res.json(rows[0]);
  } catch (err) {
    console.error('[Auth] /me error:', err.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
