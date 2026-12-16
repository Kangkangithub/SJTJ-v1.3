/**
 * 管理员 AI 助手路由（仅管理员可访问）
 *
 *   POST   /api/admin-agent/chat                        自然语言指令 → Agent（只生成草稿）
 *   GET    /api/admin-agent/conversations               当前管理员的历史对话列表
 *   POST   /api/admin-agent/conversations               新建空对话
 *   GET    /api/admin-agent/conversations/:id           读取对话与消息（含草稿卡片状态）
 *   DELETE /api/admin-agent/conversations/:id           删除对话
 *   POST   /api/admin-agent/actions/:id/confirm         确认执行待确认草稿（写入 Neo4j + SQLite）
 *   POST   /api/admin-agent/actions/:id/cancel          取消待确认草稿
 *   GET    /api/admin-agent/changes                     最近的药材变更记录（审计日志，可撤销）
 *   POST   /api/admin-agent/changes/:id/undo            撤销指定变更
 */

const express = require("express");
const rateLimit = require("express-rate-limit");
const multer = require("multer");
const path = require("path");
const router = express.Router();
const { authenticateToken, requireAdmin } = require("../middleware/auth");
const adminAgentService = require("../services/adminAgentService");
const herbAdminService = require("../services/herbAdminService");
const conversationStore = require("../services/adminAgentConversationStore");
const adminMediaService = require("../services/adminMediaService");
const herbStatsService = require("../services/herbStatsService");

// 硬性权限控制：必须携带有效管理员 JWT
router.use(authenticateToken, requireAdmin);

const MAX_MEDIA_SIZE = Number(process.env.ADMIN_MEDIA_MAX_SIZE || 100 * 1024 * 1024); // 默认 100MB

const mediaUpload = multer({
  storage: multer.diskStorage({
    destination(req, file, cb) {
      cb(null, adminMediaService.getTempDir());
    },
    filename(req, file, cb) {
      const ext = path.extname(file.originalname || "").toLowerCase().slice(0, 10);
      cb(null, "tmp-" + Date.now() + "-" + Math.random().toString(36).slice(2, 10) + ext);
    }
  }),
  limits: { fileSize: MAX_MEDIA_SIZE, files: 1 },
  fileFilter(req, file, cb) {
    const check = adminMediaService.detectKind(file.originalname, file.mimetype);
    if (!check) {
      const err = new Error("仅支持视频（mp4/webm/mov）或图片（png/jpg/jpeg/webp/gif）文件");
      err.status = 400;
      err.code = "INVALID_MEDIA_TYPE";
      return cb(err);
    }
    cb(null, true);
  }
});

const actionLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: Number(process.env.ADMIN_AGENT_RATE_MAX || 20),
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "操作太频繁，请稍后再试" }
});

function currentUser(req) {
  return {
    userId: req.user && (req.user.userId || req.user.id),
    username: req.user && req.user.username,
    role: req.user && req.user.role
  };
}

// =============================================
// 素材上传（视频 / 图片，暂存临时目录，等待管理员确认导入）
// =============================================
router.post("/media/upload", actionLimiter, (req, res) => {
  mediaUpload.single("file")(req, res, async (err) => {
    if (err) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(413).json({ success: false, message: "文件过大，视频/图片不能超过 " + Math.round(MAX_MEDIA_SIZE / 1024 / 1024) + "MB" });
      }
      return res.status(400).json({ success: false, message: err.message || "上传失败" });
    }
    try {
      if (!req.file) return res.status(400).json({ success: false, message: "请选择要上传的视频或图片文件" });
      const record = await adminMediaService.registerUpload({ user: currentUser(req), file: req.file });
      if (!record.ok) return res.status(400).json({ success: false, message: record.message || "不支持的文件类型" });
      res.json({ success: true, data: record.data });
    } catch (error) {
      console.error("[AdminAgent] 上传素材失败:", error);
      res.status(500).json({ success: false, message: "上传失败：" + error.message });
    }
  });
});

