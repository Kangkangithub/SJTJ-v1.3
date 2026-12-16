/**
 * 药材联网检索服务（DeepSeek Search API + Fetch API）
 *
 * - 搜索：POST https://api.deepseek.com/v1/tools/search
 * - 抓取网页正文：POST https://api.deepseek.com/v1/tools/fetch
 * - 整理：调用 DeepSeek Chat 将检索资料抽取为结构化药材草稿（不写库）
 */

const SEARCH_URL = "https://api.deepseek.com/v1/tools/search";
const FETCH_URL = "https://api.deepseek.com/v1/tools/fetch";
const CHAT_URL = "https://api.deepseek.com/v1/chat/completions";

function getApiKey() {
  const key = process.env.DEEPSEEK_API_KEY || "";
  if (!key || key.startsWith("YOUR_")) return "";
  return key;
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function describeError(status, data) {
  const msg = (data && data.error && data.error.message) || (data && data.message) || "";
  if (status === 401) return "DeepSeek API Key 无效或缺失";
  if (status === 402) return "DeepSeek 账户余额不足，无法使用联网搜索";
  if (status === 429) return "搜索请求过于频繁，请稍后重试";
  if (status >= 500) return "DeepSeek 搜索服务暂时不可用";
  return msg || ("请求失败（HTTP " + status + "）");
}

async function postJson(url, body, timeoutMs = 25000) {
  const apiKey = getApiKey();
  if (!apiKey) return { ok: false, message: "DEEPSEEK_API_KEY 未配置，无法联网搜索" };
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + apiKey },
        body: JSON.stringify(body),
        signal: controller.signal
      });
      clearTimeout(timer);
      const data = await res.json().catch(() => ({}));
      if (res.ok) return { ok: true, data };
      const retryable = res.status === 408 || res.status === 429 || res.status >= 500;
      lastError = describeError(res.status, data);
      if (retryable && attempt === 0) { await sleep(700); continue; }
      return { ok: false, status: res.status, message: lastError };
    } catch (e) {
      clearTimeout(timer);
      lastError = e && e.name === "AbortError" ? "请求超时" : ("网络错误：" + (e && e.message || e));
      if (attempt === 0) { await sleep(500); continue; }
    }
  }
  return { ok: false, message: lastError || "请求失败" };
}

async function searchWeb(query, options = {}) {
  const q = String(query || "").trim().slice(0, 128);
  if (!q) return { ok: false, message: "搜索关键词为空" };
  const body = {
    query: q,
    count: Math.min(Math.max(Number(options.count) || 6, 1), 20),
    need_content: Boolean(options.needContent)
  };
  if (options.oriQuestion) body.ori_question = String(options.oriQuestion).trim().slice(0, 128);
  const res = await postJson(SEARCH_URL, body, 25000);
  if (!res.ok) return res;
  const results = res.data && Array.isArray(res.data.results) ? res.data.results : [];
  return { ok: true, results };
}

async function fetchPage(url) {
  const target = String(url || "").trim();
  if (!/^https?:\/\//i.test(target)) return { ok: false, message: "只支持 HTTP/HTTPS 链接" };
  const res = await postJson(FETCH_URL, { url: target }, 25000);
  if (!res.ok) return res;
  const data = res.data || {};
  return { ok: true, title: data.title || "", content: data.content || "" };
}

function buildQueries(name) {
  const n = String(name || "").trim();
  return [
    n + " 中药材 性味 归经 功效 用法用量",
    n + " 药材 产地 来源 注意事项 现代研究"
  ].map((q) => q.slice(0, 128));
}

function clipText(text, max) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max) + "…" : s;
}

function parseJsonLoose(text) {
  if (!text) return null;
  let cleaned = String(text).trim().replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
  try { return JSON.parse(cleaned); } catch (e) { /* continue */ }
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try { return JSON.parse(cleaned.slice(start, end + 1)); } catch (e) { /* fallthrough */ }
  }
  return null;
}

