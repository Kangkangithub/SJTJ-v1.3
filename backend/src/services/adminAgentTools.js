/**
 * 管理员专用 Agent 工具集（仅管理员 + 仅管理员 Agent 使用）
 *
 * 工具：
 *   find_herb                 查询库中是否已有药材（药名/别名/拼音）
 *   web_lookup_herb           DeepSeek 联网检索药材资料并生成草稿（不写库）
 *   propose_herb_change       生成待管理员确认的变更草稿（不写库）
 *   undo_last_herb_change     撤销最近一次已执行的变更（审计快照恢复）
 *
 * 写入数据库只会发生在管理员点击确认后由 REST 接口执行，Agent 本身不能直接提交。
 */

const herbAdminService = require("./herbAdminService");
const herbWebLookupService = require("./herbWebLookupService");
const herbStatsService = require("./herbStatsService");

const FIELD_DEFS = [
  { key: "name", label: "药材名称" },
  { key: "pinyin", label: "拼音" },
  { key: "latin_name", label: "拉丁名" },
  { key: "alias", label: "别名" },
  { key: "category", label: "分类" },
  { key: "region", label: "产地" },
  { key: "properties_qi", label: "性（气）" },
  { key: "properties_flavor", label: "味" },
  { key: "meridians", label: "归经" },
  { key: "efficacies", label: "功效标签" },
  { key: "description", label: "描述" },
  { key: "efficacy", label: "功效概述" },
  { key: "usage_dosage", label: "用法用量" },
  { key: "caution", label: "注意事项" },
  { key: "is_common", label: "常用药材" }
];

const FIELD_KEYS = FIELD_DEFS.map((f) => f.key);
const ACTION_LABELS = { add: "新增", update: "修改", delete: "删除" };

function formatFieldValue(key, value) {
  if (key === "is_common") return Number(value) ? "是" : "否";
  if (Array.isArray(value)) return value.filter(Boolean).join("、");
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

function pickHerbFields(input) {
  const src = input || {};
  const out = {};
  FIELD_DEFS.forEach(({ key }) => {
    const v = src[key];
    if (key === "is_common") out[key] = Number(v) ? 1 : 0;
    else if (key === "properties_qi" || key === "properties_flavor" || key === "meridians" || key === "efficacies") out[key] = Array.isArray(v) ? v.slice() : [];
    else out[key] = v == null ? "" : String(v);
  });
  return out;
}

function buildFieldsPreview(herb) {
  const list = [];
  FIELD_DEFS.forEach(({ key, label }) => {
    const text = formatFieldValue(key, herb[key]);
    if (!text) return;
    if (key === "is_common" && !Number(herb[key])) return;
    list.push({ label, value: text });
  });
  return list;
}

function computeDiff(before, after) {
  const list = [];
  FIELD_DEFS.forEach(({ key, label }) => {
    const b = formatFieldValue(key, before[key]);
    const a = formatFieldValue(key, after[key]);
    if (b !== a) list.push({ field: key, label, before: b || "（空）", after: a || "（空）" });
  });
  return list;
}

function buildNewNodeWarnings(herb, dropdowns) {
  const warnings = [];
  if (!dropdowns) return warnings;
  const has = (arr, v) => (arr || []).some((x) => String(x).trim().toLowerCase() === String(v).trim().toLowerCase());
  const summarize = (items) => items.slice(0, 6).join("、") + (items.length > 6 ? " 等共 " + items.length + " 个" : "");

  if (herb.category && !has(dropdowns.categories, herb.category)) warnings.push("将新建分类节点：" + herb.category);
  if (herb.region && !has(dropdowns.regions, herb.region)) warnings.push("将新建产地节点：" + herb.region);

  const newQi = (herb.properties_qi || []).filter((v) => !has(dropdowns.properties_qi, v));
  if (newQi.length) warnings.push("将新建性（气）节点：" + summarize(newQi));

  const newFlavor = (herb.properties_flavor || []).filter((v) => !has(dropdowns.properties_flavor, v));
  if (newFlavor.length) warnings.push("将新建味节点：" + summarize(newFlavor));

  const newMer = (herb.meridians || []).filter((v) => !has(dropdowns.meridians, v));
  if (newMer.length) warnings.push("将新建归经节点：" + summarize(newMer));

  const newEff = (herb.efficacies || []).filter((v) => !has(dropdowns.efficacies, v));
  if (newEff.length) warnings.push("将新建功效节点：" + summarize(newEff));

  return warnings;
}

function buildHerbSummaryLine(herb) {
  const parts = [];
  if (herb.pinyin) parts.push("拼音：" + herb.pinyin);
  if (herb.category) parts.push("分类：" + herb.category);
  if (herb.region) parts.push("产地：" + herb.region);
  if (herb.is_common) parts.push("常用药材");
  if (herb.description) parts.push("描述：" + (herb.description.length > 80 ? herb.description.slice(0, 80) + "…" : herb.description));
  if (herb.usage_dosage) parts.push("用法用量：" + herb.usage_dosage);
  return parts.join("；");
}

function normalizeAction(action) {
  const a = String(action || "").trim().toLowerCase();
  if (["add", "create", "insert", "新增", "加入", "添加"].includes(a)) return "add";
  if (["update", "edit", "modify", "修改", "更新", "编辑"].includes(a)) return "update";
  if (["delete", "remove", "del", "删除", "移除"].includes(a)) return "delete";
  return "";
}

function parseMaybeJson(value) {
  if (value == null) return null;
  if (typeof value === "object") return value;
  if (typeof value === "string") {
    const s = value.trim();
    if (!s) return null;
    try { return JSON.parse(s); } catch (e) { return null; }
  }
  return null;
}

// =============================================
// 工具 1：find_herb（含图片/视频素材检查）
// =============================================
function formatMediaLines(media) {
  const img = media && media.hasImage
    ? "有（" + media.images.length + " 张：" + media.images.join("、") + "）"
    : "无";
  const vid = media && media.hasVideo
    ? "有（" + media.videos.length + " 个：" + media.videos.join("、") + "）"
    : "无";
  return ["图片素材：" + img, "视频素材：" + vid];
}

function mediaTag(media) {
  const parts = [];
  parts.push(media && media.hasImage ? "有图" : "无图");
  parts.push(media && media.hasVideo ? "有视频" : "无视频");
  return parts.join("/");
}

function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + " MB";
  if (n >= 1024) return Math.round(n / 1024) + " KB";
  return n + " B";
}

