/**
 * routes/tasks.js
 * Full REST API for task CRUD.
 * After every mutation, syncs to Telegram by sending/editing messages.
 */

const express = require('express');
const { query } = require('../db');
const {
  sendMessage,
  editMessage,
  buildTaskKeyboard,
  formatTaskMessage,
} = require('../telegram/helpers');

const router = express.Router();

// ─────────────────────────────────────────────────────────
// Helper: get user by telegram_user_id (passed in query or header)
// The web app MUST supply ?telegram_user_id=<id> or X-Telegram-User-Id header
// ─────────────────────────────────────────────────────────
async function resolveUser(req, res) {
  const telegramUserId =
    req.query.telegram_user_id ||
    req.body?.telegram_user_id ||
    req.headers['x-telegram-user-id'];

  if (!telegramUserId) {
    res.status(401).json({ error: 'Missing telegram_user_id' });
    return null;
  }

  const { rows } = await query(
    'SELECT * FROM users WHERE telegram_user_id = $1',
    [parseInt(telegramUserId, 10)]
  );

  if (rows.length === 0) {
    res.status(404).json({ error: 'User not found. Open the Telegram bot first.' });
    return null;
  }

  return rows[0];
}

// ─────────────────────────────────────────────────────────
// Sync to Telegram after web action
// ─────────────────────────────────────────────────────────
async function syncToTelegram(task, user, action = 'update') {
  if (!user.chat_id) return; // User hasn't started the bot yet

  const msgText = formatTaskMessage(task);
  const keyboard = buildTaskKeyboard(task, process.env.FRONTEND_URL);

  try {
    if (action === 'create') {
      // Send a new message
      const sentMsg = await sendMessage(user.chat_id, `🆕 *New task created from web:*\n\n${msgText}`, {
        reply_markup: keyboard,
      });
      // Store message_id for future edits
      await query(
        'UPDATE tasks SET telegram_message_id = $1 WHERE id = $2',
        [sentMsg.message_id, task.id]
      );
    } else if (action === 'update' && task.telegram_message_id) {
      // Edit the existing message
      await editMessage(user.chat_id, task.telegram_message_id, msgText, {
        reply_markup: keyboard,
      });
    } else if (action === 'update' && !task.telegram_message_id) {
      // No prior message – send a fresh update notification
      const sentMsg = await sendMessage(user.chat_id, `✏️ *Task updated from web:*\n\n${msgText}`, {
        reply_markup: keyboard,
      });
      await query(
        'UPDATE tasks SET telegram_message_id = $1 WHERE id = $2',
        [sentMsg.message_id, task.id]
      );
    }
  } catch (err) {
    // Sync errors are non-fatal – log and move on
    console.error('[Sync] Telegram sync failed:', err.message);
  }
}

// ─────────────────────────────────────────────────────────
// GET /api/tasks – List all tasks for the user
// ─────────────────────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const user = await resolveUser(req, res);
    if (!user) return;

    const { status } = req.query; // optional filter
    let sql = 'SELECT * FROM tasks WHERE user_id = $1';
    const params = [user.id];

    if (status && ['open', 'done'].includes(status)) {
      sql += ' AND status = $2';
      params.push(status);
    }

    sql += ' ORDER BY created_at DESC';

    const { rows } = await query(sql, params);
    return res.json(rows);
  } catch (err) {
    console.error('[API] GET /tasks error:', err.message);
    return res.status(500).json({ error: 'Failed to fetch tasks' });
  }
});