// =============================================
// 对话历史
// =============================================
router.get("/conversations", async (req, res) => {
  try {
    const conversations = await conversationStore.listConversations(currentUser(req), 30);
    res.json({ success: true, data: { conversations } });
  } catch (error) {
    console.error("[AdminAgent] 读取对话列表失败:", error);
    res.status(500).json({ success: false, message: "读取对话列表失败：" + error.message });
  }
});

router.post("/conversations", async (req, res) => {
  try {
    const title = req.body && typeof req.body.title === "string" ? req.body.title : "新对话";
    const conv = await conversationStore.createConversation(currentUser(req), title);
    res.json({ success: true, data: { conversation: conv } });
  } catch (error) {
    console.error("[AdminAgent] 新建对话失败:", error);
    res.status(500).json({ success: false, message: "新建对话失败：" + error.message });
  }
});

router.get("/conversations/:id", async (req, res) => {
  try {
    const user = currentUser(req);
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ success: false, message: "无效的对话 ID" });
    const conversation = await conversationStore.getConversation(user, id);
    if (!conversation) return res.status(404).json({ success: false, message: "对话不存在或无权访问" });
    const messages = await conversationStore.getMessages(id);

    // 用最新 pending 状态刷新历史消息里的草稿卡片
    const pendingIds = [];
    messages.forEach((m) => (m.pendingActions || []).forEach((p) => { if (p && p.id) pendingIds.push(p.id); }));
    const statuses = await conversationStore.getPendingStatuses(pendingIds);
    messages.forEach((m) => {
      (m.pendingActions || []).forEach((p) => {
        if (p && p.id) p.status = statuses[p.id] || "expired";
      });
    });

    res.json({ success: true, data: { conversation, messages } });
  } catch (error) {
    console.error("[AdminAgent] 读取对话失败:", error);
    res.status(500).json({ success: false, message: "读取对话失败：" + error.message });
  }
});

router.delete("/conversations/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ success: false, message: "无效的对话 ID" });
    const ok = await conversationStore.deleteConversation(currentUser(req), id);
    if (!ok) return res.status(404).json({ success: false, message: "对话不存在或无权访问" });
    res.json({ success: true, data: { id, deleted: true } });
  } catch (error) {
    console.error("[AdminAgent] 删除对话失败:", error);
    res.status(500).json({ success: false, message: "删除对话失败：" + error.message });
  }
});

// =============================================
// 后台随机看板（每次请求随机挑选统计卡片与图表）
// =============================================
router.get("/dashboard", async (req, res) => {
  try {
    const pinned = String(req.query.pinned || "").split(",").map((x) => x.trim()).filter(Boolean);
    const data = await herbStatsService.getRandomDashboard({ pinned });
    res.json({ success: true, data });
  } catch (error) {
    console.error("[AdminAgent] dashboard 错误:", error);
    res.status(500).json({ success: false, message: "读取统计看板失败：" + error.message });
  }
});