const findHerbTool = {
  name: "find_herb",
  description: "查询数据库中是否已有某味药材（同时匹配药名、别名、拼音），并返回该药材的图片/视频素材情况（是否有多媒体）。新增药材前必须先调用本工具检查是否已存在；修改、删除前也可用来确认药材是否存在；回答“数据库里某药材的信息”时必须调用",
  parameters: { name: "要查询的药材名或关键词，如“三七”" },
  async run(args) {
    const q = String((args && (args.name || args.query || args.herb)) || "").trim();
    if (!q) return { text: "缺少查询的药材名", herbs: [], found: false };
    const list = await herbAdminService.findHerbs(q, { limit: 6 });
    const exact = list.find((x) => x.exact) || null;
    const aliasHit = list.find((x) => x.matchedByAlias) || null;
    const names = list.map((x) => x.name);

    if (exact) {
      const media = herbAdminService.getHerbMediaInfo(exact.name);
      const lines = [
        "[已存在] 数据库中存在药材「" + exact.name + "」。",
        "数据库：Neo4j + SQLite 已同步收录。",
        buildHerbSummaryLine(exact)
      ].filter(Boolean);
      formatMediaLines(media).forEach((line) => lines.push(line));
      lines.push("如需修改或删除，请告知要改的字段或确认要删除。");
      return { text: lines.join("\n"), herbs: names, found: true, exactName: exact.name, media };
    }
    if (aliasHit) {
      const media = herbAdminService.getHerbMediaInfo(aliasHit.name);
      const lines = [
        "[别名匹配] 数据库中没有名为「" + q + "」的药材，但别名匹配到药材「" + aliasHit.name + "」（别名：" + (aliasHit.alias || "无") + "）。",
        "这很可能就是管理员要找的药材；如需修改或删除请使用该药名。"
      ];
      formatMediaLines(media).forEach((line) => lines.push(line));
      return { text: lines.join("\n"), herbs: names, found: false, aliasOf: aliasHit.name, media };
    }
    if (list.length) {
      const lines = ["[不存在] 数据库中没有名为「" + q + "」的药材。相近结果："];
      list.slice(0, 5).forEach((h, i) => {
        const tag = mediaTag(herbAdminService.getHerbMediaInfo(h.name));
        lines.push((i + 1) + ". " + h.name + (h.pinyin ? "（" + h.pinyin + "）" : "") + "［" + tag + "］");
      });
      return { text: lines.join("\n"), herbs: names, found: false };
    }
    return { text: "[不存在] 数据库中没有找到与「" + q + "」相关的药材。", herbs: [], found: false };
  }
};

