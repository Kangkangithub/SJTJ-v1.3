/**
 * Agent 工具集（Tool Calling）
 *
 * @description 把神农AI 的多个 AI 能力封装为 Agent 可调用的「工具」，
 *   供 agentService 的 ReAct 循环调度。每个工具有 name/description/run 三要素。
 *
 * 工具返回约定：
 *   - 可返回纯字符串（供 LLM 阅读的 Observation）
 *   - 也可返回对象 { text, herbs?, formulas?, media? }，
 *     text 给 LLM，结构化字段给前端渲染（参考药材 / 方剂 / 多媒体）。
 */

const hybridSearchService = require("./hybridSearchService");
const ragServiceV2 = require("./ragServiceV2");
const herbVisionService = require("./herbVisionService");
const path = require("path");
const fs = require("fs");

const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY || "";
const DEEPSEEK_API_URL = "https://api.deepseek.com/v1/chat/completions";
const DEEPSEEK_MODEL = process.env.DEEPSEEK_MODEL || "deepseek-chat";

// 多媒体目录
const HERB_IMAGE_DIR = path.join(__dirname, "../../uploads/herbs");
const HERB_VIDEO_DIR = path.join(__dirname, "../../uploads/videos");
const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".gif"];
const VIDEO_EXTENSIONS = [".mp4", ".webm", ".mov"];

// =============================================
// 加载配伍规则（十八反十九畏）
// =============================================
const rulesPath = path.join(__dirname, "../../data/compatibility_rules.json");
let compatRules = [];
let compatAliases = {};
try {
  const data = JSON.parse(fs.readFileSync(rulesPath, "utf-8"));
  compatRules = data.rules || [];
  compatAliases = data.aliases || {};
} catch (e) {
  console.warn("[AgentTools] 配伍规则加载失败:", e.message);
}

// 解析别名（可能是字符串/数组）
function splitAliases(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map(String);
  return String(value).split(/[,，、\s]+/).filter(Boolean);
}

