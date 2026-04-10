/**
 * src/index.js
 * TaskSync backend entry point.
 * Sets up Express, registers routes, initializes the Telegraf webhook.
 */

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { bot } = require('./telegram/bot');

// ─────────────────────────────────────────────────────────
// Validate required env vars at startup
// ─────────────────────────────────────────────────────────
const REQUIRED_ENV = ['DATABASE_URL', 'TELEGRAM_BOT_TOKEN', 'WEBHOOK_URL', 'FRONTEND_URL'];
for (const key of REQUIRED_ENV) {
  if (!process.env[key]) {
    console.error(`❌ Missing required env var: ${key}`);
    process.exit(1);
  }
}

const app = express();
const PORT = process.env.PORT || 3001;

// ─────────────────────────────────────────────────────────
// Middleware
// ─────────────────────────────────────────────────────────
app.use(cors({
  origin: [process.env.FRONTEND_URL, 'http://localhost:5173', 'http://localhost:3000'],
  credentials: true,
}));

// JSON body parser – MUST come before routes (except webhook which needs raw body)
app.use(express.json());

// ─────────────────────────────────────────────────────────
// Health check
// ─────────────────────────────────────────────────────────
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ─────────────────────────────────────────────────────────
// Telegram Webhook endpoint
// Telegraf's built-in express middleware handles the update parsing.
// ─────────────────────────────────────────────────────────
const WEBHOOK_PATH = '/telegram/webhook';
app.use(WEBHOOK_PATH, bot.webhookCallback(WEBHOOK_PATH));

// ─────────────────────────────────────────────────────────
// REST API routes
// ─────────────────────────────────────────────────────────
app.use('/api/tasks', require('./routes/tasks'));
app.use('/auth', require('./routes/auth'));

// ─────────────────────────────────────────────────────────
// Mini App endpoint – serves a redirect / landing page
// ─────────────────────────────────────────────────────────
app.get('/miniapp', (req, res) => {
  // Redirect to the frontend Mini App URL
  res.redirect(process.env.FRONTEND_URL);
});

// ─────────────────────────────────────────────────────────
// 404 handler
// ─────────────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ error: `Route not found: ${req.method} ${req.path}` });
});

// ─────────────────────────────────────────────────────────
// Global error handler
// ─────────────────────────────────────────────────────────
app.use((err, req, res, next) => {
  console.error('[Express] Unhandled error:', err.stack);
  res.status(500).json({ error: 'Internal server error' });
});

// ─────────────────────────────────────────────────────────
// Start server + register Telegram webhook
// ─────────────────────────────────────────────────────────
app.listen(PORT, async () => {
  console.log(`\n🚀 TaskSync backend running on port ${PORT}`);
  console.log(`   NODE_ENV : ${process.env.NODE_ENV || 'development'}`);

  // Register webhook with Telegram
  const webhookUrl = `${process.env.WEBHOOK_URL}${WEBHOOK_PATH}`;
  try {
    await bot.telegram.setWebhook(webhookUrl, {
      // Optional: restrict to HTTPS only
      secret_token: process.env.WEBHOOK_SECRET || undefined,
    });
    console.log(`   Webhook  : ${webhookUrl} ✅`);
  } catch (err) {
    console.error(`   Webhook  : FAILED – ${err.message}`);
    console.error('   Make sure WEBHOOK_URL is a public HTTPS URL (use ngrok for dev)');
  }

  const webhookInfo = await bot.telegram.getWebhookInfo().catch(() => null);
  if (webhookInfo) {
    console.log(`   WH status: ${webhookInfo.url ? '🟢 Active' : '🔴 Not set'}`);
    if (webhookInfo.last_error_message) {
      console.warn(`   WH error : ${webhookInfo.last_error_message}`);
    }
  }

  console.log('\n📋 Routes registered:');
  console.log('   POST /telegram/webhook');
  console.log('   GET  /api/tasks');
  console.log('   POST /api/tasks');
  console.log('   PATCH /api/tasks/:id');
  console.log('   POST /api/tasks/:id/done');
  console.log('   POST /api/tasks/:id/reopen');
  console.log('   DELETE /api/tasks/:id');
  console.log('   POST /auth/telegram/verify');
  console.log('   GET  /auth/me');
  console.log('   GET  /miniapp\n');
});

// ─────────────────────────────────────────────────────────
// Graceful shutdown
// ─────────────────────────────────────────────────────────
process.on('SIGTERM', async () => {
  console.log('\n⚠️  SIGTERM received – shutting down gracefully...');
  await bot.telegram.deleteWebhook();
  process.exit(0);
});
