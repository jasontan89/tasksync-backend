/**
 * telegram/helpers.js
 * Low-level Telegram Bot API helpers using axios directly.
 * These functions are called when the web app triggers notifications.
 */

const axios = require('axios');

const BASE_URL = () =>
  `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}`;

/**
 * Send a text message to a Telegram chat.
 * @param {number|string} chatId
 * @param {string}        text        – Markdown-formatted message text
 * @param {object}        extraParams – e.g. reply_markup for inline keyboards
 * @returns {object} The Telegram Message object
 */
async function sendMessage(chatId, text, extraParams = {}) {
  try {
    const { data } = await axios.post(`${BASE_URL()}/sendMessage`, {
      chat_id: chatId,
      text,
      parse_mode: 'Markdown',
      ...extraParams,
    });
    if (!data.ok) throw new Error(data.description);
    return data.result;
  } catch (err) {
    console.error('[TG] sendMessage error:', err.message);
    throw err;
  }
}

/**
 * Edit an existing Telegram message (used when a task is updated).
 * @param {number|string} chatId
 * @param {number}        messageId
 * @param {string}        text
 * @param {object}        extraParams
 */
async function editMessage(chatId, messageId, text, extraParams = {}) {
  try {
    const { data } = await axios.post(`${BASE_URL()}/editMessageText`, {
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: 'Markdown',
      ...extraParams,
    });
    if (!data.ok && data.description !== 'Bad Request: message is not modified') {
      throw new Error(data.description);
    }
    return data.result;
  } catch (err) {
    // Silently ignore "message is not modified" errors
    if (err.message && err.message.includes('message is not modified')) return;
    console.error('[TG] editMessage error:', err.message);
    throw err;
  }
}

/**
 * Answer a callback query (removes the loading spinner on inline buttons).
 * @param {string} callbackQueryId
 * @param {string} text – Small toast notification shown to user (optional)
 */
async function answerCallbackQuery(callbackQueryId, text = '') {
  try {
    const { data } = await axios.post(`${BASE_URL()}/answerCallbackQuery`, {
      callback_query_id: callbackQueryId,
      text,
      show_alert: false,
    });
    if (!data.ok) throw new Error(data.description);
    return data.result;
  } catch (err) {
    console.error('[TG] answerCallbackQuery error:', err.message);
    // Non-fatal – don't re-throw
  }
}

/**
 * Build an inline keyboard markup for a task card.
 * @param {object} task       – Task row from DB
 * @param {string} frontendUrl – Base URL of the web app
 */
function buildTaskKeyboard(task, frontendUrl) {
  const isDone = task.status === 'done';
  return {
    inline_keyboard: [
      [
        isDone
          ? { text: '🔄 Reopen', callback_data: `reopen:${task.id}` }
          : { text: '✅ Mark Done', callback_data: `done:${task.id}` },
        { text: '🌐 Open Web App', web_app: { url: `${frontendUrl}` } },
      ],
    ],
  };
}

/**
 * Format a task into a Telegram-friendly Markdown message.
 * @param {object} task
 */
function formatTaskMessage(task) {
  const statusEmoji = task.status === 'done' ? '✅' : '🔵';
  const statusLabel = task.status === 'done' ? 'Done' : 'Open';
  const due = task.due_date
    ? `\n📅 *Due:* ${new Date(task.due_date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}`
    : '';
  const desc = task.description ? `\n📝 ${task.description}` : '';

  return (
    `${statusEmoji} *${escapeMarkdown(task.title)}*` +
    `\n*Status:* ${statusLabel}` +
    due +
    desc
  );
}

/**
 * Escape special Markdown characters to prevent parse errors.
 */
function escapeMarkdown(text) {
  return String(text).replace(/[_*[\]()~`>#+\-=|{}.!]/g, '\\$&');
}

module.exports = {
  sendMessage,
  editMessage,
  answerCallbackQuery,
  buildTaskKeyboard,
  formatTaskMessage,
  escapeMarkdown,
};