// ─────────────────────────────────────────────────────────
// POST /api/tasks – Create a new task
// Body: { telegram_user_id, title, description?, due_date? }
// ─────────────────────────────────────────────────────────
router.post('/', async (req, res) => {
  try {
    const user = await resolveUser(req, res);
    if (!user) return;

    const { title, description, due_date } = req.body;

    if (!title || !title.trim()) {
      return res.status(400).json({ error: 'title is required' });
    }

    const { rows } = await query(
      `INSERT INTO tasks (user_id, title, description, due_date)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [user.id, title.trim(), description || null, due_date || null]
    );

    const task = rows[0];

    // Sync to Telegram asynchronously (don't block the HTTP response)
    syncToTelegram(task, user, 'create').catch(() => {});

    return res.status(201).json(task);
  } catch (err) {
    console.error('[API] POST /tasks error:', err.message);
    return res.status(500).json({ error: 'Failed to create task' });
  }
});

// ─────────────────────────────────────────────────────────
// PATCH /api/tasks/:id – Update task title/description/due_date
// ─────────────────────────────────────────────────────────
router.patch('/:id', async (req, res) => {
  try {
    const user = await resolveUser(req, res);
    if (!user) return;

    const taskId = parseInt(req.params.id, 10);
    const { title, description, due_date } = req.body;

    // Verify ownership
    const { rows: existing } = await query(
      'SELECT * FROM tasks WHERE id = $1 AND user_id = $2',
      [taskId, user.id]
    );
    if (existing.length === 0) {
      return res.status(404).json({ error: 'Task not found' });
    }

    // Build dynamic update query
    const updates = [];
    const values = [];
    let idx = 1;

    if (title !== undefined) { updates.push(`title = $${idx++}`); values.push(title.trim()); }
    if (description !== undefined) { updates.push(`description = $${idx++}`); values.push(description || null); }
    if (due_date !== undefined) { updates.push(`due_date = $${idx++}`); values.push(due_date || null); }

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    values.push(taskId, user.id);
    const { rows } = await query(
      `UPDATE tasks SET ${updates.join(', ')} WHERE id = $${idx++} AND user_id = $${idx++} RETURNING *`,
      values
    );

    const updatedTask = rows[0];
    syncToTelegram(updatedTask, user, 'update').catch(() => {});

    return res.json(updatedTask);
  } catch (err) {
    console.error('[API] PATCH /tasks/:id error:', err.message);
    return res.status(500).json({ error: 'Failed to update task' });
  }
});

// ─────────────────────────────────────────────────────────
// POST /api/tasks/:id/done – Mark task as done
// ─────────────────────────────────────────────────────────
router.post('/:id/done', async (req, res) => {
  try {
    const user = await resolveUser(req, res);
    if (!user) return;

    const taskId = parseInt(req.params.id, 10);

    const { rows } = await query(
      `UPDATE tasks SET status = 'done' WHERE id = $1 AND user_id = $2 RETURNING *`,
      [taskId, user.id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Task not found' });
    }

    const task = rows[0];
    syncToTelegram(task, user, 'update').catch(() => {});

    return res.json(task);
  } catch (err) {
    console.error('[API] POST /tasks/:id/done error:', err.message);
    return res.status(500).json({ error: 'Failed to mark task done' });
  }
});

// ─────────────────────────────────────────────────────────
// POST /api/tasks/:id/reopen – Reopen a task
// ─────────────────────────────────────────────────────────
router.post('/:id/reopen', async (req, res) => {
  try {
    const user = await resolveUser(req, res);
    if (!user) return;

    const taskId = parseInt(req.params.id, 10);

    const { rows } = await query(
      `UPDATE tasks SET status = 'open' WHERE id = $1 AND user_id = $2 RETURNING *`,
      [taskId, user.id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Task not found' });
    }

    const task = rows[0];
    syncToTelegram(task, user, 'update').catch(() => {});

    return res.json(task);
  } catch (err) {
    console.error('[API] POST /tasks/:id/reopen error:', err.message);
    return res.status(500).json({ error: 'Failed to reopen task' });
  }
});

// ─────────────────────────────────────────────────────────
// DELETE /api/tasks/:id – Delete a task
// ─────────────────────────────────────────────────────────
router.delete('/:id', async (req, res) => {
  try {
    const user = await resolveUser(req, res);
    if (!user) return;

    const taskId = parseInt(req.params.id, 10);

    const { rowCount } = await query(
      'DELETE FROM tasks WHERE id = $1 AND user_id = $2',
      [taskId, user.id]
    );

    if (rowCount === 0) {
      return res.status(404).json({ error: 'Task not found' });
    }

    return res.json({ success: true });
  } catch (err) {
    console.error('[API] DELETE /tasks/:id error:', err.message);
    return res.status(500).json({ error: 'Failed to delete task' });
  }
});

module.exports = router;
