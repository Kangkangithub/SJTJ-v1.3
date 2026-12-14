/**
 * QA 图片附件临时存储（仅内存）
 *
 * 按需求不保存用户原图：上传后只保留 buffer 到本次 Agent 回答完成（或 TTL 过期）。
 * 前台用 X-QA-Client-Id 区分访客/用户上下文；不落盘、不写 SQLite/CFS。
 */
const crypto = require('crypto');

const TTL_MS = Number(process.env.QA_ATTACHMENT_TTL_MS || 10 * 60 * 1000);
const MAX_PER_OWNER = Number(process.env.QA_MAX_ATTACHMENTS || 3);
const MAX_TOTAL = Number(process.env.QA_ATTACHMENT_MAX_TOTAL || 200);
const store = new Map();

function getOwnerKey(req) {
  const clientId = String((req.headers && req.headers['x-qa-client-id']) || '').trim().slice(0, 80);
  if (clientId) {
    return 'c:' + crypto.createHash('sha256').update(clientId).digest('hex').slice(0, 32);
  }
  const ip = req.ip || (req.socket && req.socket.remoteAddress) || '';
  return 'ip:' + crypto.createHash('sha256').update(ip).digest('hex').slice(0, 32);
}

function cleanup() {
  const now = Date.now();
  for (const [id, item] of store) {
    if (item.expiresAt <= now) store.delete(id);
  }
}

function countForOwner(owner) {
  cleanup();
  let count = 0;
  for (const item of store.values()) {
    if (item.owner === owner) count++;
  }
  return count;
}

function addAttachment(owner, file) {
  cleanup();
  if (countForOwner(owner) >= MAX_PER_OWNER) {
    const error = new Error('一次最多上传 ' + MAX_PER_OWNER + ' 张图片');
    error.status = 429;
    error.code = 'ATTACHMENT_LIMIT';
    throw error;
  }
  if (store.size >= MAX_TOTAL) {
    const error = new Error('当前上传人数较多，请稍后再试');
    error.status = 503;
    error.code = 'ATTACHMENT_BUSY';
    throw error;
  }

  const id = crypto.randomBytes(16).toString('hex');
  const now = Date.now();
  const item = {
    id,
    owner,
    buffer: file.buffer,
    mime: file.mimetype || 'image/jpeg',
    name: String(file.originalname || 'image').slice(0, 120),
    size: Number(file.size || (file.buffer && file.buffer.length) || 0),
    createdAt: now,
    expiresAt: now + TTL_MS
  };
  store.set(id, item);
  return { id, name: item.name, mime: item.mime, size: item.size, expiresAt: item.expiresAt };
}

function getAttachments(owner, ids) {
  cleanup();
  if (!Array.isArray(ids)) return null;
  const unique = [];
  ids.forEach(function(raw) {
    const id = String(raw || '').trim();
    if (id && unique.indexOf(id) === -1) unique.push(id);
  });
  if (!unique.length) return null;
  const result = [];
  for (const id of unique) {
    const item = store.get(id);
    if (!item || item.owner !== owner) return null;
    result.push(item);
  }
  return result;
}

function removeAttachment(owner, id) {
  const item = store.get(String(id || ''));
  if (item && item.owner === owner) store.delete(item.id);
}

function removeMany(ids) {
  if (!Array.isArray(ids)) return;
  ids.forEach(function(id) { store.delete(String(id || '')); });
}

const cleanupTimer = setInterval(cleanup, 60 * 1000);
if (cleanupTimer.unref) cleanupTimer.unref();

module.exports = {
  getOwnerKey,
  addAttachment,
  getAttachments,
  removeAttachment,
  removeMany,
  countForOwner,
  cleanup,
  MAX_PER_OWNER,
  TTL_MS
};