function normalizeDraft(name, raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const toArr = (v) => {
    if (Array.isArray(v)) return v.map((x) => String(x == null ? "" : x).trim()).filter(Boolean);
    if (v == null || v === "") return [];
    return String(v).split(/[,，、;；]+/).map((s) => s.trim()).filter(Boolean);
  };
  const uniq = (arr) => Array.from(new Set(arr));
  const str = (v) => (v == null ? "" : String(v).trim());
  const firstToken = (v) => str(v).split(/[,，、;；\/]/)[0].trim();
  const isCommon = (v) => (v === true || v === 1 || v === "1" || v === "true" || v === "是") ? 1 : 0;
  return {
    name: str(r.name) || name,
    pinyin: str(r.pinyin),
    latin_name: str(r.latin_name || r.latinName),
    alias: str(r.alias),
    category: firstToken(r.category),
    region: firstToken(r.region),
    properties_qi: uniq(toArr(r.properties_qi || r.qi)).slice(0, 8),
    properties_flavor: uniq(toArr(r.properties_flavor || r.flavor || r.flavors)).slice(0, 8),
    meridians: uniq(toArr(r.meridians)).slice(0, 16),
    efficacies: uniq(toArr(r.efficacies)).slice(0, 30),
    description: str(r.description),
    efficacy: str(r.efficacy),
    usage_dosage: str(r.usage_dosage || r.usage || r.dosage),
    caution: str(r.caution),
    is_common: isCommon(r.is_common),
    confidence: typeof r.confidence === "number" ? r.confidence : null,
    missing_fields: toArr(r.missing_fields)
  };
}
/**
 * 联网检索并整理药材草稿（不写数据库）
 */
