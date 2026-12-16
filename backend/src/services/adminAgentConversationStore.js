/**
 * 管理员 AI 助手对话存储（SQLite）
 * 表：admin_agent_conversations / admin_agent_messages
 */

const databaseManager = require("../config/database-simple");

let ready = false;

function sqliteRun(db, sql, params = []) {
  return new Promise((resolve, reject) => { db.run(sql, params, function (err) { err ? reject(err) : resolve(this); }); });
}
function sqliteGet(db, sql, params = []) {
  return new Promise((resolve, reject) => { db.get(sql, params, (err, row) => { err ? reject(err) : resolve(row); }); });
}
function sqliteAll(db, sql, params = []) {
  return new Promise((resolve, reject) => { db.all(sql, params, (err, rows) => { err ? reject(err) : resolve(rows || []); }); });
}

async function ensureTables() {
  if (ready) return;
  const db = databaseManager.getDatabase();
  await sqliteRun(db, `CREATE TABLE IF NOT EXISTS admin_agent_conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    operator_id TEXT NOT NULL,
    operator_name TEXT,
    title TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )`);
  await sqliteRun(db, `CREATE TABLE IF NOT EXISTS admin_agent_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL,
    role TEXT NOT NULL,
    content TEXT,
    steps_json TEXT,
    pending_actions_json TEXT,
    charts_json TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
  const cols = await sqliteAll(db, "PRAGMA table_info(admin_agent_messages)");
  if (!cols.some((c) => c.name === "charts_json")) {
    await sqliteRun(db, "ALTER TABLE admin_agent_messages ADD COLUMN charts_json TEXT");
  }
  ready = true;
}

function operatorIdOf(user) {
  return String((user && (user.userId || user.id)) || "");
}

async function listConversations(user, limit = 30) {
  await ensureTables();
  const db = databaseManager.getDatabase();
  const lim = Math.min(Math.max(Number(limit) || 30, 1), 50);
  const rows = await sqliteAll(
    db,
    `SELECT c.id, c.title, c.created_at, c.updated_at,
            (SELECT COUNT(*) FROM admin_agent_messages m WHERE m.conversation_id = c.id) AS message_count
     FROM admin_agent_conversations c
     WHERE c.operator_id = ?
     ORDER BY c.updated_at DESC, c.id DESC
     LIMIT ?`,
    [operatorIdOf(user), lim]
  );
  return rows.map((r) => ({
    id: r.id,
    title: r.title || "新对话",
    messageCount: r.message_count || 0,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }));
}

async function createConversation(user, title) {
  await ensureTables();
  const db = databaseManager.getDatabase();
  const t = String(title || "新对话").trim().slice(0, 60) || "新对话";
  const result = await sqliteRun(
    db,
    "INSERT INTO admin_agent_conversations (operator_id, operator_name, title, created_at, updated_at) VALUES (?, ?, ?, datetime('now'), datetime('now'))",
    [operatorIdOf(user), String((user && user.username) || ""), t]
  );
  return { id: result.lastID, title: t };
}

async function getConversation(user, id) {
  await ensureTables();
  const db = databaseManager.getDatabase();
  const row = await sqliteGet(db, "SELECT * FROM admin_agent_conversations WHERE id = ?", [Number(id)]);
  if (!row) return null;
  if (String(row.operator_id) !== operatorIdOf(user)) return null;
  return { id: row.id, title: row.title || "新对话", createdAt: row.created_at, updatedAt: row.updated_at };
}

async function getMessages(conversationId) {
  await ensureTables();
  const db = databaseManager.getDatabase();
  const rows = await sqliteAll(
    db,
    "SELECT id, role, content, steps_json, pending_actions_json, charts_json, created_at FROM admin_agent_messages WHERE conversation_id = ? ORDER BY id ASC",
    [Number(conversationId)]
  );
  return rows.map((r) => {
    let steps = []; let pendingActions = []; let charts = [];
    try { steps = r.steps_json ? JSON.parse(r.steps_json) : []; } catch (e) { steps = []; }
    try { pendingActions = r.pending_actions_json ? JSON.parse(r.pending_actions_json) : []; } catch (e) { pendingActions = []; }
    try { charts = r.charts_json ? JSON.parse(r.charts_json) : []; } catch (e) { charts = []; }
    return { id: r.id, role: r.role, content: r.content || "", steps, pendingActions, charts, createdAt: r.created_at };
  });
}

async function appendMessage(conversationId, message) {
  await ensureTables();
  const db = databaseManager.getDatabase();
  const result = await sqliteRun(
    db,
    "INSERT INTO admin_agent_messages (conversation_id, role, content, steps_json, pending_actions_json, charts_json, created_at) VALUES (?, ?, ?, ?, ?, ?, datetime('now'))",
    [
      Number(conversationId),
      message.role === "assistant" ? "assistant" : "user",
      String(message.content || ""),
      message.steps && message.steps.length ? JSON.stringify(message.steps) : null,
      message.pendingActions && message.pendingActions.length ? JSON.stringify(message.pendingActions) : null,
      message.charts && message.charts.length ? JSON.stringify(message.charts) : null
    ]
  );
  await sqliteRun(db, "UPDATE admin_agent_conversations SET updated_at = datetime('now') WHERE id = ?", [Number(conversationId)]);
  return result.lastID;
}

async function deleteConversation(user, id) {
  await ensureTables();
  const db = databaseManager.getDatabase();
  const row = await sqliteGet(db, "SELECT id, operator_id FROM admin_agent_conversations WHERE id = ?", [Number(id)]);
  if (!row || String(row.operator_id) !== operatorIdOf(user)) return false;
  await sqliteRun(db, "DELETE FROM admin_agent_messages WHERE conversation_id = ?", [Number(id)]);
  await sqliteRun(db, "DELETE FROM admin_agent_conversations WHERE id = ?", [Number(id)]);
  return true;
}

async function getContextMessages(conversationId, limit = 12) {
  await ensureTables();
  const db = databaseManager.getDatabase();
  const lim = Math.min(Math.max(Number(limit) || 12, 2), 30);
  const rows = await sqliteAll(
    db,
    "SELECT role, content FROM admin_agent_messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?",
    [Number(conversationId), lim]
  );
  return rows.reverse().map((r) => ({ role: r.role, content: r.content || "" }));
}

async function getPendingStatuses(ids) {
  await ensureTables();
  const list = (ids || []).filter(Boolean).map(String);
  if (!list.length) return {};
  const db = databaseManager.getDatabase();
  const placeholders = list.map(() => "?").join(",");
  try {
    const rows = await sqliteAll(db, `SELECT id, status FROM pending_herb_actions WHERE id IN (${placeholders})`, list);
    const map = {};
    rows.forEach((r) => { map[r.id] = r.status; });
    return map;
  } catch (e) {
    return {};
  }
}

module.exports = {
  listConversations,
  createConversation,
  getConversation,
  getMessages,
  appendMessage,
  deleteConversation,
  getContextMessages,
  getPendingStatuses
};