// =============================================
// 工具 2：web_lookup_herb
// =============================================
const webLookupHerbTool = {
  name: "web_lookup_herb",
  description: "通过 DeepSeek 联网搜索（Search API + Fetch API）检索某味药材的权威资料，并整理成结构化草稿（性味、归经、功效、用法用量、注意事项、来源链接）。不写数据库；新增药材且库中不存在时调用",
  parameters: { name: "药材名，如“三七”", question: "可选：管理员原始请求，帮助理解检索意图" },
  async run(args, context) {
    const name = String((args && (args.name || args.herb)) || "").trim();
    if (!name) return { text: "缺少药材名", draftId: null };
    const result = await herbWebLookupService.lookupHerb(name, { oriQuestion: context && context.question });
    if (!result.ok) {
      return {
        text: "联网检索未完成：" + result.message + "。\n如果管理员在消息里已经提供了药材字段，可以直接调用 propose_herb_change（action=add，fields={...}）生成草稿；否则请管理员补充字段或稍后重试。",
        draftId: null
      };
    }

    const draftId = "draft_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
    if (context) {
      context.drafts = context.drafts || new Map();
      context.drafts.set(draftId, { draft: result.draft, sources: result.sources, queries: result.queries, warnings: result.warnings });
    }

    const lines = [
      "联网检索完成：执行 " + result.queries.length + " 条查询，共返回 " + result.rawCount + " 条结果，采用 " + result.sources.length + " 个来源。",
      "draft_id: " + draftId,
      "草稿内容："
    ];
    FIELD_DEFS.forEach(({ key, label }) => {
      const text = formatFieldValue(key, result.draft[key]);
      if (text && !(key === "is_common" && !result.draft[key])) lines.push("- " + label + "：" + text);
    });
    if (result.draft.missing_fields && result.draft.missing_fields.length) {
      lines.push("- 资料缺失/不确定字段：" + result.draft.missing_fields.join("、"));
    }
    if (result.warnings && result.warnings.length) lines.push("提示：" + result.warnings.join("；"));
    lines.push("来源：");
    result.sources.slice(0, 5).forEach((s, i) => {
      lines.push("  [" + (i + 1) + "] " + (s.title || s.siteName || "网页") + "（权威度 " + s.authority + "）" + s.url);
    });
    lines.push("下一步：调用 propose_herb_change，参数 {\"action\":\"add\",\"draft_id\":\"" + draftId + "\"}。");
    return { text: lines.join("\n"), draftId, sources: result.sources };
  }
};

// =============================================
// 工具 3：propose_herb_change
// =============================================
const proposeHerbChangeTool = {
  name: "propose_herb_change",
  description: "生成待管理员确认的药材变更草稿（不直接写库）。action=add：新增药材（传 draft_id 或 fields）；action=update：修改已有药材（传 name 和 changes，只写要改的字段）；action=delete：删除已有药材（传 name）。管理员在界面点击确认后才会真正写入数据库",
  parameters: {
    action: "add | update | delete",
    name: "药材名（update/delete 必填；add 可选）",
    draft_id: "add 时可传 web_lookup_herb 返回的 draft_id",
    fields: "add 时可选：直接提供字段对象，如 {\"name\":\"三七\",\"properties_qi\":[\"温\"]}",
    changes: "update 时必填：要修改的字段对象，如 {\"usage_dosage\":\"3-9g，煎服\"}"
  },
  async run(args, context) {
    if (!context || !context.user || context.user.role !== "admin") {
      return { text: "无权限：仅管理员可以执行药材数据变更操作。" };
    }
    const safeArgs = args || {};
    const action = normalizeAction(safeArgs.action);
    if (!action) return { text: "action 参数无效，应为 add / update / delete 之一。" };

    context.pendingActions = context.pendingActions || [];
    context.herbs = context.herbs || [];

    if (action === "add") return proposeAdd(safeArgs, context);
    if (action === "update") return proposeUpdate(safeArgs, context);
    return proposeDelete(safeArgs, context);
  }
};