async function lookupHerb(name, options = {}) {
  const herbName = String(name || "").trim().slice(0, 50);
  if (!herbName) return { ok: false, message: "缺少药材名" };

  const queries = buildQueries(herbName);
  const searchResponses = await Promise.all(
    queries.map((q) => searchWeb(q, { count: 6, needContent: true, oriQuestion: herbName + " 药材信息" }))
  );

  const allResults = [];
  const failures = [];
  searchResponses.forEach((res) => {
    if (!res.ok) { failures.push(res.message); return; }
    (res.results || []).forEach((r) => { if (r && r.url) allResults.push(r); });
  });

  if (!allResults.length) {
    const msg = failures.length ? failures[0] : ("未检索到与「" + herbName + "」相关的资料");
    return { ok: false, message: msg };
  }

  // URL 去重
  const byUrl = new Map();
  for (const r of allResults) {
    if (!byUrl.has(r.url)) byUrl.set(r.url, r);
    else {
      const prev = byUrl.get(r.url);
      if ((r.content || "").length > (prev.content || "").length) byUrl.set(r.url, r);
    }
  }

  let candidates = Array.from(byUrl.values());
  candidates.forEach((r) => {
    const authority = Number(r.authority) || 0;
    const rerank = Number(r.rerank_score) || 0;
    r._score = Math.max(authority, 0) * 1.2 + rerank + (r.content ? 0.3 : 0);
  });
  candidates.sort((a, b) => b._score - a._score);
  candidates = candidates.slice(0, 6);

  // 对缺少正文的前 2 条尝试 Fetch API 补正文
  const needFetch = candidates.filter((r) => !r.content).slice(0, 2);
  for (const item of needFetch) {
    try {
      const page = await fetchPage(item.url);
      if (page.ok && page.content) {
        item.content = page.content;
        if (!item.title && page.title) item.title = page.title;
      }
    } catch (e) { /* 单条抓取失败不影响整体 */ }
  }

  const evidenceLines = candidates.map((r, idx) => {
    const meta = [
      "标题：" + clipText(r.title || "(无标题)", 90),
      "来源：" + clipText(r.site_name || "", 40) + "｜权威度：" + (Number(r.authority) || 0) + "｜相关度：" + (Number(r.rerank_score) || 0),
      "URL：" + r.url
    ].join(" | ");
    const summary = clipText(r.summary || r.snippet || "", 500);
    const content = clipText(r.content || "", 1100);
    return [
      "[资料 " + (idx + 1) + "] " + meta,
      summary ? ("摘要：" + summary) : "",
      content ? ("正文节选：" + content) : ""
    ].filter(Boolean).join("\n");
  }).join("\n\n");

  const prompt = [
    "请根据以下检索资料，整理中药材「" + herbName + "」的信息。只依据资料内容，不要编造；资料中没有的字段留空字符串或空数组，并把字段名写入 missing_fields。",
    "",
    "输出严格的 JSON（不要 Markdown、不要解释），字段如下：",
    "{",
    '  "name": "' + herbName + '",',
    '  "pinyin": "拼音（小写，不带声调）",',
    '  "latin_name": "拉丁名/学名（没有则留空）",',
    '  "alias": "别名，多个用中文顿号分隔（没有则留空）",',
    '  "category": "分类，选一个最贴切的（如 解表药、清热药、补虚药、止血药、活血化瘀药、化痰止咳平喘药、安神药、收涩药、利水渗湿药、温里药、理气药、消食药、祛风湿药、平肝息风药、开窍药、泻下药、化湿药）",',
    '  "region": "主产地，只填最主要的一个地名（如 吉林、四川；不要用顿号连接多个）",',
    '  "properties_qi": ["寒/热/温/凉/平，可多个"],',
    '  "properties_flavor": ["酸/苦/甘/辛/咸/淡/涩，可多个"],',
    '  "meridians": ["归经，如 肝经、脾经、肺经"],',
    '  "efficacies": ["功效，简短词组，如 补气、健脾、安神"],',
    '  "description": "药材简介（80-200字）",',
    '  "efficacy": "功效概述（20-80字）",',
    '  "usage_dosage": "用法用量（20-80字）",',
    '  "caution": "使用注意与禁忌（20-80字）",',
    '  "is_common": 1 或 0,',
    '  "confidence": 0 到 1 的小数（整体可信度）,',
    '  "missing_fields": ["资料中没有把握的字段名"]',
    "}",
    "",
    "检索资料：",
    evidenceLines
  ].join("\n");

  const chatRes = await postJson(CHAT_URL, {
    model: process.env.DEEPSEEK_MODEL || "deepseek-chat",
    messages: [
      { role: "system", content: "你是严谨的中医药资料整理助手。只依据用户提供的检索资料抽取信息，只输出严格 JSON，不要任何解释或 Markdown。" },
      { role: "user", content: prompt }
    ],
    temperature: 0.1,
    max_tokens: 1800,
    stream: false
  }, 60000);

  if (!chatRes.ok) {
    return { ok: false, message: "检索成功但整理失败：" + chatRes.message };
  }
  const content = chatRes.data && chatRes.data.choices && chatRes.data.choices[0] && chatRes.data.choices[0].message
    ? chatRes.data.choices[0].message.content : "";
  const parsed = parseJsonLoose(content);
  if (!parsed) {
    return { ok: false, message: "检索成功但模型返回格式无法解析，请重试" };
  }

  const draft = normalizeDraft(herbName, parsed);
  if (!draft.name) draft.name = herbName;

  const sources = candidates.slice(0, 5).map((r) => ({
    title: r.title || "",
    url: r.url,
    siteName: r.site_name || "",
    authority: Number(r.authority) || 0,
    date: r.date || null,
    snippet: clipText(r.snippet || "", 120)
  }));

  const warnings = [];
  if (!draft.properties_qi.length && !draft.properties_flavor.length) warnings.push("未检索到明确的性味信息");
  if (!draft.meridians.length) warnings.push("未检索到归经信息");
  if (!draft.efficacies.length && !draft.efficacy) warnings.push("未检索到功效信息");
  if (!draft.usage_dosage) warnings.push("未检索到用法用量");
  if (!draft.caution) warnings.push("未检索到注意事项");
  if (draft.confidence !== null && draft.confidence < 0.5) warnings.push("资料整体可信度较低，请重点核对");

  return { ok: true, draft, sources, queries, warnings, rawCount: allResults.length };
}

module.exports = {
  searchWeb,
  fetchPage,
  lookupHerb
};