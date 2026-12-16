/**
 * 管理员 AI 助手素材上传 / 媒体导入服务
 *
 * - 上传：先把视频/图片保存到 uploads/tmp-admin-agent 临时目录，并登记 admin_agent_attachments
 * - 导入（管理员确认后）：复制为 uploads/videos/<药材名>.<ext> 或 uploads/herbs/<药材名>.<ext>
 * - 替换前自动备份旧素材，支持撤销恢复
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const databaseManager = require("../config/database-simple");

const UPLOAD_ROOT = path.join(__dirname, "../../uploads");
const HERB_IMAGE_DIR = path.join(UPLOAD_ROOT, "herbs");
const HERB_VIDEO_DIR = path.join(UPLOAD_ROOT, "videos");
const TEMP_DIR = path.join(UPLOAD_ROOT, "tmp-admin-agent");
const BACKUP_DIR = path.join(UPLOAD_ROOT, "_media_backups");

const KIND_DIRS = { image: HERB_IMAGE_DIR, video: HERB_VIDEO_DIR };
const KIND_EXTS = {
  image: [".png", ".jpg", ".jpeg", ".webp", ".gif"],
  video: [".mp4", ".webm", ".mov"]
};
const ATTACHMENT_TTL_MS = 60 * 60 * 1000; // 上传后 60 分钟内可用于导入

let tableReady = false;

function sqliteRun(db, sql, params = []) {
  return new Promise((resolve, reject) => { db.run(sql, params, function (err) { err ? reject(err) : resolve(this); }); });
}
function sqliteGet(db, sql, params = []) {
  return new Promise((resolve, reject) => { db.get(sql, params, (err, row) => { err ? reject(err) : resolve(row); }); });
}
function sqliteAll(db, sql, params = []) {
  return new Promise((resolve, reject) => { db.all(sql, params, (err, rows) => { err ? reject(err) : resolve(rows || []); }); });
}

function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* ignore */ }
}

async function ensureTable() {
  if (tableReady) return;
  const db = databaseManager.getDatabase();
  await sqliteRun(db, `CREATE TABLE IF NOT EXISTS admin_agent_attachments (
    id TEXT PRIMARY KEY,
    operator_id TEXT,
    original_name TEXT,
    stored_path TEXT,
    mime TEXT,
    kind TEXT,
    ext TEXT,
    size INTEGER,
    created_at TEXT DEFAULT (datetime('now')),
    expires_at TEXT,
    used INTEGER DEFAULT 0
  )`);
  tableReady = true;
}

function getTempDir() {
  ensureDir(TEMP_DIR);
  return TEMP_DIR;
}

function detectKind(originalName, mime) {
  const ext = path.extname(String(originalName || "")).toLowerCase();
  if (KIND_EXTS.video.includes(ext)) return { kind: "video", ext };
  if (KIND_EXTS.image.includes(ext)) return { kind: "image", ext };
  // 扩展名缺失时按 MIME 粗略判断
  const m = String(mime || "").toLowerCase();
  if (m.startsWith("video/")) return { kind: "video", ext: ext || ".mp4" };
  if (m.startsWith("image/")) return { kind: "image", ext: ext || ".png" };
  return null;
}

function listHerbFiles(kind, herbName) {
  const dir = KIND_DIRS[kind];
  const exts = KIND_EXTS[kind];
  if (!dir || !exts) return [];
  const target = String(herbName || "").trim().toLowerCase();
  if (!target) return [];
  try {
    return fs.readdirSync(dir).filter((file) => {
      const ext = path.extname(file).toLowerCase();
      if (!exts.includes(ext)) return false;
      return path.basename(file, path.extname(file)).trim().toLowerCase() === target;
    }).sort();
  } catch (e) {
    return [];
  }
}

async function cleanupExpired() {
  try {
    await ensureTable();
    const db = databaseManager.getDatabase();
    const nowIso = new Date().toISOString();
    const rows = await sqliteAll(db, "SELECT id, stored_path FROM admin_agent_attachments WHERE used = 1 OR expires_at < ?", [nowIso]);
    for (const row of rows) {
      try { if (row.stored_path && fs.existsSync(row.stored_path)) fs.unlinkSync(row.stored_path); } catch (e) { /* ignore */ }
    }
    if (rows.length) await sqliteRun(db, "DELETE FROM admin_agent_attachments WHERE used = 1 OR expires_at < ?", [nowIso]);
  } catch (e) { /* 清理失败不影响主流程 */ }
}