async function proposeAdd(args, context) {
  let source = {};
  const draftEntry = args.draft_id && context.drafts ? context.drafts.get(args.draft_id) : null;
  if (draftEntry && draftEntry.draft) source = Object.assign({}, draftEntry.draft);
  const fieldsObj = parseMaybeJson(args.fields);
  if (fieldsObj) source = Object.assign({}, source, fieldsObj);
  if (args.herb && typeof args.herb === "object") source = Object.assign({}, source, args.herb);
  if (args.data && typeof args.data === "object") source = Object.assign({}, source, args.data);
  // 兼容直接放在 args 上的字段
  FIELD_KEYS.forEach((key) => { if (args[key] !== undefined && source[key] === undefined) source[key] = args[key]; });
  if (args.name && !source.name) source.name = args.name;
  // 也允许中文常用别名参数
  if (args.usage && !source.usage_dosage) source.usage_dosage = args.usage;
  if (args.qi && !source.properties_qi) source.properties_qi = args.qi;
  if (args.flavor && !source.properties_flavor) source.properties_flavor = args.flavor;
  if (args.meridian && !source.meridians) source.meridians = args.meridian;
  if (args.efficacy_list && !source.efficacies) source.efficacies = args.efficacy_list;

  const herb = herbAdminService.normalizeHerbPayload(source);
  if (!herb.name) return { text: "缺少药材名称，无法生成新增草稿。" };

  const existing = await herbAdminService.findHerbs(herb.name, { limit: 6 });
  const exact = existing.find((x) => x.exact);
  if (exact) {
    return {
      text: "[已存在] 数据库已存在药材「" + exact.name + "」，无需重复新增。" + buildHerbSummaryLine(exact) + "\n如需修改内容，请调用 propose_herb_change(action=update)。",
      herbs: [exact.name]
    };
  }
  const aliasHit = existing.find((x) => x.matchedByAlias);

  const dropdowns = await herbAdminService.getDropdownValues();
  const warnings = buildNewNodeWarnings(herb, dropdowns);
  if (aliasHit) warnings.unshift("注意：已有别名匹配的药材「" + aliasHit.name + "」（别名：" + (aliasHit.alias || "") + "），请确认不是同一味药材");
  const missing = [];
  if (!herb.properties_qi.length && !herb.properties_flavor.length) missing.push("性味");
  if (!herb.meridians.length) missing.push("归经");
  if (!herb.efficacies.length && !herb.efficacy) missing.push("功效");
  if (!herb.usage_dosage) missing.push("用法用量");
  if (!herb.caution) missing.push("注意事项");
  if (missing.length) warnings.push("以下字段为空，可后续再补：" + missing.join("、"));

  const sources = draftEntry && Array.isArray(draftEntry.sources) ? draftEntry.sources : [];
  const fieldsPreview = buildFieldsPreview(herb);
  const summary = "新增药材【" + herb.name + "】";
  const payload = { action: "add", herb, sources, summary };
  const preview = {
    action: "add", herbName: herb.name, summary,
    fields: fieldsPreview, diff: [], warnings, sources, requiresNameConfirm: false
  };
  const pending = await herbAdminService.createPendingAction(context.user, payload, preview);
  const pendingAction = Object.assign({ id: pending.id, expiresAt: pending.expiresAt }, preview);
  context.pendingActions.push(pendingAction);
  context.herbs.push(herb.name);

  const textLines = [
    "已生成新增草稿（pending_action_id=" + pending.id + "），尚未写入数据库。",
    "草稿字段：" + fieldsPreview.map((f) => f.label + "=" + (f.value.length > 40 ? f.value.slice(0, 40) + "…" : f.value)).join("；")
  ];
  if (warnings.length) textLines.push("提示：" + warnings.join("；"));
  if (sources.length) textLines.push("来源数量：" + sources.length);
  textLines.push("请提示管理员核对下方草稿卡片并点击“确认写入”；管理员确认前不要声称已经写入。");
  return { text: textLines.join("\n"), pendingActions: [pendingAction], herbs: [herb.name] };
}