// 调用 DeepSeek（非流式，用于工具内的知识增强）
async function callDeepSeek(messages, temperature = 0.3, maxTokens = 800) {
  if (!DEEPSEEK_API_KEY || DEEPSEEK_API_KEY === "YOUR_DEEPSEEK_API_KEY_HERE") return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const res = await fetch(DEEPSEEK_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + DEEPSEEK_API_KEY
      },
      body: JSON.stringify({ model: DEEPSEEK_MODEL, messages, temperature, max_tokens: maxTokens, stream: false }),
      signal: controller.signal
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.choices?.[0]?.message?.content || null;
  } catch (e) {
    console.warn("[AgentTools] DeepSeek 调用失败:", e.message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// =============================================
// 工具1：search_herbs —— 三路混合检索
// =============================================
const searchHerbsTool = {
  name: "search_herbs",
  description: "检索与问题相关的药材，使用三路混合检索（BM25全文 + 向量语义 + 知识图谱）+ RRF 融合 + Cross-Encoder 精排，并做 1-2 跳图遍历返回性味归经/功效/方剂/配伍等完整图谱上下文，返回排序后的药材名列表与图谱证据。可传 focus 把结果限定到某一味药材（识图后必须传）",
  parameters: { question: "检索问题或关键词，如“补气药材有哪些”", focus: "可选：限定到某一味具体药材（如识图结果“人参”），只把这味药材作为参考药材" },
  async run(args) {
    const q = args.question || args.q || "";
    const focus = String(args.focus || args.herb || "").trim();
    if (!q) return { text: "缺少检索问题", herbs: [] };
    // 1) 三路混合检索拿药材名
    const hybrid = await hybridSearchService.hybridSearch(q, []);
    const rankedNames = hybrid.ranked.slice(0, 10).map(r => r.name);
    if (rankedNames.length === 0) return { text: "未检索到相关药材", herbs: [] };

    // 2) 按名取图谱详情
    const herbs = await ragServiceV2.searchNeo4jByNames(rankedNames);
    // 3) 1-2 跳图遍历：性味/归经/功效/方剂/配伍冲突
    let enriched = await ragServiceV2.enrichWithGraphTraversal({ herbs, formulas: [] });
    // 识图场景：把结果限定到识别出的那一味药材，避免把相似药材全部当成参考药材
    if (focus) {
      let focusedHerbs = enriched.herbs.filter(h => h.name === focus);
      if (!focusedHerbs.length) {
        focusedHerbs = await ragServiceV2.searchNeo4jByNames([focus]);
      }
      if (!focusedHerbs.length) {
        return { text: "知识图谱未收录药材「" + focus + "」，无法给出该药材的详细信息。", herbs: [], formulas: [], media: [] };
      }
      enriched = await ragServiceV2.enrichWithGraphTraversal({ herbs: focusedHerbs, formulas: [] });
    }
    // 4) 构建结构化图谱上下文
    const contextText = ragServiceV2.buildContextText(enriched);

    const mediaHints = enriched.herbs.map(h => {
      const name = h.name;
      const hasVideo = VIDEO_EXTENSIONS.some(ext => fs.existsSync(path.join(HERB_VIDEO_DIR, name + ext)));
      const hasImage = IMAGE_EXTENSIONS.some(ext => fs.existsSync(path.join(HERB_IMAGE_DIR, name + ext)));
      return { name, hasVideo, hasImage };
    }).filter(x => x.hasVideo || x.hasImage);
    const mediaNote = mediaHints.length
      ? "\n\n媒体可用性（来自媒体库）：" + mediaHints.map(m => m.name + "（" + [m.hasVideo ? "视频" : "", m.hasImage ? "图片" : ""].filter(Boolean).join("/") + "）").join("、")
      : "";

    const mentionedNames = rankedNames.filter(name => q.includes(name));
    const mediaTarget = focus
      ? focus
      : (mentionedNames.length === 1
        ? mentionedNames[0]
        : (mentionedNames.length === 0 && rankedNames.length === 1 ? rankedNames[0] : null));
    const media = [];
    if (mediaTarget) {
      const imageExt = IMAGE_EXTENSIONS.find(ext => fs.existsSync(path.join(HERB_IMAGE_DIR, mediaTarget + ext)));
      if (imageExt) media.push({ type: "image", url: "/uploads/herbs/" + mediaTarget + imageExt, name: mediaTarget });
      const videoExt = VIDEO_EXTENSIONS.find(ext => fs.existsSync(path.join(HERB_VIDEO_DIR, mediaTarget + ext)));
      if (videoExt) media.push({ type: "video", url: "/uploads/videos/" + mediaTarget + videoExt, name: mediaTarget });
    }
    const mediaText = media.length
      ? "\n\n媒体库已附带该药材的 " + media.map(m => m.type === "video" ? "视频" : "图片").join("、") + "，前端会自动展示。"
      : "";

    const text = (focus ? "已定位药材「" + focus + "」。" : "") + "三路混合检索命中 " + enriched.herbs.length + " 味药材、" + enriched.formulas.length + " 首方剂，图谱上下文如下：\n" + contextText + mediaNote + mediaText;
    return {
      text,
      herbs: enriched.herbs.map(h => h.name),
      formulas: enriched.formulas.map(f => f.name),
      media
    };
  }
};

// =============================================
// 工具2：search_formulas —— 方剂检索（Neo4j 图检索）
// =============================================
const searchFormulasTool = {
  name: "search_formulas",
  description: "检索与问题相关的方剂（如四君子汤、补中益气汤），返回方剂名称与功效/组成描述",
  parameters: { question: "检索问题或方剂关键词，如“补气方剂有哪些”或“四君子汤”" },
  async run(args) {
    const q = args.question || args.q || "";
    if (!q) return { text: "缺少检索问题", formulas: [] };
    const formulas = await ragServiceV2.searchFormulas(q, []);
    if (!formulas || formulas.length === 0) return { text: "未检索到相关方剂", formulas: [] };
    const names = formulas.map(f => f.name);
    const desc = formulas
      .map(f => f.name + (f.description ? "（" + f.description.slice(0, 60) + "）" : ""))
      .join("；");
    return { text: "检索到方剂：" + desc, formulas: names };
  }
};

// =============================================
// 工具3：enrich_herb —— LLM 知识增强
// =============================================
const enrichHerbTool = {
  name: "enrich_herb",
  description: "对某一味具体药材做 LLM 知识增强，补充主治、用法用量、注意事项、现代药理、临床应用等深度知识",
  parameters: { herb: "单一药材名，如“人参”" },
  async run(args) {
    const name = String(args.herb || args.name || "").trim();
    if (!name) return { text: "缺少药材名", herbs: [] };
    if (!DEEPSEEK_API_KEY || DEEPSEEK_API_KEY === "YOUR_DEEPSEEK_API_KEY_HERE") {
      return { text: "知识增强服务未配置（缺少模型 Key）", herbs: [name] };
    }
    const prompt = "你是资深中医药专家。请为药材【" + name + "】撰写详细信息，" +
      "以严格 JSON 格式直接返回（不要任何解释、不要 Markdown）：" +
      '{"indications":"主治病症（50-150字）","usage_dosage":"用法用量（20-80字）",' +
      '"caution":"使用注意与禁忌（20-80字）","pharmacology":"现代药理研究摘要（50-150字）",' +
      '"clinical_application":"临床应用要点（30-100字）"}';
    const content = await callDeepSeek([
      { role: "system", content: "你是中医药专家。只返回 JSON，不要任何解释或 Markdown。" },
      { role: "user", content: prompt }
    ]);
    if (!content) return { text: "药材【" + name + "】知识增强失败", herbs: [name] };

    let parsed = null;
    try {
      const m = content.match(/\{[\s\S]*\}/);
      if (m) parsed = JSON.parse(m[0]);
    } catch (e) {
      parsed = null;
    }

    const text = parsed
      ? [
          "主治：" + (parsed.indications || ""),
          "用法用量：" + (parsed.usage_dosage || ""),
          "注意事项：" + (parsed.caution || ""),
          "现代药理：" + (parsed.pharmacology || ""),
          "临床应用：" + (parsed.clinical_application || "")
        ].join("；")
      : content;

    return { text: "药材【" + name + "】知识增强：" + text, herbs: [name] };
  }
};

// =============================================
// 工具4：herb_media —— 单一药材多媒体（图片/视频）
// =============================================
const herbMediaTool = {
  name: "herb_media",
  description: "当用户询问某一味具体药材的信息、介绍、功效详情、图片、视频、长相或外观时使用，返回该药材的图片和视频链接。询问单味药材信息时应与 search_herbs 配合调用（search_herbs 取知识，herb_media 取媒体）。若用户询问“数据库里有哪些视频/图片”这类清单问题，请改用 list_herb_media；宽泛推荐问题不要调用",
  parameters: { herb: "单一药材名，如“人参”" },
  async run(args) {
    const name = String(args.herb || args.name || "").trim();
    if (!name) return { text: "缺少药材名", media: [] };

    const media = [];
    for (const ext of IMAGE_EXTENSIONS) {
      if (fs.existsSync(path.join(HERB_IMAGE_DIR, name + ext))) {
        media.push({ type: "image", url: "/uploads/herbs/" + name + ext, name });
        break;
      }
    }
    for (const ext of VIDEO_EXTENSIONS) {
      if (fs.existsSync(path.join(HERB_VIDEO_DIR, name + ext))) {
        media.push({ type: "video", url: "/uploads/videos/" + name + ext, name });
        break;
      }
    }

    if (media.length === 0) return { text: "药材【" + name + "】暂无图片或视频", media: [] };
    const imgCount = media.filter(m => m.type === "image").length;
    const vidCount = media.filter(m => m.type === "video").length;
    return {
      text: "药材【" + name + "】找到 " + imgCount + " 张图片、 " + vidCount + " 个视频",
      media
    };
  }
};

// =============================================
// 工具4.1：list_herb_media —— 媒体清单（全部视频/图片）
// =============================================
const listHerbMediaTool = {
  name: "list_herb_media",
  description: "当用户询问数据库里有哪些药材视频、哪些药材有图片、有哪些媒体可以看等清单类问题时使用，扫描媒体库并返回可用的视频/图片列表",
  parameters: { type: "media 类型：video | image | all，默认 video", limit: "最多返回条数，默认 20" },
  async run(args) {
    const type = String(args.type || args.media_type || "video").toLowerCase();
    const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 50);
    const wantVideo = type !== "image";
    const wantImage = type !== "video";
    const items = [];

    const collect = (dir, extensions, mediaType, urlPrefix) => {
      if (!fs.existsSync(dir)) return;
      for (const file of fs.readdirSync(dir)) {
        const ext = path.extname(file).toLowerCase();
        if (!extensions.includes(ext)) continue;
        const name = path.basename(file, ext);
        const full = path.join(dir, file);
        let size = 0;
        try { size = fs.statSync(full).size; } catch (e) { size = 0; }
        items.push({ type: mediaType, name, filename: file, url: urlPrefix + encodeURIComponent(file), size });
      }
    };

    if (wantVideo) collect(HERB_VIDEO_DIR, VIDEO_EXTENSIONS, "video", "/uploads/videos/");
    if (wantImage) collect(HERB_IMAGE_DIR, IMAGE_EXTENSIONS, "image", "/uploads/herbs/");

    items.sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name, "zh") : (a.type === "video" ? -1 : 1));
    if (items.length === 0) {
      return { text: "媒体库中暂无可用的" + (wantVideo ? "药材视频" : "药材图片"), media: [] };
    }

    const shown = items.slice(0, limit);
    const lines = shown.map((m, i) => {
      const sizeText = m.size > 0 ? "，" + (m.size / 1024 / 1024).toFixed(1) + "MB" : "";
      return (i + 1) + ". " + m.name + "（" + (m.type === "video" ? "视频" : "图片") + sizeText + "）";
    });
    const tail = items.length > shown.length ? "\n（共 " + items.length + " 条，仅展示前 " + shown.length + " 条）" : "";
    return {
      text: "媒体库中可用的药材媒体共 " + items.length + " 条：\n" + lines.join("\n") + tail,
      media: shown
    };
  }
};