// =============================================
// 对话（带上下文）
// =============================================
router.post("/chat", actionLimiter, async (req, res) => {
  try {
    const raw = req.body && req.body.message;
    const message = typeof raw === "string" ? raw.trim() : "";
    if (!message) return res.status(400).json({ success: false, message: "请输入指令内容" });
    if (message.length > 1000) return res.status(400).json({ success: false, message: "指令过长，请控制在 1000 字以内" });

    const user = currentUser(req);
    let conversationId = Number(req.body && (req.body.conversationId || req.body.conversation_id)) || null;
    let conversation = null;
    if (conversationId) {
      conversation = await conversationStore.getConversation(user, conversationId);
      if (!conversation) return res.status(404).json({ success: false, message: "对话不存在或无权访问" });
    } else {
      conversation = await conversationStore.createConversation(user, message.slice(0, 24));
      conversationId = conversation.id;
    }

    // 解析本次随指令上传的素材附件（视频/图片）
    const rawAttachments = Array.isArray(req.body && req.body.attachments) ? req.body.attachments : [];
    const attachmentIds = [...new Set(rawAttachments.map((x) => (typeof x === "string" ? x : (x && x.id))).filter(Boolean).map(String))].slice(0, 3);
    const resolvedAttachments = [];
    for (const attId of attachmentIds) {
      const rec = await adminMediaService.getAttachment(user, attId);
      if (!rec) return res.status(410).json({ success: false, code: "ATTACHMENT_EXPIRED", message: "上传的附件已过期或不存在，请重新上传" });
      resolvedAttachments.push(rec);
    }

    const history = await conversationStore.getContextMessages(conversationId, 12);
    const storedUserContent = message + (resolvedAttachments.length ? "\n[附件] " + resolvedAttachments.map((a) => a.originalName || a.id).join("、") : "");
    await conversationStore.appendMessage(conversationId, { role: "user", content: storedUserContent });

    console.log("[AdminAgent] 对话#" + conversationId + " 指令:", message.substring(0, 60) + (message.length > 60 ? "…" : "") + (resolvedAttachments.length ? "（附件 " + resolvedAttachments.length + " 个）" : ""));
    const result = await adminAgentService.answerWithAdminAgent(message, { user, history, attachments: resolvedAttachments });
    const answer = result.answer || "未能完成本次指令，请换一种说法重试。";

    const charts = Array.isArray(result.charts) ? result.charts : [];
    await conversationStore.appendMessage(conversationId, {
      role: "assistant",
      content: answer,
      steps: result.steps || [],
      pendingActions: result.pendingActions || [],
      charts
    });

    // 返回的待确认卡片带上初始状态
    const pendingActions = (result.pendingActions || []).map((p) => Object.assign({ status: "pending" }, p));
    res.json({
      success: true,
      data: {
        conversationId,
        conversationTitle: conversation.title,
        answer,
        steps: result.steps || [],
        pendingActions,
        herbs: result.herbs || [],
        charts,
        error: result.error || null
      }
    });
  } catch (error) {
    console.error("[AdminAgent] chat 错误:", error);
    res.status(500).json({ success: false, message: "管理助手暂时不可用：" + error.message });
  }
});

// =============================================
// 待确认操作
// =============================================
router.post("/actions/:id/confirm", actionLimiter, async (req, res) => {
  try {
    const id = String(req.params.id || "");
    const body = req.body || {};
    const confirmName = typeof body.confirmName === "string" ? body.confirmName : (typeof body.confirm_name === "string" ? body.confirm_name : "");
    const result = await herbAdminService.confirmPendingAction(currentUser(req), id, { confirmName });
    if (!result.ok) return res.status(result.status || 400).json({ success: false, code: result.code, message: result.message });
    res.json({ success: true, data: result });
  } catch (error) {
    console.error("[AdminAgent] confirm 错误:", error);
    res.status(500).json({ success: false, message: "执行失败：" + error.message });
  }
});

router.post("/actions/:id/cancel", async (req, res) => {
  try {
    const id = String(req.params.id || "");
    const result = await herbAdminService.cancelPendingAction(currentUser(req), id);
    if (!result.ok) return res.status(result.status || 400).json({ success: false, code: result.code, message: result.message });
    res.json({ success: true, data: result });
  } catch (error) {
    console.error("[AdminAgent] cancel 错误:", error);
    res.status(500).json({ success: false, message: "取消失败：" + error.message });
  }
});

// =============================================
// 变更记录与撤销
// =============================================
router.get("/changes", async (req, res) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 10, 1), 30);
    const changes = await herbAdminService.listChanges(limit);
    res.json({ success: true, data: { changes } });
  } catch (error) {
    console.error("[AdminAgent] changes 错误:", error);
    res.status(500).json({ success: false, message: "读取修改记录失败：" + error.message });
  }
});

router.post("/changes/:id/undo", actionLimiter, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ success: false, message: "无效的记录 ID" });
    const result = await herbAdminService.undoChange(currentUser(req), id);
    if (!result.ok) return res.status(409).json({ success: false, message: result.message });
    res.json({ success: true, data: result });
  } catch (error) {
    console.error("[AdminAgent] undo 错误:", error);
    res.status(500).json({ success: false, message: "撤销失败：" + error.message });
  }
});

module.exports = router;