async function proposeUpdate(args, context) {
  const name = String(args.name || args.herb || "").trim();
  if (!name) return { text: "缺少要修改的药材名称。" };
  const detail = await herbAdminService.getHerbDetail(name);
  if (!detail) return { text: "[不存在] 数据库中没有药材「" + name + "」，无法修改。" };

  let changes = parseMaybeJson(args.changes) || parseMaybeJson(args.fields) || parseMaybeJson(args.update);
  if (!changes && typeof args.changes === "string" && !parseMaybeJson(args.changes)) return { text: "changes 不是合法的 JSON 对象，请重新提供要修改的字段。" };
  if (!changes) changes = {};
  if (typeof changes === "object") {
    if (args.usage) changes.usage_dosage = args.usage;
    if (args.dosage) changes.usage_dosage = args.dosage;
    if (args.qi) changes.properties_qi = args.qi;
    if (args.flavor) changes.properties_flavor = args.flavor;
    if (args.meridian) changes.meridians = args.meridian;
    if (args.efficacy_list) changes.efficacies = args.efficacy_list;
  }
  const changeKeys = Object.keys(changes).filter((k) => changes[k] !== undefined && changes[k] !== null && changes[k] !== "");
  if (!changeKeys.length) return { text: "没有提供要修改的字段，请说明需要修改哪一项（如用法用量、注意事项、分类、归经等）。" };

  const before = pickHerbFields(detail);
  const after = herbAdminService.applyHerbChanges(before, changes);
  if (after.name !== before.name) {
    const conflict = await herbAdminService.getHerbDetail(after.name);
    if (conflict) return { text: "[冲突] 目标名称「" + after.name + "」已存在，无法改名。" };
  }

  const diff = computeDiff(before, after);
  if (!diff.length) return { text: "未检测到字段变化，请确认要修改的内容与当前值不同。" };

  const dropdowns = await herbAdminService.getDropdownValues();
  const warnings = buildNewNodeWarnings(after, dropdowns);

  const changedLabels = diff.map((d) => d.label);
  const summary = "修改药材【" + name + "】" + (after.name !== before.name ? "（改名为 " + after.name + "）" : "") + "：" + changedLabels.join("、");
  const payload = { action: "update", oldName: name, before, after, sources: [], summary };
  const preview = {
    action: "update", herbName: after.name, previousName: name, summary,
    fields: buildFieldsPreview(after), diff, warnings, sources: [], requiresNameConfirm: false
  };
  const pending = await herbAdminService.createPendingAction(context.user, payload, preview);
  const pendingAction = Object.assign({ id: pending.id, expiresAt: pending.expiresAt }, preview);
  context.pendingActions.push(pendingAction);
  context.herbs.push(after.name);

  const lines = [
    "已生成修改草稿（pending_action_id=" + pending.id + "），尚未写入数据库。",
    "变更内容："
  ];
  diff.forEach((d) => lines.push("- " + d.label + "：" + d.before + " → " + d.after));
  if (warnings.length) lines.push("提示：" + warnings.join("；"));
  lines.push("请提示管理员核对下方草稿卡片并点击“确认写入”。");
  return { text: lines.join("\n"), pendingActions: [pendingAction], herbs: [after.name] };
}

async function proposeDelete(args, context) {
  const name = String(args.name || args.herb || "").trim();
  if (!name) return { text: "缺少要删除的药材名称。" };
  const detail = await herbAdminService.getHerbDetail(name);
  if (!detail) return { text: "[不存在] 数据库中没有药材「" + name + "」，无需删除。" };

  const formulas = await herbAdminService.getFormulaReferences(name);
  if (formulas.length) {
    return {
      text: "[无法删除] 药材「" + name + "」被以下方剂引用，不能删除：" + formulas.map((f) => f.name + (f.role ? "（" + f.role + "）" : "")).join("、") + "。请先解除方剂引用后再删除。"
    };
  }

  const before = pickHerbFields(detail);
  const summary = "删除药材【" + name + "】";
  const payload = { action: "delete", name, before, sources: [], summary };
  const preview = {
    action: "delete", herbName: name, summary,
    fields: buildFieldsPreview(detail).slice(0, 6),
    diff: [], warnings: ["删除是高风险管理操作，确认时需要输入完整药名，删除后可撤销恢复"],
    sources: [], requiresNameConfirm: true
  };
  const pending = await herbAdminService.createPendingAction(context.user, payload, preview);
  const pendingAction = Object.assign({ id: pending.id, expiresAt: pending.expiresAt }, preview);
  context.pendingActions.push(pendingAction);
  context.herbs.push(name);

  return {
    text: "已生成删除草稿（pending_action_id=" + pending.id + "），尚未删除任何数据。\n删除操作需要管理员在下方草稿卡片中输入完整药名「" + name + "」后点击确认删除；删除后可通过“撤销”恢复。请提示管理员完成这一步。",
    pendingActions: [pendingAction],
    herbs: [name]
  };
}