async function registerUpload({ user, file }) {
  const detected = detectKind(file && file.originalname, file && file.mimetype);
  if (!detected) {
    try { if (file && file.path) fs.unlinkSync(file.path); } catch (e) { /* ignore */ }
    return { ok: false, message: "仅支持视频（mp4/webm/mov）或图片（png/jpg/jpeg/webp/gif）文件" };
  }
  await ensureTable();
  await cleanupExpired();
  const db = databaseManager.getDatabase();
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + ATTACHMENT_TTL_MS).toISOString();
  const operatorId = String((user && (user.userId || user.id)) || "");
  await sqliteRun(
    db,
    `INSERT INTO admin_agent_attachments (id, operator_id, original_name, stored_path, mime, kind, ext, size, created_at, expires_at, used)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, 0)`,
    [id, operatorId, file.originalname || ("file" + detected.ext), file.path, file.mimetype || "", detected.kind, detected.ext, file.size || 0, expiresAt]
  );
  return {
    ok: true,
    data: {
      id,
      originalName: file.originalname || "",
      kind: detected.kind,
      ext: detected.ext,
      mime: file.mimetype || "",
      size: file.size || 0,
      expiresAt
    }
  };
}

async function getAttachment(user, id) {
  await ensureTable();
  const db = databaseManager.getDatabase();
  const row = await sqliteGet(db, "SELECT * FROM admin_agent_attachments WHERE id = ?", [String(id || "")]);
  if (!row) return null;
  const operatorId = String((user && (user.userId || user.id)) || "");
  if (String(row.operator_id) !== operatorId) return null;
  if (row.used || new Date(row.expires_at).getTime() < Date.now() || !fs.existsSync(row.stored_path)) {
    try { if (row.stored_path && fs.existsSync(row.stored_path)) fs.unlinkSync(row.stored_path); } catch (e) { /* ignore */ }
    await sqliteRun(db, "DELETE FROM admin_agent_attachments WHERE id = ?", [row.id]);
    return null;
  }
  return {
    id: row.id,
    originalName: row.original_name || "",
    storedPath: row.stored_path,
    mime: row.mime || "",
    kind: row.kind === "image" ? "image" : "video",
    ext: row.ext || "",
    size: row.size || 0,
    expiresAt: row.expires_at
  };
}

async function markAttachmentUsed(id) {
  if (!id) return;
  try {
    await ensureTable();
    const db = databaseManager.getDatabase();
    await sqliteRun(db, "UPDATE admin_agent_attachments SET used = 1 WHERE id = ?", [String(id)]);
  } catch (e) { /* ignore */ }
}

function describeHerbMedia(herbName) {
  const build = (kind) => listHerbFiles(kind, herbName).map((filename) => {
    const full = path.join(KIND_DIRS[kind], filename);
    let size = 0;
    let updatedAt = null;
    try { const st = fs.statSync(full); size = st.size; updatedAt = st.mtime.toISOString(); } catch (e) { /* ignore */ }
    const url = (kind === "video" ? "/uploads/videos/" : "/uploads/herbs/") + encodeURIComponent(filename);
    return { filename, kind, url, size, updatedAt };
  });
  return { images: build("image"), videos: build("video") };
}

async function removeMedia({ herbName, kind, filename }) {
  const h = String(herbName || "").trim();
  const k = kind === "video" ? "video" : (kind === "image" ? "image" : "");
  const f = String(filename || "").trim();
  if (!h || !k || !f) return { ok: false, message: "缺少药材名、素材类型或文件名" };
  const files = listHerbFiles(k, h);
  if (!files.includes(f)) return { ok: false, message: "素材不存在或不属于该药材" };
  const from = path.join(KIND_DIRS[k], f);
  try {
    const backupTag = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);
    const backupDir = path.join(BACKUP_DIR, backupTag);
    ensureDir(backupDir);
    const to = path.join(backupDir, f);
    fs.copyFileSync(from, to);
    fs.unlinkSync(from);
    const afterFiles = listHerbFiles(k, h);
    return {
      ok: true,
      targetFile: f,
      kind: k,
      herbName: h,
      before: { kind: k, herbName: h, media: null, backups: [{ from, to, filename: f }] },
      after: { kind: k, herbName: h, media: afterFiles, importedFile: null }
    };
  } catch (error) {
    return { ok: false, message: "删除素材失败：" + (error && error.message || error) };
  }
}

