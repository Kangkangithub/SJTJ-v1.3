/**
 * Cross-Encoder 云端精排服务（DashScope text-rerank）
 *
 * 默认使用百炼 gte-rerank-v2，对 RRF 融合后的候选药材做 query-document 相关性打分。
 * 失败/超时/未配置时返回 fallback，由调用方继续使用 RRF 顺序。
 */

const crypto = require("crypto");
const axios = require("axios");

const DEFAULT_BASE_URL = (process.env.DASHSCOPE_BASE_URL || "https://dashscope.aliyuncs.com").replace(/\/+$/, "");
const RERANK_PATH = "/api/v1/services/rerank/text-rerank/text-rerank";
const DEFAULT_MODEL = process.env.RERANK_MODEL || "gte-rerank-v2";
const DEFAULT_TIMEOUT_MS = Number(process.env.RERANK_TIMEOUT_MS || 3000);
const DEFAULT_MAX_DOC_CHARS = Number(process.env.RERANK_MAX_DOC_CHARS || 500);
const CACHE_TTL_MS = Number(process.env.RERANK_CACHE_TTL_MS || 5 * 60 * 1000);
const MAX_CACHE_SIZE = 200;

const cache = new Map();
const pending = new Map();

function isEnabled() {
  const flag = String(process.env.RERANK_ENABLED || "1").trim().toLowerCase();
  const apiKey = String(process.env.DASHSCOPE_API_KEY || "").trim();
  return flag !== "0" && flag !== "false" && Boolean(apiKey);
}

function truncate(text, maxLength) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (!maxLength || value.length <= maxLength) return value;
  return value.slice(0, maxLength) + "…";
}

function buildDocumentText(herb = {}) {
  const parts = [];
  if (herb.name) parts.push("药材名：" + herb.name);
  if (herb.pinyin) parts.push("拼音：" + herb.pinyin);
  if (herb.category) parts.push("分类：" + herb.category);
  if (herb.region) parts.push("产地：" + herb.region);
  if (herb.efficacy) parts.push("功效：" + herb.efficacy);
  if (herb.description) parts.push("描述：" + herb.description);
  if (herb.usage_dosage) parts.push("用法用量：" + herb.usage_dosage);
  return truncate(parts.join("；"), DEFAULT_MAX_DOC_CHARS);
}

function normalizeQuery(query) {
  return String(query || "").replace(/\s+/g, " ").trim();
}

function makeCacheKey(query, pool, model) {
  const names = pool.map((item) => item.name).join("|");
  return crypto.createHash("sha1").update(model + "\n" + query + "\n" + names).digest("hex");
}

function getCache(key) {
  const item = cache.get(key);
  if (!item) return null;
  if (Date.now() > item.expires) {
    cache.delete(key);
    return null;
  }
  return item;
}

function setCache(key, results, model) {
  if (cache.size >= MAX_CACHE_SIZE) {
    const firstKey = cache.keys().next().value;
    if (firstKey) cache.delete(firstKey);
  }
  cache.set(key, { results, model, expires: Date.now() + CACHE_TTL_MS });
}

async function requestRerank(query, pool, options = {}) {
  const apiKey = String(process.env.DASHSCOPE_API_KEY || "").trim();
  const model = options.model || DEFAULT_MODEL;
  const timeout = Number(options.timeout || DEFAULT_TIMEOUT_MS);
  const res = await axios.post(
    DEFAULT_BASE_URL + RERANK_PATH,
    {
      model,
      input: {
        query,
        documents: pool.map(buildDocumentText)
      },
      parameters: {
        return_documents: false,
        top_n: pool.length
      }
    },
    {
      headers: {
        Authorization: "Bearer " + apiKey,
        "Content-Type": "application/json"
      },
      timeout
    }
  );
  const results = res && res.data && res.data.output && res.data.output.results;
  if (!Array.isArray(results)) {
    throw new Error("DashScope rerank 返回缺少 output.results");
  }
  return results;
}

function isExactNameMatch(query, name) {
  return Boolean(name && name.length >= 2 && query.includes(name));
}

/**
 * 对候选药材执行 Cross-Encoder 精排。
 * @param {string} query 用户问题
 * @param {Array<object>} candidates 候选药材对象，至少包含 name
 * @param {object} options 可覆盖 model / timeout / maxCandidates
 * @returns {Promise<{items:Array<object>, applied:boolean, fallback:boolean, reason?:string, model?:string, latencyMs?:number, error?:string}>}
 */
async function rerank(query, candidates, options = {}) {
  const list = Array.isArray(candidates) ? candidates.filter((item) => item && item.name) : [];
  if (!list.length) return { items: [], applied: false, fallback: false, reason: "empty" };
  if (list.length === 1) return { items: list, applied: false, fallback: false, reason: "single-candidate" };
  if (!isEnabled()) return { items: list, applied: false, fallback: false, reason: "disabled" };

  const normalizedQuery = normalizeQuery(query);
  if (!normalizedQuery) return { items: list, applied: false, fallback: false, reason: "empty-query" };

  const maxCandidates = Math.max(2, Number(options.maxCandidates || process.env.RERANK_CANDIDATES || 30));
  const pool = list.slice(0, maxCandidates);
  const rest = list.slice(maxCandidates);
  const model = options.model || DEFAULT_MODEL;
  const key = makeCacheKey(normalizedQuery, pool, model);

  let results;
  let latencyMs = 0;
  const startedAt = Date.now();
  try {
    const cached = getCache(key);
    if (cached) {
      results = cached.results;
    } else if (pending.has(key)) {
      results = await pending.get(key);
    } else {
      const request = requestRerank(normalizedQuery, pool, options)
        .then((value) => {
          setCache(key, value, model);
          return value;
        })
        .finally(() => pending.delete(key));
      pending.set(key, request);
      results = await request;
    }
    latencyMs = Date.now() - startedAt;
  } catch (error) {
    return {
      items: list,
      applied: false,
      fallback: true,
      reason: "error",
      model,
      latencyMs: Date.now() - startedAt,
      error: error && error.message ? error.message : String(error)
    };
  }

  const scoreByIndex = new Map();
  for (const item of results || []) {
    const index = Number(item && item.index);
    const score = Number(item && item.relevance_score);
    if (Number.isInteger(index) && Number.isFinite(score)) scoreByIndex.set(index, score);
  }
  if (!scoreByIndex.size) {
    return { items: list, applied: false, fallback: true, reason: "empty-results", model, latencyMs };
  }

  const exactGuard = String(process.env.RERANK_EXACT_NAME_GUARD || "1").trim().toLowerCase() !== "0";
  const scored = pool.map((item, index) => ({
    item,
    originalIndex: index,
    score: scoreByIndex.has(index) ? scoreByIndex.get(index) : -Infinity,
    exact: exactGuard && isExactNameMatch(normalizedQuery, item.name)
  }));
  scored.sort((a, b) => {
    if (a.exact !== b.exact) return a.exact ? -1 : 1;
    if (a.score !== b.score) return b.score - a.score;
    return a.originalIndex - b.originalIndex;
  });

  const reranked = scored.map(({ item, score }) => Object.assign({}, item, {
    rerankScore: Number.isFinite(score) ? score : null
  }));
  return {
    items: reranked.concat(rest),
    applied: true,
    fallback: false,
    model,
    latencyMs,
    candidateCount: pool.length
  };
}

module.exports = {
  isEnabled,
  buildDocumentText,
  rerank
};