// =============================================
// 工具 4：propose_herb_media_import —— 为药材导入本次上传的视频/图片素材
// =============================================
const proposeHerbMediaTool = {
  name: "propose_herb_media_import",
  description: "为某味已存在的药材导入管理员本次上传的视频或图片素材（只生成待确认草稿，不直接写文件）。管理员上传附件并要求导入给某味药材时调用；确认后保存为 uploads/videos/<药材名>.<扩展名> 或 uploads/herbs/<药材名>.<扩展名>，并支持撤销",
  parameters: {
    herb: "药材名，如“当归”",
    attachment_id: "可选：本次上传附件的 id（只有一个附件时可省略）",
    media_type: "可选：video 或 image（默认按附件类型自动判断）"
  },
  async run(args, context) {
    if (!context || !context.user || context.user.role !== "admin") {
      return { text: "无权限：仅管理员可以执行药材素材导入。" };
    }
    const herbName = String((args && (args.herb || args.name)) || "").trim();
    if (!herbName) return { text: "缺少药材名称：请告诉我要把这个素材导入给哪味药材。" };

    const attachments = Array.isArray(context.attachments) ? context.attachments : [];
    if (!attachments.length) {
      return { text: "本次对话没有上传附件。请管理员先点击输入区左侧的附件按钮上传视频或图片，然后再告诉我导入给哪味药材。" };
    }
    const wantId = args && (args.attachment_id || args.attachmentId);
    let attachment = wantId ? attachments.find((a) => a.id === String(wantId)) : attachments[0];
    if (!attachment) return { text: "找不到对应的附件，请管理员重新上传后再试。" };

    const wantType = String((args && (args.media_type || args.mediaType)) || "").toLowerCase();
    if (wantType && wantType !== attachment.kind) {
      return { text: "附件类型不匹配：上传的是" + (attachment.kind === "video" ? "视频" : "图片") + "，但要求的是" + (wantType === "video" ? "视频" : "图片") + "。" };
    }

    const detail = await herbAdminService.getHerbDetail(herbName);
    if (!detail) return { text: "[不存在] 数据库中没有药材「" + herbName + "」，请先确认药材名或先新增该药材。" };

    const beforeMedia = herbAdminService.getHerbMediaInfo(herbName);
    const kind = attachment.kind === "image" ? "image" : "video";
    const ext = String(attachment.ext || "").toLowerCase();
    const herbNameSafe = detail.name || herbName;
    const targetFile = herbNameSafe + ext;
    const targetDirLabel = kind === "video" ? "uploads/videos" : "uploads/herbs";
    const existing = kind === "video" ? beforeMedia.videos : beforeMedia.images;
    const warnings = [];
    if (existing.length) {
      warnings.push("该药材已有" + (kind === "video" ? "视频" : "图片") + "素材（" + existing.join("、") + "），确认导入后将被新素材替换（可撤销恢复）");
    }
    const summary = "为药材【" + herbNameSafe + "】导入" + (kind === "video" ? "视频" : "图片") + "素材：" + (attachment.originalName || targetFile);
    const fields = [
      { label: "药材", value: herbNameSafe },
      { label: "素材类型", value: kind === "video" ? "视频" : "图片" },
      { label: "原始文件名", value: attachment.originalName || targetFile },
      { label: "文件大小", value: formatSize(attachment.size) },
      { label: "保存位置", value: targetDirLabel + "/" + targetFile }
    ];

    const payload = {
      action: "media",
      herbName: herbNameSafe,
      kind,
      ext,
      targetFile,
      attachmentId: attachment.id,
      storedPath: attachment.storedPath,
      originalName: attachment.originalName,
      size: attachment.size,
      mime: attachment.mime,
      beforeMedia,
      summary
    };
    context.pendingActions = context.pendingActions || [];
    const preview = {
      action: "media", herbName: herbNameSafe, summary,
      fields, diff: [], warnings, sources: [], requiresNameConfirm: false
    };
    const pending = await herbAdminService.createPendingAction(context.user, payload, preview);
    const pendingAction = Object.assign({ id: pending.id, expiresAt: pending.expiresAt }, preview);
    context.pendingActions.push(pendingAction);
    if (context.herbs) context.herbs.push(herbNameSafe);

    const lines = [
      "已生成素材导入草稿（pending_action_id=" + pending.id + "），尚未写入素材库。",
      fields.map((f) => f.label + "=" + f.value).join("；")
    ];
    if (warnings.length) lines.push("提示：" + warnings.join("；"));
    lines.push("请提示管理员核对下方草稿卡片并点击“确认导入”；管理员确认前不要声称已经导入。");
    return { text: lines.join("\n"), pendingActions: [pendingAction], herbs: [herbNameSafe] };
  }
};