// =============================================
// 工具5：check_compatibility —— 配伍冲突检测
// =============================================
const checkCompatibilityTool = {
  name: "check_compatibility",
  description: "检测多味药材之间是否存在配伍禁忌（十八反、十九畏），返回冲突列表",
  parameters: { herbs: "药材名数组，如 [人参, 藜芦]" },
  async run(args) {
    let herbs = args.herbs;
    if (typeof herbs === "string") herbs = herbs.split(/[,，、\s]+/).filter(Boolean);
    if (!Array.isArray(herbs) || herbs.length < 2) return "请提供至少 2 味药材";

    const conflicts = [];
    for (let i = 0; i < herbs.length; i++) {
      for (let j = i + 1; j < herbs.length; j++) {
        const a = String(herbs[i]).trim();
        const b = String(herbs[j]).trim();
        for (const rule of compatRules) {
          const aAliases = [rule.herb_a, ...splitAliases(compatAliases[rule.herb_a])];
          const bAliases = [rule.herb_b, ...splitAliases(compatAliases[rule.herb_b])];
          const aMatchA = aAliases.includes(a);
          const bMatchB = bAliases.includes(b);
          const aMatchB = bAliases.includes(a);
          const bMatchA = aAliases.includes(b);
          if ((aMatchA && bMatchB) || (aMatchB && bMatchA)) {
            conflicts.push({
              herb_a: a, herb_b: b,
              relation: rule.relation || "",
              category: rule.category || "",
              source: rule.source || ""
            });
            break;
          }
        }
      }
    }
    if (conflicts.length === 0) return "未发现配伍冲突";
    return "发现配伍冲突：" + conflicts.map(c =>
      c.herb_a + " 与 " + c.herb_b + " " + c.relation + "（" + c.category + (c.source ? "，" + c.source : "") + "）"
    ).join("；");
  }
};

