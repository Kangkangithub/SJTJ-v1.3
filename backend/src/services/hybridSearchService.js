/**
 * 三路混合检索服务（BM25 + 向量 + 知识图谱）+ RRF 融合
 *
 * @description 将原「图检索为主 + 向量可选补充」升级为三路并行检索，
 *   并用 RRF（Reciprocal Rank Fusion）统一重排，兼顾字面精确、语义泛化与关系推理。
 * @architecture 复用 neo4j-simple.js 单例连接 + embeddingService 向量检索
 */

const neo4jManager = require("../config/neo4j-simple");
const embeddingService = require("./embeddingService");
const rerankService = require("./rerankService");

const LIMIT = 20;          // 每路检索返回条数
const RRF_K = 60;          // RRF 平滑参数（业界常用 60）

// Lucene 查询特殊字符转义，防止用户输入破坏查询语法
function escapeLucene(str) {
  return String(str || "").replace(/([+\-&|!(){}[\]^"~*?:\\/])/g, "\\$1");
}

// 中文停用词（与 ragServiceV2 一致）：这些词不作为检索关键词
const STOP_WORDS = new Set([
  "什么", "怎么", "如何", "为什么", "哪里", "哪个", "哪些", "可以",
  "能够", "应该", "需要", "是否", "吗", "呢", "吧", "啊", "的", "了",
  "在", "是", "有", "和", "与", "或", "及", "等", "用", "来", "去",
  "功效", "作用", "效果", "用途", "功能", "好处", "调理", "调理方法",
  "补药", "药材", "中药", "中医药", "配方", "方剂", "问题", "方法",
  "请问", "问一下", "想知道", "了解", "介绍", "说明", "讲解"
]);

// 清洗检索词：去掉停用词、包含停用词的 n-gram 噪声片段、过短/过长词
function cleanTerms(terms, limit) {
  const cleaned = [];
  const seen = new Set();
  for (const t of terms || []) {
    if (!t || t.length < 2 || t.length > 10) continue;
    if (seen.has(t)) continue;
    let isStop = false;
    for (const sw of STOP_WORDS) {
      if (t.includes(sw)) { isStop = true; break; }
    }
    if (isStop) continue;
    seen.add(t);
    cleaned.push(t);
    if (cleaned.length >= limit) break;
  }
  return cleaned;
}

class HybridSearchService {
  constructor() {
    this.indexName = "herb_fulltext";
    this.indexReady = false;
  }

  // =============================================
  // 确保全文索引存在（幂等，cjk 分析器处理中文）
  // =============================================
  async ensureFulltextIndex() {
    if (this.indexReady) return true;
    const session = neo4jManager.getSession();
    try {
      const cypher = [
        "CREATE FULLTEXT INDEX herb_fulltext IF NOT EXISTS",
        "FOR (h:Herb) ON EACH [h.name, h.pinyin, h.description, h.efficacy]",
        "OPTIONS { indexConfig: { `fulltext.analyzer`: 'cjk' } }"
      ].join(" ");
      await session.run(cypher);
      this.indexReady = true;
      console.log("[Hybrid] Neo4j 全文索引就绪（cjk analyzer）");
      return true;
    } catch (e) {
      console.warn("[Hybrid] 全文索引初始化失败:", e.message);
      return false;
    } finally {
      if (session) await session.close();
    }
  }

  // =============================================
  // 路1：BM25 全文检索（字段加权：name^3 > pinyin^2 > efficacy/description）
  // =============================================
  async searchBM25(query, keywords = []) {
    const ok = await this.ensureFulltextIndex();
    if (!ok) return [];
    const session = neo4jManager.getSession();
    try {
      const uniqueTerms = cleanTerms([query, ...(keywords || [])], 5);
      if (uniqueTerms.length === 0) return [];

      // Lucene 加权查询：名称命中权重最高，其次是拼音、功效、描述
      const luceneQuery = uniqueTerms.map(t => {
        const q = escapeLucene(t);
        return `name:${q}^3 OR pinyin:${q}^2 OR efficacy:${q} OR description:${q}`;
      }).join(" OR ");

      const cypher = "CALL db.index.fulltext.queryNodes($indexName, $query) " +
        "YIELD node, score RETURN node.name AS name, score LIMIT " + LIMIT;
      const result = await session.run(cypher, { indexName: this.indexName, query: luceneQuery });
      return result.records.map(r => ({
        name: r.get("name"),
        score: r.get("score"),
        source: "bm25"
      }));
    } catch (e) {
      console.warn("[Hybrid] BM25 检索失败:", e.message);
      return [];
    } finally {
      if (session) await session.close();
    }
  }

  // =============================================
  // 路2：向量语义检索（复用 embeddingService，无 key 时返回空）
  // =============================================
  async searchVector(query) {
    if (!embeddingService.isReady()) return [];
    try {
      const hits = await embeddingService.search(query, LIMIT);
      return hits.map(h => ({ name: h.name, score: h.score, source: "vector" }));
    } catch (e) {
      console.warn("[Hybrid] 向量检索失败:", e.message);
      return [];
    }
  }

  // =============================================
  // 路3：知识图谱检索（CONTAINS，按字段优先级给分）
  // =============================================
  async searchGraph(query, keywords = []) {
    const session = neo4jManager.getSession();
    try {
      const uniqueTerms = cleanTerms([query, ...(keywords || [])], 8);
      if (uniqueTerms.length === 0) return [];
      const results = [];
      const seen = new Set();

      // 第1轮：名称精确匹配（图分 3.0）
      const nameCypher = [
        "MATCH (h:Herb)",
        "WHERE h.name IS NOT NULL AND h.name <> ''",
        "  AND any(term IN $terms WHERE h.name CONTAINS term)",
        "RETURN h.name AS name",
        "LIMIT " + LIMIT
      ].join("\n");
      const nameResult = await session.run(nameCypher, { terms: uniqueTerms });
      for (const r of nameResult.records) {
        const name = r.get("name");
        if (!name || seen.has(name)) continue;
        seen.add(name);
        results.push({ name, score: 3.0, source: "graph" });
      }

      // 第2轮：功效/描述/拼音匹配（图分 2.0）
      if (results.length < LIMIT) {
        const fuzzyCypher = [
          "MATCH (h:Herb)",
          "WHERE h.name IS NOT NULL AND h.name <> ''",
          "  AND (any(term IN $terms WHERE h.description CONTAINS term)",
          "    OR any(term IN $terms WHERE h.efficacy CONTAINS term)",
          "    OR any(term IN $terms WHERE h.pinyin CONTAINS term))",
          "RETURN h.name AS name",
          "LIMIT " + LIMIT
        ].join("\n");
        const fuzzyResult = await session.run(fuzzyCypher, { terms: uniqueTerms });
        for (const r of fuzzyResult.records) {
          const name = r.get("name");
          if (!name || seen.has(name)) continue;
          seen.add(name);
          results.push({ name, score: 2.0, source: "graph" });
        }
      }

      return results.slice(0, LIMIT);
    } catch (e) {
      console.warn("[Hybrid] 图检索失败:", e.message);
      return [];
    } finally {
      if (session) await session.close();
    }
  }

  // =============================================
  // RRF 融合：各路结果按排名取倒数求和，总分重排
  // =============================================
  rrfFusion(resultsList, k = RRF_K) {
    const fused = new Map();
    for (const results of resultsList) {
      if (!Array.isArray(results)) continue;
      results.forEach((item, rank) => {
        if (!item || !item.name) return;
        const rrf = 1 / (k + rank + 1);
        if (!fused.has(item.name)) {
          fused.set(item.name, { name: item.name, rrfScore: 0, sources: new Set() });
        }
        const entry = fused.get(item.name);
        entry.rrfScore += rrf;
        entry.sources.add(item.source);
      });
    }
    return Array.from(fused.values())
      .sort((a, b) => b.rrfScore - a.rrfScore)
      .map(e => ({ name: e.name, rrfScore: e.rrfScore, sources: [...e.sources] }));
  }

  // =============================================
  // 精排候选药材的检索文本（轻量查询，供 Cross-Encoder 使用）
  // =============================================
  async loadHerbDocsForRerank(names) {
    if (!names || names.length === 0) return [];
    const session = neo4jManager.getSession();
    try {
      const cypher = [
        "MATCH (h:Herb)",
        "WHERE h.name IN $names",
        "OPTIONAL MATCH (h)-[:BELONGS_TO_CATEGORY]->(c:Category)",
        "OPTIONAL MATCH (h)-[:FROM_REGION]->(r:Region)",
        "RETURN h.name AS name, h.pinyin AS pinyin, h.description AS description,",
        "  h.efficacy AS efficacy, h.usage_dosage AS usage_dosage,",
        "  c.name AS category, r.name AS region"
      ].join("\n");
      const result = await session.run(cypher, { names });
      return result.records.map((record) => ({
        name: record.get("name") || "",
        pinyin: record.get("pinyin") || "",
        description: record.get("description") || "",
        efficacy: record.get("efficacy") || "",
        usage_dosage: record.get("usage_dosage") || "",
        category: record.get("category") || "",
        region: record.get("region") || ""
      })).filter((item) => item.name);
    } catch (e) {
      console.warn("[Hybrid] 精排候选文档加载失败:", e.message);
      return [];
    } finally {
      await session.close();
    }
  }

  // =============================================
  // 三路并行检索 + RRF 融合（对外主入口）
  // =============================================
  async hybridSearch(question, keywords = []) {
    const [bm25Results, vectorResults, graphResults] = await Promise.all([
      this.searchBM25(question, keywords),
      this.searchVector(question),
      this.searchGraph(question, keywords)
    ]);

    let ranked = this.rrfFusion([bm25Results, vectorResults, graphResults]);
    const rerankMeta = { applied: false, fallback: false, reason: "not-run" };

    if (ranked.length > 1 && rerankService.isEnabled()) {
      const candidateLimit = Math.max(2, Number(process.env.RERANK_CANDIDATES || 30));
      const candidateNames = ranked.slice(0, candidateLimit).map((item) => item.name);
      const candidateDocs = await this.loadHerbDocsForRerank(candidateNames);
      if (candidateDocs.length > 1) {
        const result = await rerankService.rerank(question, candidateDocs, { maxCandidates: candidateLimit });
        Object.assign(rerankMeta, {
          applied: result.applied,
          fallback: result.fallback,
          reason: result.reason || "",
          model: result.model || "",
          latencyMs: result.latencyMs || 0,
          candidateCount: candidateDocs.length,
          error: result.error || ""
        });
        if (result.applied) {
          const originalByName = new Map(ranked.map((item) => [item.name, item]));
          const rerankedItems = result.items.map((item) => Object.assign(
            {},
            originalByName.get(item.name) || { name: item.name, rrfScore: 0, sources: [] },
            { rerankScore: item.rerankScore }
          ));
          const seen = new Set(rerankedItems.map((item) => item.name));
          ranked = rerankedItems.concat(ranked.filter((item) => !seen.has(item.name)));
          console.log("[Hybrid] Cross-Encoder 精排完成: candidates=" + candidateDocs.length + ", latency=" + rerankMeta.latencyMs + "ms");
        } else if (result.fallback) {
          console.warn("[Hybrid] Cross-Encoder 精排失败，回退 RRF:", result.error || result.reason || "unknown");
        }
      } else {
        Object.assign(rerankMeta, { fallback: true, reason: "no-candidate-docs" });
      }
    }

    return {
      ranked,
      bm25Results,
      vectorResults,
      graphResults,
      vectorReady: embeddingService.isReady(),
      rerank: rerankMeta
    };
  }
}

module.exports = new HybridSearchService();