// =============================================
// 工具 4.5：query_stats —— 知识库统计分析（返回可渲染图表）
// =============================================
const queryStatsTool = {
  name: "query_stats",
  description: "统计药材知识库数据并由后端生成图表卡片（数字必须来自本工具，不能自己估算）。metric 支持：overview 总览（药材总数/常用/方剂/分类/产地/图片视频覆盖）、category 分类分布、region 产地分布、meridian 归经排行、efficacy 功效排行、property 性味分布、media 图片/视频素材覆盖度、quality 字段缺失体检。当管理员问“有多少/统计/分布/排行/占比/覆盖度/缺失/体检”等统计分析问题时必须调用；返回的 charts 会由系统自动渲染在回答下方",
  parameters: {
    metric: "overview | category | region | meridian | efficacy | property | media | quality",
    limit: "可选：返回前 N 项，默认 10，最大 20"
  },
  async run(args, context) {
    if (!context || !context.user || context.user.role !== "admin") {
      return { text: "无权限：仅管理员可以查看统计分析。" };
    }
    const metric = String((args && (args.metric || args.type || args.dimension)) || "overview");
    const limit = Math.min(Math.max(Number(args && args.limit) || 10, 1), 20);
    const result = await herbStatsService.getStatsForAgent(metric, { limit });
    return {
      text: result.text + "\n（已生成统计图表卡片，系统会自动展示在下方；请用简洁中文总结关键数字，不要重复罗列所有数据。）",
      charts: result.charts || []
    };
  }
};

// =============================================
// 工具 4：undo_last_herb_change
// =============================================
const undoLastHerbChangeTool = {
  name: "undo_last_herb_change",
  description: "撤销管理员最近一次已经执行的药材新增/修改/删除操作（基于审计快照恢复）。仅在用户明确说“撤销上一步/撤销刚才的操作/恢复”时调用",
  parameters: { log_id: "可选：指定要撤销的变更记录 ID；不传则撤销当前管理员最近一次可撤销的操作" },
  async run(args, context) {
    if (!context || !context.user || context.user.role !== "admin") {
      return { text: "无权限：仅管理员可以执行撤销操作。" };
    }
    const logId = args && (args.log_id || args.logId) ? Number(args.log_id || args.logId) || args.log_id : null;
    const result = await herbAdminService.undoChange(context.user, logId);
    return { text: result.ok ? "[已撤销] " + result.message : "[撤销失败] " + result.message };
  }
};

// =============================================
// 注册表
// =============================================
const adminAgentTools = [findHerbTool, webLookupHerbTool, proposeHerbChangeTool, proposeHerbMediaTool, queryStatsTool, undoLastHerbChangeTool];

function getAdminTool(name) {
  return adminAgentTools.find((t) => t.name === name) || null;
}

function getAdminToolDescriptions() {
  return adminAgentTools.map((t) => "- " + t.name + ": " + t.description + "（参数：" + JSON.stringify(t.parameters) + "）").join("\n");
}

module.exports = { adminAgentTools, getAdminTool, getAdminToolDescriptions };