// =============================================
// 工具7：recognize_herb_image —— 多图药材识别（qwen3.5）
// 只负责识图，返回每张图的药材名 + 置信度；匹配知识图谱仍交给 search_herbs
// =============================================
const recognizeHerbImageTool = {
  name: "recognize_herb_image",
  description: "当用户上传了图片并询问图片里的药材是什么、识别这张图、看看这是什么药材时使用。一次识别当前请求的全部上传图片（按上传顺序编号），返回每张图的药材名和置信度；识别结果必须再调用 search_herbs 去知识图谱匹配。只有本次请求确实有上传图片时才调用。",
  parameters: { hint: "可选：用户问题或补充说明，帮助识别" },
  async run(args, context) {
    if (context && context.recognitionText) {
      return { text: context.recognitionText, recognized: context.recognitionResult || [] };
    }
    const attachments = context && Array.isArray(context.attachments) ? context.attachments : [];
    if (!attachments.length) {
      return { text: "当前请求没有上传图片，无法识图。" };
    }

    const results = await Promise.all(attachments.map(async (att, index) => {
      const number = index + 1;
      try {
        const recognition = await herbVisionService.recognizeHerbBuffer(att.buffer, att.mime);
        if (!recognition) {
          return { index: number, herbName: "", confidence: 0, error: "识图服务未配置" };
        }
        return {
          index: number,
          herbName: String(recognition.herbName || "").trim(),
          confidence: Number(recognition.confidence || 0) || 0,
          error: null
        };
      } catch (e) {
        return {
          index: number,
          herbName: "",
          confidence: 0,
          error: e && e.message ? e.message : "识别失败"
        };
      }
    }));

    const lines = results.map(function(r) {
      return r.herbName
        ? "第" + r.index + "张：" + r.herbName + "（置信度 " + r.confidence.toFixed(2) + "）"
        : "第" + r.index + "张：未能识别（" + (r.error || "图片不够清晰") + "）";
    });
    const validCount = results.filter(function(r) { return r.herbName; }).length;
    let text = "图片识别结果（共 " + attachments.length + " 张，按上传顺序）：\n" + lines.join("\n");
    if (validCount > 0) {
      text += "\n请对识别出的每个不同药材分别调用 search_herbs 检索知识图谱，再按图片顺序整合回答；同一药材不要重复检索。";
    } else {
      text += "\n没有识别出明确药材，请提示用户换一张清晰图片后重试，不要编造药材。";
    }
    if (context) {
      context.recognitionText = text;
      context.recognitionResult = results;
    }
    return { text: text, recognized: results };
  }
};

// =============================================
// 工具注册表
// =============================================
const agentTools = [searchHerbsTool, searchFormulasTool, enrichHerbTool, herbMediaTool, listHerbMediaTool, checkCompatibilityTool, recognizeHerbImageTool];

function getTool(name) {
  return agentTools.find(t => t.name === name);
}

function getToolDescriptions() {
  return agentTools.map(t =>
    "- " + t.name + ": " + t.description + "（参数：" + JSON.stringify(t.parameters) + "）"
  ).join("\n");
}

module.exports = { agentTools, getTool, getToolDescriptions };
