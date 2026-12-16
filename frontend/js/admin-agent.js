/**
 * 管理后台 · AI 管理助手前端逻辑（仅管理员可用）
 * - 对话式指令：查询 / 新增 / 修改 / 删除 / 撤销
 * - 对话历史：服务端持久化，支持切换、删除、新对话
 * - 草稿卡片：字段预览、diff、来源、警告、确认写入 / 取消 / 撤销
 * - 最近修改记录（可撤销）
 */
(function () {
  "use strict";

  var API_BASE = "/api";
  var ACTION_LABELS = { add: "新增", update: "修改", delete: "删除", media: "素材" };
  var STEP_LABELS = { thought: "思考", tool_call: "调用工具", tool_result: "工具结果", answer: "最终回答", error: "错误" };
  var PENDING_STATUS_LABELS = { confirmed: "已执行", cancelled: "已取消", expired: "已过期", failed: "执行失败", pending: "待确认" };
  var state = { token: "", busy: false, initialized: false, typingEl: null, conversationId: null, conversations: [], attachments: [], uploading: 0 };

  var els = {};

  document.addEventListener("DOMContentLoaded", init);

  function init() {
    els.card = document.getElementById("adminAgentCard");
    if (!els.card) return;
    state.token = localStorage.getItem("authToken") || localStorage.getItem("token") || "";
    if (!state.token) return;
    cacheElements();
    bindEvents();
    refreshConversations();
    refreshChanges();
    state.initialized = true;
  }

  function cacheElements() {
    els.log = document.getElementById("adminAgentLog");
    els.empty = document.getElementById("adminAgentEmpty");
    els.form = document.getElementById("adminAgentForm");
    els.input = document.getElementById("adminAgentInput");
    els.sendBtn = document.getElementById("adminAgentSendBtn");
    els.newBtn = document.getElementById("adminAgentNewBtn");
    els.convList = document.getElementById("adminAgentConvList");
    els.changesList = document.getElementById("adminAgentChangesList");
    els.attachBtn = document.getElementById("adminAgentAttachBtn");
    els.mediaInput = document.getElementById("adminAgentMediaInput");
    els.mediaTray = document.getElementById("adminAgentMediaTray");
    els.quick = document.getElementById("adminAgentQuick");
  }

  function bindEvents() {
    els.form.addEventListener("submit", function (event) {
      event.preventDefault();
      sendMessage(els.input.value);
    });
    els.input.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendMessage(els.input.value);
      }
    });
    els.input.addEventListener("input", autoGrow);
    if (els.newBtn) els.newBtn.addEventListener("click", startNewConversation);
    els.log.addEventListener("click", function (event) {
      var chip = event.target.closest("[data-agent-prompt]");
      if (chip) sendMessage(chip.getAttribute("data-agent-prompt"));
    });
    if (els.convList) {
      els.convList.addEventListener("click", function (event) {
        var delBtn = event.target.closest("[data-conv-delete]");
        if (delBtn) { deleteConversation(Number(delBtn.getAttribute("data-conv-delete"))); return; }
        var openBtn = event.target.closest("[data-conv-open]");
        if (openBtn) openConversation(Number(openBtn.getAttribute("data-conv-open")));
      });
    }
    if (els.changesList) {
      els.changesList.addEventListener("click", function (event) {
        var btn = event.target.closest("[data-change-undo]");
        if (btn) undoChange(Number(btn.getAttribute("data-change-undo")), btn);
      });
    }
    if (els.attachBtn && els.mediaInput) {
      els.attachBtn.addEventListener("click", function () { els.mediaInput.click(); });
      els.mediaInput.addEventListener("change", function () {
        var file = els.mediaInput.files && els.mediaInput.files[0];
        if (file) uploadMediaFile(file);
        els.mediaInput.value = "";
      });
    }
    if (els.mediaTray) {
      els.mediaTray.addEventListener("click", function (event) {
        var btn = event.target.closest("[data-media-remove]");
        if (btn) removeAttachment(btn.getAttribute("data-media-remove"));
      });
    }
    if (els.quick) {
      els.quick.addEventListener("click", function (event) {
        var chip = event.target.closest("[data-agent-prompt]");
        if (chip) sendMessage(chip.getAttribute("data-agent-prompt"));
      });
    }
  }

  // =============================================
  // 素材附件上传（视频 / 图片）
  // =============================================
  function formatSize(bytes) {
    var n = Number(bytes) || 0;
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + " MB";
    if (n >= 1024) return Math.round(n / 1024) + " KB";
    return n + " B";
  }

  function renderMediaTray() {
    if (!els.mediaTray) return;
    if (!state.attachments.length) {
      els.mediaTray.hidden = true;
      els.mediaTray.innerHTML = "";
      return;
    }
    els.mediaTray.hidden = false;
    els.mediaTray.innerHTML = state.attachments.map(function (att) {
      var kindLabel = att.kind === "video" ? "视频" : "图片";
      return '<span class="admin-agent-media-chip">' +
        '<span class="media-kind">' + kindLabel + '</span>' +
        '<span class="media-name" title="' + esc(att.originalName) + '">' + esc(att.originalName) + '</span>' +
        '<span class="media-size">' + esc(formatSize(att.size)) + '</span>' +
        '<button type="button" class="media-remove" data-media-remove="' + esc(att.id) + '" title="移除附件" aria-label="移除附件">×</button>' +
        '</span>';
    }).join("");
  }

  async function uploadMediaFile(file) {
    if (!file) return;
    var maxBytes = 100 * 1024 * 1024;
    if (file.size > maxBytes) {
      appendAssistantText("文件过大：视频/图片不能超过 100MB。");
      return;
    }
    state.uploading += 1;
    if (els.sendBtn) els.sendBtn.disabled = true;
    if (els.mediaTray) {
      els.mediaTray.hidden = false;
      els.mediaTray.innerHTML = '<span class="admin-agent-media-chip is-uploading"><span class="media-kind">上传中</span><span class="media-name">' + esc(file.name) + '</span></span>';
    }
    try {
      var form = new FormData();
      form.append("file", file);
      var response = await fetch(API_BASE + "/admin-agent/media/upload", {
        method: "POST",
        headers: { Authorization: "Bearer " + state.token },
        body: form
      });
      var data = await response.json().catch(function () { return {}; });
      if (!response.ok || !data.success) {
        throw new Error(data.message || "上传失败");
      }
      state.attachments.push(data.data);
    } catch (error) {
      appendAssistantText("附件上传失败：" + (error.message || "请稍后重试"));
    } finally {
      state.uploading = Math.max(0, state.uploading - 1);
      renderMediaTray();
      if (els.sendBtn) els.sendBtn.disabled = state.busy || state.uploading > 0;
    }
  }

  function removeAttachment(id) {
    state.attachments = state.attachments.filter(function (a) { return a.id !== id; });
    renderMediaTray();
  }

  function autoGrow() {
    if (!els.input) return;
    els.input.style.height = "auto";
    els.input.style.height = Math.min(els.input.scrollHeight, 140) + "px";
  }

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeUrl(url) {
    var u = String(url || "").trim();
    return /^https?:\/\//i.test(u) ? u : "";
  }

  function authHeaders(extra) {
    var headers = Object.assign({ "Content-Type": "application/json" }, extra || {});
    if (state.token) headers.Authorization = "Bearer " + state.token;
    return headers;
  }

  async function apiJson(path, options) {
    var opts = options || {};
    var response = await fetch(API_BASE + path, Object.assign({}, opts, { headers: authHeaders(opts.headers || {}) }));
    var data = await response.json().catch(function () { return {}; });
    if (!response.ok || data.success === false) {
      var err = new Error(data.message || "请求失败，请稍后重试");
      err.status = response.status;
      throw err;
    }
    return data;
  }

  function scrollToBottom() {
    if (els.log) els.log.scrollTop = els.log.scrollHeight;
  }

  function hideEmpty() {
    if (els.empty) els.empty.hidden = true;
  }

  function showEmptyState() {
    if (!els.log) return;
    if (window.AdminCharts) window.AdminCharts.disposeWithin(els.log);
    els.log.innerHTML = "";
    if (els.empty) {
      els.empty.hidden = false;
      els.log.appendChild(els.empty);
    }
  }

  function appendUserMessage(text) {
    hideEmpty();
    var el = document.createElement("div");
    el.className = "admin-agent-msg user";
    el.innerHTML = '<div class="admin-agent-bubble">' + esc(text) + "</div>";
    els.log.appendChild(el);
    scrollToBottom();
  }

  function appendAssistantText(text) {
    hideEmpty();
    var el = document.createElement("div");
    el.className = "admin-agent-msg assistant";
    el.innerHTML = '<div class="admin-agent-bubble">' + esc(text) + "</div>";
    els.log.appendChild(el);
    scrollToBottom();
    return el;
  }

  function showTyping() {
    hideEmpty();
    var el = document.createElement("div");
    el.className = "admin-agent-msg assistant admin-agent-typing";
    el.innerHTML = '<div class="admin-agent-bubble">正在思考并调用工具…</div>';
    els.log.appendChild(el);
    state.typingEl = el;
    scrollToBottom();
  }

  function removeTyping() {
    if (state.typingEl && state.typingEl.parentNode) state.typingEl.parentNode.removeChild(state.typingEl);
    state.typingEl = null;
  }

  function stepsHtml(steps) {
    if (!Array.isArray(steps) || !steps.length) return "";
    var rows = steps.map(function (step) {
      if (!step) return "";
      var label = STEP_LABELS[step.type] || step.type || "步骤";
      var text = step.content || "";
      if (step.type === "tool_call") text = step.tool + " " + JSON.stringify(step.args || {});
      if (text.length > 700) text = text.slice(0, 700) + "…";
      return '<div class="admin-agent-step"><strong>' + esc(label) + "：</strong>" + esc(text) + "</div>";
    }).join("");
    return '<details class="admin-agent-steps"><summary>执行过程（' + steps.length + ' 步）</summary><div class="admin-agent-steps-body">' + rows + "</div></details>";
  }

  function renderAssistantMessage(data) {
    hideEmpty();
    var wrap = document.createElement("div");
    wrap.className = "admin-agent-msg assistant";

    var bubble = document.createElement("div");
    bubble.className = "admin-agent-bubble";
    bubble.textContent = data.answer || "已完成。";
    wrap.appendChild(bubble);

    var steps = stepsHtml(data.steps);
    if (steps) wrap.insertAdjacentHTML("beforeend", steps);

    (data.pendingActions || []).forEach(function (pending) {
      wrap.appendChild(renderPendingAction(pending));
    });

    (data.charts || []).forEach(function (chart) {
      if (window.AdminCharts) wrap.appendChild(window.AdminCharts.createChartCard(chart));
    });

    els.log.appendChild(wrap);
    scrollToBottom();
  }

  function fieldsHtml(fields) {
    if (!Array.isArray(fields) || !fields.length) return "";
    var items = fields.map(function (f) {
      return '<div class="admin-agent-field"><span class="field-label">' + esc(f.label || "") + '</span><span class="field-value">' + esc(f.value || "") + "</span></div>";
    }).join("");
    return '<div class="admin-agent-fields">' + items + "</div>";
  }

  function diffHtml(diff) {
    if (!Array.isArray(diff) || !diff.length) return "";
    var rows = diff.map(function (d) {
      return '<div class="admin-agent-diff-row"><span class="diff-label">' + esc(d.label || d.field || "") + '：</span><span class="diff-before">' + esc(d.before || "（空）") + '</span><span class="diff-arrow">→</span><span class="diff-after">' + esc(d.after || "（空）") + "</span></div>";
    }).join("");
    return '<div class="admin-agent-diff">' + rows + "</div>";
  }

  function warningsHtml(warnings) {
    if (!Array.isArray(warnings) || !warnings.length) return "";
    return '<ul class="admin-agent-warnings">' + warnings.map(function (w) { return "<li>" + esc(w) + "</li>"; }).join("") + "</ul>";
  }

  function sourcesHtml(sources) {
    if (!Array.isArray(sources) || !sources.length) return "";
    var items = sources.map(function (s, i) {
      var url = safeUrl(s.url);
      var title = s.title || s.siteName || url || "来源";
      var label = "[" + (i + 1) + "] " + title + (s.siteName ? "（" + s.siteName + "，权威度 " + (s.authority == null ? "-" : s.authority) + "）" : "");
      if (url) return '<div><a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(label) + "</a></div>";
      return "<div>" + esc(label) + "</div>";
    }).join("");
    return '<div class="admin-agent-sources"><strong>参考来源</strong>' + items + "</div>";
  }

  function renderPendingAction(pending) {
    var action = pending.action || "add";
    var status = pending.status || "pending";
    var isActionable = status === "pending";
    var card = document.createElement("div");
    card.className = "admin-agent-action" + (status === "confirmed" ? " is-done" : (status === "cancelled" || status === "expired" ? " is-cancelled" : ""));
    card.setAttribute("data-action-id", pending.id || "");
    card.setAttribute("data-action-type", action);

    var html = '<div class="admin-agent-action-head">' +
      '<span class="admin-agent-action-tag ' + esc(action) + '">' + esc(ACTION_LABELS[action] || action) + "</span>" +
      '<span class="admin-agent-action-herb">' + esc(pending.herbName || "") + "</span>" +
      '<span class="admin-agent-action-summary">' + esc(pending.summary || "") + "</span>" +
      "</div>";
    html += fieldsHtml(pending.fields);
    html += diffHtml(pending.diff);
    html += warningsHtml(pending.warnings);
    html += sourcesHtml(pending.sources);

    if (!isActionable) {
      var stLabel = PENDING_STATUS_LABELS[status] || status;
      html += '<div class="admin-agent-action-status ' + (status === "confirmed" ? "ok" : "") + '" data-action-status>' + esc(stLabel) + "</div>";
      card.innerHTML = html;
      return card;
    }

    if (action === "delete") {
      html += '<div class="admin-agent-confirm-row">' +
        '<input type="text" class="admin-agent-confirm-input" data-confirm-input placeholder="请输入完整药名「' + esc(pending.herbName) + '」确认删除" autocomplete="off">' +
        '<button type="button" class="btn danger" data-action-confirm disabled>确认删除</button>' +
        '<button type="button" class="btn secondary" data-action-cancel>取消</button>' +
        "</div>";
    } else {
      var confirmLabel = action === "media" ? "确认导入" : "确认写入";
      html += '<div class="admin-agent-action-actions">' +
        '<button type="button" class="btn btn-primary" data-action-confirm>' + confirmLabel + '</button>' +
        '<button type="button" class="btn secondary" data-action-cancel>取消</button>' +
        "</div>";
    }
    html += '<div class="admin-agent-action-status" data-action-status></div>';
    card.innerHTML = html;

    var confirmBtn = card.querySelector("[data-action-confirm]");
    var cancelBtn = card.querySelector("[data-action-cancel]");
    var confirmInput = card.querySelector("[data-confirm-input]");

    if (confirmInput && confirmBtn) {
      confirmInput.addEventListener("input", function () {
        confirmBtn.disabled = confirmInput.value.trim() !== String(pending.herbName || "").trim();
      });
    }
    if (confirmBtn) confirmBtn.addEventListener("click", function () { confirmAction(pending, card, confirmInput ? confirmInput.value : ""); });
    if (cancelBtn) cancelBtn.addEventListener("click", function () { cancelAction(pending, card); });
    return card;
  }

  function setCardStatus(card, text, type) {
    var statusEl = card.querySelector("[data-action-status]");
    if (!statusEl) return;
    statusEl.textContent = text || "";
    statusEl.className = "admin-agent-action-status" + (type ? " " + type : "");
  }

  function disableCard(card) {
    card.querySelectorAll("button, input").forEach(function (node) { node.disabled = true; });
  }

  async function confirmAction(pending, card, confirmName) {
    disableCard(card);
    setCardStatus(card, "执行中…", "");
    try {
      var res = await apiJson("/admin-agent/actions/" + encodeURIComponent(pending.id) + "/confirm", {
        method: "POST",
        body: JSON.stringify({ confirmName: confirmName || "" })
      });
      var data = res.data || {};
      pending.status = "confirmed";
      card.classList.add("is-done");
      setCardStatus(card, data.message || "操作已完成", "ok");
      if (data.auditId) {
        var undoBtn = document.createElement("button");
        undoBtn.type = "button";
        undoBtn.className = "btn secondary";
        undoBtn.textContent = "撤销本次操作";
        undoBtn.addEventListener("click", function () { undoChange(data.auditId, undoBtn); });
        var actions = card.querySelector(".admin-agent-action-actions, .admin-agent-confirm-row");
        if (actions) actions.appendChild(undoBtn);
      }
      notifyHerbsChanged();
    } catch (error) {
      card.classList.remove("is-done");
      setCardStatus(card, error.message || "执行失败", "err");
      if (error.status === 400 && pending.action === "delete") {
        var input = card.querySelector("[data-confirm-input]");
        var btn = card.querySelector("[data-action-confirm]");
        if (input) { input.disabled = false; input.focus(); }
        if (btn) btn.disabled = true;
        var cancel = card.querySelector("[data-action-cancel]");
        if (cancel) cancel.disabled = false;
      }
    }
  }

  async function cancelAction(pending, card) {
    disableCard(card);
    setCardStatus(card, "正在取消…", "");
    try {
      await apiJson("/admin-agent/actions/" + encodeURIComponent(pending.id) + "/cancel", { method: "POST", body: "{}" });
      pending.status = "cancelled";
      card.classList.add("is-cancelled");
      setCardStatus(card, "已取消该操作", "");
    } catch (error) {
      setCardStatus(card, error.message || "取消失败", "err");
    }
  }

  async function undoChange(auditId, btn) {
    if (!auditId) return;
    if (btn) { btn.disabled = true; btn.textContent = "撤销中…"; }
    try {
      var res = await apiJson("/admin-agent/changes/" + encodeURIComponent(auditId) + "/undo", { method: "POST", body: "{}" });
      var msg = (res.data && res.data.message) || "已撤销";
      appendAssistantText(msg);
      if (btn) btn.textContent = "已撤销";
      notifyHerbsChanged();
    } catch (error) {
      if (btn) { btn.disabled = false; btn.textContent = "撤销本次操作"; }
      appendAssistantText(error.message || "撤销失败");
    }
  }

  function notifyHerbsChanged() {
    try { window.dispatchEvent(new CustomEvent("admin:herbs-changed")); } catch (e) { /* ignore */ }
    refreshChanges();
  }

  // =============================================
  // 对话历史管理
  // =============================================
  function formatTime(value) {
    var s = String(value || "").replace("T", " ");
    return s.slice(5, 16);
  }

  function renderConversations() {
    if (!els.convList) return;
    if (!state.conversations.length) {
      els.convList.innerHTML = '<div class="admin-agent-conv-empty">暂无历史对话</div>';
      return;
    }
    els.convList.innerHTML = state.conversations.map(function (conv) {
      var active = Number(conv.id) === Number(state.conversationId) ? " active" : "";
      return '<div class="admin-agent-conv-item' + active + '">' +
        '<button type="button" class="admin-agent-conv-open" data-conv-open="' + esc(conv.id) + '" title="' + esc(conv.title) + '">' +
        '<span class="admin-agent-conv-title">' + esc(conv.title || "新对话") + "</span>" +
        '<span class="admin-agent-conv-time">' + esc(formatTime(conv.updatedAt || conv.createdAt)) + " · " + esc(conv.messageCount || 0) + " 条</span>" +
        "</button>" +
        '<button type="button" class="admin-agent-conv-del" data-conv-delete="' + esc(conv.id) + '" aria-label="删除对话" title="删除对话">×</button>' +
        "</div>";
    }).join("");
  }

  async function refreshConversations() {
    if (!els.convList) return;
    try {
      var res = await apiJson("/admin-agent/conversations", { method: "GET" });
      state.conversations = (res.data && res.data.conversations) || [];
      renderConversations();
    } catch (error) {
      els.convList.innerHTML = '<div class="admin-agent-conv-empty">读取历史对话失败</div>';
    }
  }

  function startNewConversation() {
    state.conversationId = null;
    showEmptyState();
    renderConversations();
    if (els.input) els.input.focus();
  }

  async function openConversation(id) {
    if (!id || state.busy) return;
    try {
      var res = await apiJson("/admin-agent/conversations/" + encodeURIComponent(id), { method: "GET" });
      var data = res.data || {};
      state.conversationId = Number(id);
      renderConversationMessages(data.messages || []);
      renderConversations();
    } catch (error) {
      appendAssistantText(error.message || "读取对话失败");
    }
  }

  function renderConversationMessages(messages) {
    if (!els.log) return;
    if (window.AdminCharts) window.AdminCharts.disposeWithin(els.log);
    els.log.innerHTML = "";
    if (!messages.length) { showEmptyState(); return; }
    messages.forEach(function (msg) {
      if (msg.role === "user") {
        appendUserMessage(msg.content || "");
      } else {
        renderAssistantMessage({
          answer: msg.content || "",
          steps: msg.steps || [],
          pendingActions: msg.pendingActions || [],
          charts: msg.charts || []
        });
      }
    });
    scrollToBottom();
  }

  async function deleteConversation(id) {
    if (!id) return;
    if (!window.confirm("确定删除这条历史对话吗？")) return;
    try {
      await apiJson("/admin-agent/conversations/" + encodeURIComponent(id), { method: "DELETE" });
      if (Number(state.conversationId) === Number(id)) {
        state.conversationId = null;
        showEmptyState();
      }
      await refreshConversations();
    } catch (error) {
      appendAssistantText(error.message || "删除对话失败");
    }
  }

  // =============================================
  // 发送消息
  // =============================================
  async function sendMessage(rawText) {
    var text = String(rawText || "").trim();
    if (!text || state.busy || state.uploading > 0) return;
    var atts = state.attachments.slice();
    state.busy = true;
    els.sendBtn.disabled = true;
    els.input.value = "";
    autoGrow();
    appendUserMessage(text + (atts.length ? "\n[附件] " + atts.map(function (a) { return a.originalName; }).join("、") : ""));
    state.attachments = [];
    renderMediaTray();
    showTyping();
    try {
      var res = await apiJson("/admin-agent/chat", {
        method: "POST",
        body: JSON.stringify({ message: text, conversationId: state.conversationId || undefined, attachments: atts.map(function (a) { return a.id; }) })
      });
      removeTyping();
      var data = res.data || {};
      if (data.conversationId) state.conversationId = data.conversationId;
      renderAssistantMessage(data);
      refreshConversations();
    } catch (error) {
      removeTyping();
      var msg = error.message || "请求失败，请稍后重试";
      if (error.status === 401 || error.status === 403) msg = "登录已过期或无管理权限，请重新登录后再试。";
      appendAssistantText(msg);
    } finally {
      state.busy = false;
      els.sendBtn.disabled = false;
      els.input.focus();
    }
  }

  async function refreshChanges() {
    if (!els.changesList) return;
    try {
      var res = await apiJson("/admin-agent/changes?limit=8", { method: "GET" });
      var list = (res.data && res.data.changes) || [];
      if (!list.length) { els.changesList.textContent = "暂无修改记录"; return; }
      els.changesList.innerHTML = list.map(function (item) {
        var statusLabel = item.status === "applied" ? "已生效" : (item.status === "undone" ? "已撤销" : item.status);
        var pillClass = item.status === "applied" ? "applied" : "undone";
        var when = String(item.createdAt || "").replace("T", " ").slice(0, 19);
        var undoBtn = item.canUndo ? '<button type="button" class="btn secondary" data-change-undo="' + esc(item.id) + '">撤销</button>' : "";
        return '<div class="admin-agent-change-row">' +
          '<div class="change-main"><span class="admin-agent-change-pill ' + pillClass + '">' + esc(statusLabel) + "</span>" +
          "<strong>" + esc(ACTION_LABELS[item.action] || item.action) + " " + esc(item.herbName || "") + "</strong>" +
          (item.summary ? " <span class=\"change-meta\">" + esc(item.summary) + "</span>" : "") + "</div>" +
          '<span class="change-meta">' + esc(when) + (item.operatorName ? " · " + esc(item.operatorName) : "") + "</span>" +
          undoBtn + "</div>";
      }).join("");
    } catch (error) {
      els.changesList.textContent = "读取修改记录失败：" + (error.message || "");
    }
  }
})();