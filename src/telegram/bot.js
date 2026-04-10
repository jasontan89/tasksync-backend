/**
 * telegram/bot.js
 * Configures the Telegraf bot instance with all command and
 * callback handlers. The bot runs in WEBHOOK mode – no polling.
 */

const { Telegraf, Markup } = require('telegraf');
const { query } = require('../db');
const {
  sendMessage,
  answerCallbackQuery,
  buildTaskKeyboard,
  formatTaskMessage,
} = require('./helpers');

const bot = new Telegraf(process.env.TELEGRAM_BOT_TOKEN);

// ─────────────────────────────────────────────────────────
// Middleware: log every incoming update in dev
// ─────────────────────────────────────────────────────────
if (process.env.NODE_ENV !== 'production') {
  bot.use((ctx, next) => {
    console.log('[TG] Update:', JSON.stringify(ctx.update).substring(0, 200));
    return next();
  });
}

// ─────────────────────────────────────────────────────────
// Helper: get or create user from Telegram context
// ─────────────────────────────────────────────────────────
async function upsertUser(from, chatId) {
  const name = [from.first_name, from.last_name].filter(Boolean).join(' ');
  const { rows } = await query(
    `INSERT INTO users (telegram_user_id, name, username, chat_id)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (telegram_user_id)
     DO UPDATE SET name = EXCLUDED.name, chat_id = EXCLUDED.chat_id, username = EXCLUDED.username
     RETURNING *`,
    [from.id, name, from.username || null, chatId]
  );
  return rows[0];
}

// ─────────────────────────────────────────────────────────
// /start – Register user and welcome
// ─────────────────────────────────────────────────────────
bot.command('start', async (ctx) => {
  try {
    const user = await upsertUser(ctx.from, ctx.chat.id);
    await ctx.reply(
      `👋 Welcome to *TaskSync*, ${user.name}!\n\n` +
      `Manage your tasks here or on the web app — everything stays in sync.\n\n` +
      `Commands:\n` +
      `/tasks – View your tasks\n` +
      `/newtask – Create a task\n` +
      `/help – Show this message`,
      { parse_mode: 'Markdown' }
    );
  } catch (err) {
    console.error('[TG] /start error:', err.message);
    await ctx.reply('❌ Something went wrong. Please try again.');
  }
});

// ─────────────────────────────────────────────────────────
// /help
// ─────────────────────────────────────────────────────────
bot.command('help', async (ctx) => {
  await ctx.reply(
    `*TaskSync Bot Help*\n\n` +
    `/start – Register / welcome\n` +
    `/tasks – List all your tasks\n` +
    `/newtask <title> – Create a quick task\n\n` +
    `Use the *inline buttons* on each task card to mark it done or reopen it.\n\n` +
    `You can also manage tasks on the web app and they'll appear here instantly! 🚀`,
    { parse_mode: 'Markdown' }
  );
});

// ─────────────────────────────────────────────────────────
// /tasks – List tasks for the user
// ─────────────────────────────────────────────────────────
bot.command('tasks', async (ctx) => {
  try {
    const user = await upsertUser(ctx.from, ctx.chat.id);

    const { rows: tasks } = await query(
      `SELECT * FROM tasks WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`,
      [user.id]
    );

    if (tasks.length === 0) {
      return ctx.reply(
        "📭 You have no tasks yet.\n\nCreate one with `/newtask My Task Title` or open the web app.",
        { parse_mode: 'Markdown' }
      );
    }

    // Send each task as a separate message with inline buttons
    await ctx.reply(`📋 *Your Tasks* (${tasks.length})`, { parse_mode: 'Markdown' });

    for (const task of tasks) {
      const msgText = formatTaskMessage(task);
      const keyboard = buildTaskKeyboard(task, process.env.FRONTEND_URL);
      await ctx.reply(msgText, {
        parse_mode: 'Markdown',
        reply_markup: keyboard,
      });
    }
  } catch (err) {
    console.error('[TG] /tasks error:', err.message);
    await ctx.reply('❌ Could not fetch tasks. Please try again.');
  }
});

// ─────────────────────────────────────────────────────────
// /newtask <title> – Quick task creation from Telegram
// ─────────────────────────────────────────────────────────
bot.command('newtask', async (ctx) => {
  try {
    const user = await upsertUser(ctx.from, ctx.chat.id);
    const text = ctx.message.text.replace('/newtask', '').trim();

    if (!text) {
      return ctx.reply('Usage: `/newtask Buy groceries`', { parse_mode: 'Markdown' });
    }

    const { rows } = await query(
      `INSERT INTO tasks (user_id, title) VALUES ($1, $2) RETURNING *`,
      [user.id, text]
    );
    const task = rows[0];

    const msgText = formatTaskMessage(task);
    const keyboard = buildTaskKeyboard(task, process.env.FRONTEND_URL);

    const sentMsg = await ctx.reply(`✅ Task created!\n\n${msgText}`, {
      parse_mode: 'Markdown',
      reply_markup: keyboard,
    });

    // Store the Telegram message_id so we can edit it later
    await query(
      `UPDATE tasks SET telegram_message_id = $1 WHERE id = $2`,
      [sentMsg.message_id, task.id]
    );
  } catch (err) {
    console.error('[TG] /newtask error:', err.message);
    await ctx.reply('❌ Could not create task. Please try again.');
  }
});

// ─────────────────────────────────────────────────────────
// Callback query handler – inline button presses
// Expects callback_data in format:  "action:taskId"
// ─────────────────────────────────────────────────────────
bot.on('callback_query', async (ctx) => {
  const callbackQueryId = ctx.callbackQuery.id;
  const data = ctx.callbackQuery.data;

  if (!data) return answerCallbackQuery(callbackQueryId, '⚠️ Invalid action');

  const [action, taskIdStr] = data.split(':');
  const taskId = parseInt(taskIdStr, 10);

  if (!taskId || isNaN(taskId)) {
    return answerCallbackQuery(callbackQueryId, '⚠️ Invalid task ID');
  }

  try {
    const user = await upsertUser(ctx.from, ctx.chat.id);

    // Verify task belongs to this user
    const { rows: existing } = await query(
      `SELECT * FROM tasks WHERE id = $1 AND user_id = $2`,
      [taskId, user.id]
    );
    if (existing.length === 0) {
      return answerCallbackQuery(callbackQueryId, '⚠️ Task not found');
    }

    let newStatus;
    let toastMsg;

    if (action === 'done') {
      newStatus = 'done';
      toastMsg = '✅ Marked as done!';
    } else if (action === 'reopen') {
      newStatus = 'open';
      toastMsg = '🔄 Task reopened!';
    } else {
      return answerCallbackQuery(callbackQueryId, '⚠️ Unknown action');
    }

    // Update DB
    const { rows } = await query(
      `UPDATE tasks SET status = $1 WHERE id = $2 RETURNING *`,
      [newStatus, taskId]
    );
    const updatedTask = rows[0];

    // Answer the callback (removes spinner)
    await answerCallbackQuery(callbackQueryId, toastMsg);

    // Edit the message in-place to reflect new status
    const newText = formatTaskMessage(updatedTask);
    const newKeyboard = buildTaskKeyboard(updatedTask, process.env.FRONTEND_URL);

    await ctx.editMessageText(newText, {
      parse_mode: 'Markdown',
      reply_markup: newKeyboard,
    });
  } catch (err) {
    console.error('[TG] callback_query error:', err.message);
    await answerCallbackQuery(callbackQueryId, '❌ Error processing action');
  }
});

module.exports = { bot, upsertUser };