async function importMedia(payload) {
  const herbName = String(payload.herbName || "").trim();
  const kind = payload.kind === "image" ? "image" : (payload.kind === "video" ? "video" : "");
  if (!herbName || !kind) return { ok: false, message: "缺少药材名或素材类型" };
  if (/[\\/:*?"<>|]|\.\./.test(herbName)) return { ok: false, message: "药材名包含非法字符，无法保存素材" };
  const ext = String(payload.ext || "").toLowerCase();
  if (!KIND_EXTS[kind].includes(ext)) return { ok: false, message: "不支持的素材扩展名：" + ext };

  const storedPath = path.resolve(String(payload.storedPath || ""));
  const tempRoot = path.resolve(TEMP_DIR);
  if (!storedPath.startsWith(tempRoot + path.sep) || !fs.existsSync(storedPath)) {
    return { ok: false, message: "上传的临时文件已过期或不存在，请重新上传" };
  }

  try {
    ensureDir(KIND_DIRS[kind]);
    const existing = listHerbFiles(kind, herbName);
    const backupTag = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);
    const backups = [];
    for (const file of existing) {
      const from = path.join(KIND_DIRS[kind], file);
      const backupDir = path.join(BACKUP_DIR, backupTag);
      ensureDir(backupDir);
      const to = path.join(backupDir, file);
      fs.copyFileSync(from, to);
      backups.push({ from, to, filename: file });
      fs.unlinkSync(from);
    }
    const targetPath = path.join(KIND_DIRS[kind], herbName + ext);
    fs.copyFileSync(storedPath, targetPath);
    try { fs.unlinkSync(storedPath); } catch (e) { /* ignore */ }

    const afterFiles = listHerbFiles(kind, herbName);
    return {
      ok: true,
      targetFile: path.basename(targetPath),
      kind,
      herbName,
      before: { kind, herbName, media: payload.beforeMedia || null, backups },
      after: { kind, herbName, media: afterFiles, importedFile: path.basename(targetPath) }
    };
  } catch (error) {
    return { ok: false, message: "保存素材失败：" + (error && error.message || error) };
  }
}

async function undoMedia(before, after) {
  const b = before || {};
  const a = after || {};
  const kind = b.kind || a.kind;
  const herbName = b.herbName || a.herbName;
  if (!kind || !KIND_DIRS[kind] || !herbName) return { ok: false, message: "缺少素材信息，无法撤销" };

  try {
    const current = listHerbFiles(kind, herbName);
    for (const file of current) {
      try { fs.unlinkSync(path.join(KIND_DIRS[kind], file)); } catch (e) { /* ignore */ }
    }

    const backups = Array.isArray(b.backups) ? b.backups : [];
    for (const bk of backups) {
      if (!bk || !bk.from || !bk.to) continue;
      ensureDir(path.dirname(bk.from));
      if (fs.existsSync(bk.to)) {
        if (fs.existsSync(bk.from)) { try { fs.unlinkSync(bk.from); } catch (e) { /* ignore */ } }
        fs.copyFileSync(bk.to, bk.from);
        try { fs.unlinkSync(bk.to); } catch (e) { /* ignore */ }
      }
    }
    for (const bk of backups) {
      try {
        const dir = path.dirname(bk.to);
        if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
      } catch (e) { /* ignore */ }
    }
    return { ok: true, message: "已撤销「" + herbName + "」的素材导入" };
  } catch (error) {
    return { ok: false, message: "撤销素材导入失败：" + (error && error.message || error) };
  }
}

module.exports = {
  getTempDir,
  describeHerbMedia,
  removeMedia,
  detectKind,
  listHerbFiles,
  registerUpload,
  getAttachment,
  markAttachmentUsed,
  importMedia,
  undoMedia,
  cleanupExpired
};