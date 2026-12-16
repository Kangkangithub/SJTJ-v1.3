/**
 * 药材统计分析服务（管理员 AI 助手 + 后台看板共用）
 *
 * 统计口径全部由后端确定性计算（Neo4j 主数据 + SQLite 兜底 + 媒体目录扫描），
 * 结果缓存 60 秒；药材发生变更时由 herbAdminService.clearRouteCache() 触发失效。
 */

const fs = require("fs");
const path = require("path");
const neo4jManager = require("../config/neo4j-simple");
const databaseManager = require("../config/database-simple");

const HERB_IMAGE_DIR = path.join(__dirname, "../../uploads/herbs");
const HERB_VIDEO_DIR = path.join(__dirname, "../../uploads/videos");
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const VIDEO_EXTS = new Set([".mp4", ".webm", ".mov"]);
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 分钟（写操作会主动失效）

const cache = new Map();
const pending = new Map();
let cacheGen = 0;

function invalidateCache() {
  cacheGen++;
  cache.clear();
  pending.clear();
}

async function cached(key, loader, ttl = CACHE_TTL_MS) {
  const item = cache.get(key);
  if (item && item.expires > Date.now()) return item.value;
  if (pending.has(key)) return pending.get(key);
  const gen = cacheGen;
  const p = Promise.resolve().then(loader).then((value) => {
    if (gen === cacheGen) cache.set(key, { value, expires: Date.now() + ttl });
    pending.delete(key);
    return value;
  }).catch((err) => { pending.delete(key); throw err; });
  pending.set(key, p);
  return p;
}

function toNum(val) {
  if (val == null) return 0;
  if (typeof val === "number") return val;
  if (typeof val.toNumber === "function") return val.toNumber();
  const n = Number(val);
  return Number.isFinite(n) ? n : 0;
}

async function withNeo4j(fn) {
  const session = neo4jManager.getSession();
  try { return await fn(session); }
  finally { await session.close(); }
}

function sqliteRun(db, sql, params = []) {
  return new Promise((resolve, reject) => { db.run(sql, params, function (err) { err ? reject(err) : resolve(this); }); });
}
function sqliteGet(db, sql, params = []) {
  return new Promise((resolve, reject) => { db.get(sql, params, (err, row) => { err ? reject(err) : resolve(row); }); });
}
function sqliteAll(db, sql, params = []) {
  return new Promise((resolve, reject) => { db.all(sql, params, (err, rows) => { err ? reject(err) : resolve(rows || []); }); });
}

// =============================================
// 基础数据加载（一次合并查询拉齐总览 + 全部分布，并缓存；显著加快看板/统计）
// =============================================
function sortDist(rows) {
  return (rows || [])
    .map((r) => ({ name: r && r.name ? r.name : "未知", count: toNum(r && r.count) }))
    .sort((a, b) => b.count - a.count || String(a.name).localeCompare(String(b.name), "zh"));
}

async function scanMediaSets() {
  return cached("media:sets", async () => {
    const images = new Set();
    const videos = new Set();
    const scan = (dir, exts, set) => {
      try {
        for (const file of fs.readdirSync(dir)) {
          const ext = path.extname(file).toLowerCase();
          if (!exts.has(ext)) continue;
          const base = path.basename(file, ext).trim().toLowerCase();
          if (base) set.add(base);
        }
      } catch (e) { /* 目录不存在则忽略 */ }
    };
    scan(HERB_IMAGE_DIR, IMAGE_EXTS, images);
    scan(HERB_VIDEO_DIR, VIDEO_EXTS, videos);
    return { images: Array.from(images), videos: Array.from(videos) };
  });
}

async function loadCoreFromNeo4j() {
  try {
    return await withNeo4j(async (session) => {
      const res = await session.run(
        `CALL { MATCH (h:Herb) WITH h.name AS name, h.is_common AS common RETURN collect(name) AS names, count(*) AS herbs, sum(CASE WHEN common = 1 THEN 1 ELSE 0 END) AS commonCount }
         CALL { MATCH (f:Formula) RETURN count(f) AS formulas }
         CALL { MATCH (c:Category) RETURN count(c) AS categories }
         CALL { MATCH (r:Region) RETURN count(r) AS regions }
         CALL { MATCH (m:Meridian) RETURN count(m) AS meridians }
         CALL { MATCH (e:Efficacy) RETURN count(e) AS efficacies }
         CALL { MATCH (h:Herb)-[:BELONGS_TO_CATEGORY]->(c:Category) WITH c.name AS name, count(DISTINCT h) AS cnt WITH collect({name: name, count: cnt}) AS list RETURN list AS categoryDist }
         CALL { MATCH (h:Herb)-[:FROM_REGION]->(r:Region) WITH r.name AS name, count(DISTINCT h) AS cnt WITH collect({name: name, count: cnt}) AS list RETURN list AS regionDist }
         CALL { MATCH (h:Herb)-[:MERIDIAN_AFFINITY]->(m:Meridian) WITH m.name AS name, count(DISTINCT h) AS cnt WITH collect({name: name, count: cnt}) AS list RETURN list AS meridianDist }
         CALL { MATCH (h:Herb)-[:HAS_EFFICACY]->(e:Efficacy) WITH e.name AS name, count(DISTINCT h) AS cnt WITH collect({name: name, count: cnt}) AS list RETURN list AS efficacyDist }
         CALL { MATCH (h:Herb)-[:HAS_PROPERTY]->(p:Property) WITH p.type AS type, p.name AS name, count(DISTINCT h) AS cnt WITH collect({type: type, name: name, count: cnt}) AS list RETURN list AS propertyDist }
         RETURN names, herbs, commonCount, formulas, categories, regions, meridians, efficacies,
                categoryDist, regionDist, meridianDist, efficacyDist, propertyDist`
      );
      if (!res.records.length) return null;
      const rec = res.records[0];
      const props = (rec.get("propertyDist") || [])
        .map((x) => ({ type: (x && x.type) || "flavor", name: (x && x.name) || "", count: toNum(x && x.count) }))
        .filter((x) => x.name);
      return {
        names: (rec.get("names") || []).filter(Boolean),
        totalHerbs: toNum(rec.get("herbs")),
        commonHerbs: toNum(rec.get("commonCount")),
        totalFormulas: toNum(rec.get("formulas")),
        totalCategories: toNum(rec.get("categories")),
        totalRegions: toNum(rec.get("regions")),
        totalMeridians: toNum(rec.get("meridians")),
        totalEfficacies: toNum(rec.get("efficacies")),
        category: sortDist(rec.get("categoryDist")),
        region: sortDist(rec.get("regionDist")),
        meridian: sortDist(rec.get("meridianDist")),
        efficacy: sortDist(rec.get("efficacyDist")),
        qi: sortDist(props.filter((x) => x.type === "qi")),
        flavor: sortDist(props.filter((x) => x.type !== "qi"))
      };
    });
  } catch (e) {
    console.warn("[herbStats] Neo4j 合并统计查询失败，改用 SQLite 兜底:", e.message);
    return null;
  }
}

async function loadCoreFromSqlite() {
  try {
    const db = databaseManager.getDatabase();
    const herbRows = await sqliteAll(db, "SELECT name, is_common FROM herbs ORDER BY name");
    const names = herbRows.map((r) => r.name).filter(Boolean);
    const commonHerbs = herbRows.reduce((n, r) => n + (Number(r.is_common) ? 1 : 0), 0);
    const f = await sqliteGet(db, "SELECT COUNT(*) AS c FROM formulas");
    const c = await sqliteGet(db, "SELECT COUNT(*) AS c FROM herb_categories");
    const r = await sqliteGet(db, "SELECT COUNT(*) AS c FROM herb_regions");
    const m = await sqliteGet(db, "SELECT COUNT(*) AS c FROM meridians");
    const e = await sqliteGet(db, "SELECT COUNT(*) AS c FROM efficacies");
    const category = sortDist(await sqliteAll(db, "SELECT c.name AS name, COUNT(DISTINCT h.id) AS count FROM herbs h JOIN herb_categories c ON h.category_id = c.id GROUP BY c.name"));
    const region = sortDist(await sqliteAll(db, "SELECT r.name AS name, COUNT(DISTINCT h.id) AS count FROM herbs h JOIN herb_regions r ON h.region_id = r.id GROUP BY r.name"));
    const meridian = sortDist(await sqliteAll(db, "SELECT m.name AS name, COUNT(DISTINCT h.id) AS count FROM herbs h JOIN herb_meridians hm ON hm.herb_id = h.id JOIN meridians m ON hm.meridian_id = m.id GROUP BY m.name"));
    const efficacy = sortDist(await sqliteAll(db, "SELECT e.name AS name, COUNT(DISTINCT h.id) AS count FROM herbs h JOIN herb_efficacies he ON he.herb_id = h.id JOIN efficacies e ON he.efficacy_id = e.id GROUP BY e.name"));
    const propRows = await sqliteAll(db, "SELECT p.type AS type, p.name AS name, COUNT(DISTINCT h.id) AS count FROM herbs h JOIN herb_properties hp ON hp.herb_id = h.id JOIN properties p ON hp.property_id = p.id GROUP BY p.type, p.name");
    const props = propRows.map((x) => ({ type: x.type || "flavor", name: x.name || "", count: Number(x.count) || 0 }));
    return {
      names,
      totalHerbs: herbRows.length,
      commonHerbs,
      totalFormulas: Number(f && f.c) || 0,
      totalCategories: Number(c && c.c) || 0,
      totalRegions: Number(r && r.c) || 0,
      totalMeridians: Number(m && m.c) || 0,
      totalEfficacies: Number(e && e.c) || 0,
      category, region, meridian, efficacy,
      qi: sortDist(props.filter((x) => x.type === "qi")),
      flavor: sortDist(props.filter((x) => x.type !== "qi"))
    };
  } catch (e) {
    console.warn("[herbStats] SQLite 统计兜底失败:", e.message);
    return { names: [], totalHerbs: 0, commonHerbs: 0, totalFormulas: 0, totalCategories: 0, totalRegions: 0, totalMeridians: 0, totalEfficacies: 0, category: [], region: [], meridian: [], efficacy: [], qi: [], flavor: [] };
  }
}

async function getCore() {
  return cached("core", async () => {
    const neo = await loadCoreFromNeo4j();
    if (neo) return neo;
    return loadCoreFromSqlite();
  });
}

async function loadOverview() {
  return cached("overview", async () => {
    const core = await getCore();
    const media = await scanMediaSets();
    const imgSet = new Set(media.images);
    const vidSet = new Set(media.videos);

    let withImage = 0, withVideo = 0, withBoth = 0, withoutImage = 0, withoutVideo = 0, withoutBoth = 0;
    const missingImageExamples = [];
    const missingVideoExamples = [];
    core.names.forEach((name) => {
      const key = String(name).trim().toLowerCase();
      const hi = imgSet.has(key);
      const hv = vidSet.has(key);
      if (hi) withImage++;
      if (hv) withVideo++;
      if (hi && hv) withBoth++;
      if (!hi) { withoutImage++; if (missingImageExamples.length < 10) missingImageExamples.push(name); }
      if (!hv) { withoutVideo++; if (missingVideoExamples.length < 10) missingVideoExamples.push(name); }
      if (!hi && !hv) withoutBoth++;
    });

    return {
      totalHerbs: core.totalHerbs,
      commonHerbs: core.commonHerbs,
      totalFormulas: core.totalFormulas,
      totalCategories: core.totalCategories,
      totalRegions: core.totalRegions,
      totalMeridians: core.totalMeridians,
      totalEfficacies: core.totalEfficacies,
      withImage, withVideo, withBoth, withoutImage, withoutVideo, withoutBoth,
      missingImageExamples, missingVideoExamples
    };
  });
}

async function loadHerbNames() { const core = await getCore(); return core.names; }
async function loadCategoryDistribution() { const core = await getCore(); return core.category; }
async function loadRegionDistribution() { const core = await getCore(); return core.region; }
async function loadMeridianDistribution() { const core = await getCore(); return core.meridian; }
async function loadEfficacyDistribution() { const core = await getCore(); return core.efficacy; }
async function loadPropertyDistribution() { const core = await getCore(); return { qi: core.qi, flavor: core.flavor }; }

async function loadQuality() {
  return cached("quality", async () => {
    const fields = [
      { key: "missDescription", label: "描述" },
      { key: "missUsage", label: "用法用量" },
      { key: "missCaution", label: "注意事项" },
      { key: "missEfficacy", label: "功效" },
      { key: "missCategory", label: "分类" },
      { key: "missRegion", label: "产地" },
      { key: "missMeridians", label: "归经" }
    ];
    const result = { total: 0, fields: fields.map((f) => ({ key: f.key, label: f.label, count: 0, examples: [] })) };
    const byKey = {};
    result.fields.forEach((f) => { byKey[f.key] = f; });

    let rows = null;
    try {
      rows = await withNeo4j(async (session) => {
        const res = await session.run(
          `MATCH (h:Herb)
           OPTIONAL MATCH (h)-[:BELONGS_TO_CATEGORY]->(c:Category)
           OPTIONAL MATCH (h)-[:FROM_REGION]->(r:Region)
           OPTIONAL MATCH (h)-[:MERIDIAN_AFFINITY]->(m:Meridian)
           OPTIONAL MATCH (h)-[:HAS_EFFICACY]->(e:Efficacy)
           WITH h, count(DISTINCT c) AS catCount, count(DISTINCT r) AS regCount, count(DISTINCT m) AS merCount, count(DISTINCT e) AS effCount
           RETURN h.name AS name,
             CASE WHEN coalesce(trim(h.description), '') = '' THEN 1 ELSE 0 END AS missDescription,
             CASE WHEN coalesce(trim(h.usage_dosage), '') = '' THEN 1 ELSE 0 END AS missUsage,
             CASE WHEN coalesce(trim(h.caution), '') = '' THEN 1 ELSE 0 END AS missCaution,
             CASE WHEN coalesce(trim(h.efficacy), '') = '' AND effCount = 0 THEN 1 ELSE 0 END AS missEfficacy,
             CASE WHEN catCount = 0 THEN 1 ELSE 0 END AS missCategory,
             CASE WHEN regCount = 0 THEN 1 ELSE 0 END AS missRegion,
             CASE WHEN merCount = 0 THEN 1 ELSE 0 END AS missMeridians`
        );
        return res.records.map((r) => {
          const o = { name: r.get("name") || "" };
          fields.forEach((f) => { o[f.key] = toNum(r.get(f.key)); });
          return o;
        });
      });
    } catch (e) {
      console.warn("[herbStats] 质量体检 Neo4j 失败，使用 SQLite 兜底:", e.message);
    }

    if (!rows) {
      try {
        const db = databaseManager.getDatabase();
        rows = await sqliteAll(db,
          `SELECT h.name,
             CASE WHEN coalesce(trim(h.description), '') = '' THEN 1 ELSE 0 END AS missDescription,
             CASE WHEN coalesce(trim(h.usage_dosage), '') = '' THEN 1 ELSE 0 END AS missUsage,
             CASE WHEN coalesce(trim(h.caution), '') = '' THEN 1 ELSE 0 END AS missCaution,
             CASE WHEN coalesce(trim(h.efficacy), '') = '' AND NOT EXISTS (SELECT 1 FROM herb_efficacies he WHERE he.herb_id = h.id) THEN 1 ELSE 0 END AS missEfficacy,
             CASE WHEN h.category_id IS NULL THEN 1 ELSE 0 END AS missCategory,
             CASE WHEN h.region_id IS NULL THEN 1 ELSE 0 END AS missRegion,
             CASE WHEN NOT EXISTS (SELECT 1 FROM herb_meridians hm WHERE hm.herb_id = h.id) THEN 1 ELSE 0 END AS missMeridians
           FROM herbs h`);
      } catch (e2) { rows = []; }
    }

    result.total = rows.length;
    rows.forEach((row) => {
      fields.forEach((f) => {
        if (Number(row[f.key])) {
          const entry = byKey[f.key];
          entry.count += 1;
          if (entry.examples.length < 8) entry.examples.push(row.name);
        }
      });
    });
    return result;
  });
}
// =============================================
// 图表对象构建（前端 ECharts 卡片直接消费）
// =============================================
function nowLabel() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return p(d.getHours()) + ":" + p(d.getMinutes());
}

function subtitleText() {
  return "数据来源：Neo4j + SQLite · 生成于 " + nowLabel();
}

function buildOverviewChart(overview) {
  const stats = [
    { label: "药材总数", value: overview.totalHerbs, unit: "味" },
    { label: "常用药材", value: overview.commonHerbs, unit: "味" },
    { label: "方剂总数", value: overview.totalFormulas, unit: "首" },
    { label: "分类数", value: overview.totalCategories, unit: "个" },
    { label: "产地数", value: overview.totalRegions, unit: "个" },
    { label: "有图片素材", value: overview.withImage, unit: "味" },
    { label: "有视频素材", value: overview.withVideo, unit: "味" },
    { label: "无图无视频", value: overview.withoutBoth, unit: "味" }
  ];
  return {
    type: "stats",
    title: "药材知识库总览",
    subtitle: subtitleText(),
    stats,
    table: { columns: ["指标", "数值"], rows: stats.map((s) => [s.label, s.value + (s.unit || "")]) }
  };
}

function buildRankChart(title, rows, opts = {}) {
  const limit = Math.min(Math.max(Number(opts.limit) || 10, 1), 20);
  const type = opts.type || "bar";
  const data = (rows || []).slice(0, limit);
  const seriesName = opts.seriesName || "药材数";
  const dimLabel = opts.dimensionLabel || "名称";
  const chart = {
    type,
    title,
    subtitle: subtitleText(),
    unit: "味",
    categories: data.map((d) => d.name),
    series: [{ name: seriesName, data: data.map((d) => d.count) }],
    table: { columns: [dimLabel, seriesName], rows: data.map((d) => [d.name, d.count]) }
  };
  if (type === "pie") {
    delete chart.categories;
    chart.series = [{ name: seriesName, data: data.map((d) => ({ name: d.name, value: d.count })) }];
  }
  return chart;
}

function buildPropertyChart(properties, kind = "qi", limit = 10) {
  const rows = ((kind === "qi" ? properties.qi : properties.flavor) || []).slice(0, limit);
  const dimLabel = kind === "qi" ? "性（气）" : "味";
  return {
    type: "bar",
    title: kind === "qi" ? "性（气）分布" : "味分布",
    subtitle: subtitleText(),
    unit: "味",
    categories: rows.map((r) => r.name),
    series: [{ name: "药材数", data: rows.map((r) => r.count) }],
    table: { columns: [dimLabel, "药材数"], rows: rows.map((r) => [r.name, r.count]) }
  };
}

function buildMediaChart(overview) {
  const stats = [
    { label: "有图片素材", value: overview.withImage, unit: "味" },
    { label: "有视频素材", value: overview.withVideo, unit: "味" },
    { label: "图片+视频都有", value: overview.withBoth, unit: "味" },
    { label: "缺图片", value: overview.withoutImage, unit: "味" },
    { label: "缺视频", value: overview.withoutVideo, unit: "味" },
    { label: "无图无视频", value: overview.withoutBoth, unit: "味" }
  ];
  return {
    type: "stats",
    title: "图片 / 视频素材覆盖度",
    subtitle: subtitleText(),
    stats,
    table: { columns: ["状态", "药材数"], rows: stats.map((s) => [s.label, s.value]) }
  };
}

function buildQualityChart(quality) {
  const stats = quality.fields.map((f) => ({ label: "缺" + f.label, value: f.count, unit: "味" }));
  return {
    type: "stats",
    title: "药材字段完整度体检（共 " + quality.total + " 味）",
    subtitle: subtitleText(),
    stats,
    table: {
      columns: ["字段", "缺失数", "示例（最多 5 个）"],
      rows: quality.fields.map((f) => [f.label, f.count, f.examples.slice(0, 5).join("、") || "-"])
    }
  };
}

// =============================================
// 供 Agent 工具调用的统一入口
// =============================================
function normalizeMetric(metric) {
  const m = String(metric || "").trim().toLowerCase();
  if (!m || ["overview", "summary", "total", "db", "database", "总览", "概览", "总数"].includes(m)) return "overview";
  if (["category", "categories", "category_distribution", "分类", "分类分布"].includes(m)) return "category";
  if (["region", "regions", "region_distribution", "产地", "产地分布", "产区"].includes(m)) return "region";
  if (["meridian", "meridians", "meridian_distribution", "归经", "归经分布", "归经排行"].includes(m)) return "meridian";
  if (["efficacy", "efficacies", "efficacy_distribution", "功效", "功效分布", "功效排行"].includes(m)) return "efficacy";
  if (["property", "properties", "nature", "flavor", "性味", "性味分布"].includes(m)) return "property";
  if (["media", "multimedia", "image", "video", "media_coverage", "多媒体", "素材", "图片", "视频", "多媒体覆盖"].includes(m)) return "media";
  if (["quality", "missing", "completeness", "质量", "完整度", "缺失", "缺失字段", "体检"].includes(m)) return "quality";
  return "overview";
}

const VALID_METRICS = ["overview", "category", "region", "meridian", "efficacy", "property", "media", "quality"];

async function getStatsForAgent(metric, options = {}) {
  const m = normalizeMetric(metric);
  const limit = Math.min(Math.max(Number(options.limit) || 10, 1), 20);

  if (m === "overview") {
    const ov = await loadOverview();
    return {
      metric: m,
      charts: [buildOverviewChart(ov)],
      text: "【药材知识库总览】药材总数 " + ov.totalHerbs + " 味（常用 " + ov.commonHerbs + " 味），方剂 " + ov.totalFormulas + " 首，分类 " + ov.totalCategories + " 个，产地 " + ov.totalRegions + " 个；有图片素材 " + ov.withImage + " 味，有视频素材 " + ov.withVideo + " 味，无图无视频 " + ov.withoutBoth + " 味。"
    };
  }
  if (m === "category") {
    const rows = await loadCategoryDistribution();
    const top = rows.slice(0, limit);
    const total = rows.reduce((sum, r) => sum + r.count, 0);
    return {
      metric: m,
      charts: [buildRankChart("药材分类分布（前 " + top.length + "）", rows, { limit, type: "pie", dimensionLabel: "分类" })],
      text: "【药材分类分布】共 " + rows.length + " 个分类、覆盖 " + total + " 味药材（含分类关系计数）。前 " + top.length + "：" + top.map((r) => r.name + " " + r.count + " 味").join("、") + "。"
    };
  }
  if (m === "region") {
    const rows = await loadRegionDistribution();
    const top = rows.slice(0, limit);
    const total = rows.reduce((sum, r) => sum + r.count, 0);
    return {
      metric: m,
      charts: [buildRankChart("药材产地分布 TOP " + top.length, rows, { limit, dimensionLabel: "产地" })],
      text: "【药材产地分布】共 " + rows.length + " 个产地、覆盖 " + total + " 条产地关系。前 " + top.length + "：" + top.map((r) => r.name + " " + r.count + " 味").join("、") + "。"
    };
  }
  if (m === "meridian") {
    const rows = await loadMeridianDistribution();
    const top = rows.slice(0, limit);
    return {
      metric: m,
      charts: [buildRankChart("归经分布 TOP " + top.length, rows, { limit, dimensionLabel: "归经" })],
      text: "【归经排行】共 " + rows.length + " 个归经标签。前 " + top.length + "：" + top.map((r) => r.name + " " + r.count + " 味").join("、") + "。"
    };
  }
  if (m === "efficacy") {
    const rows = await loadEfficacyDistribution();
    const top = rows.slice(0, limit);
    return {
      metric: m,
      charts: [buildRankChart("功效标签分布 TOP " + top.length, rows, { limit, dimensionLabel: "功效" })],
      text: "【功效标签排行】共 " + rows.length + " 个功效标签。前 " + top.length + "：" + top.map((r) => r.name + " " + r.count + " 味").join("、") + "。"
    };
  }
  if (m === "property") {
    const props = await loadPropertyDistribution();
    const qi = props.qi.slice(0, limit);
    const flavor = props.flavor.slice(0, limit);
    return {
      metric: m,
      charts: [buildPropertyChart(props, "qi", limit), buildPropertyChart(props, "flavor", limit)],
      text: "【性味分布】性（气）：" + (qi.map((r) => r.name + " " + r.count + " 味").join("、") || "暂无数据") + "；味：" + (flavor.map((r) => r.name + " " + r.count + " 味").join("、") || "暂无数据") + "。"
    };
  }
  if (m === "media") {
    const ov = await loadOverview();
    return {
      metric: m,
      charts: [buildMediaChart(ov)],
      text: "【多媒体素材覆盖度】共 " + ov.totalHerbs + " 味药材：有图片素材 " + ov.withImage + " 味，有视频素材 " + ov.withVideo + " 味，图片+视频都有 " + ov.withBoth + " 味；缺图片 " + ov.withoutImage + " 味，缺视频 " + ov.withoutVideo + " 味，无图无视频 " + ov.withoutBoth + " 味。" + (ov.missingImageExamples.length ? "缺图片示例：" + ov.missingImageExamples.slice(0, 8).join("、") + "。" : "")
    };
  }
  // quality
  const quality = await loadQuality();
  const lines = quality.fields.map((f) => f.label + "缺失 " + f.count + " 味" + (f.examples.length ? "（如 " + f.examples.slice(0, 3).join("、") + "）" : ""));
  return {
    metric: "quality",
    charts: [buildQualityChart(quality)],
    text: "【药材字段完整度体检】共检查 " + quality.total + " 味药材：" + lines.join("；") + "。"
  };
}

// =============================================
// 后台看板：每次打开随机展示
// =============================================
function shuffle(list) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
  }
  return arr;
}

const DASHBOARD_CHART_BUILDERS = {
  "chart:category": async () => {
    const c = buildRankChart("药材分类分布", await loadCategoryDistribution(), { limit: 8, type: "pie", dimensionLabel: "分类" });
    c.key = "chart:category";
    return c;
  },
  "chart:region": async () => {
    const c = buildRankChart("药材产地分布 TOP 8", await loadRegionDistribution(), { limit: 8, dimensionLabel: "产地" });
    c.key = "chart:region";
    return c;
  },
  "chart:meridian": async () => {
    const c = buildRankChart("归经分布 TOP 8", await loadMeridianDistribution(), { limit: 8, dimensionLabel: "归经" });
    c.key = "chart:meridian";
    return c;
  },
  "chart:efficacy": async () => {
    const c = buildRankChart("功效标签 TOP 8", await loadEfficacyDistribution(), { limit: 8, dimensionLabel: "功效" });
    c.key = "chart:efficacy";
    return c;
  },
  "chart:property-qi": async () => {
    const props = await loadPropertyDistribution();
    const c = buildPropertyChart(props, "qi", 8);
    c.key = "chart:property-qi";
    return c;
  },
  "chart:property-flavor": async () => {
    const props = await loadPropertyDistribution();
    const c = buildPropertyChart(props, "flavor", 8);
    c.key = "chart:property-flavor";
    return c;
  }
};

async function getRandomDashboard(options = {}) {
  const pinnedKeys = (Array.isArray(options.pinned) ? options.pinned : [])
    .filter((k) => typeof k === "string" && k.trim())
    .map((k) => k.trim())
    .slice(0, 12);
  const pinnedSet = new Set(pinnedKeys);

  const chartKeys = Object.keys(DASHBOARD_CHART_BUILDERS);
  const validPinnedChartKeys = pinnedKeys.filter((k) => Boolean(DASHBOARD_CHART_BUILDERS[k]));
  const unpinnedChartKeys = shuffle(chartKeys.filter((k) => !pinnedSet.has(k)));
  const randomChartKeys = unpinnedChartKeys.slice(0, Math.max(0, 2 - validPinnedChartKeys.length));

  // 图表与总览并行（底层 getCore 合并为同一次查询）
  const pinnedChartsPromise = Promise.all(validPinnedChartKeys.map(async (k) => {
    try { const c = await DASHBOARD_CHART_BUILDERS[k](); c.pinned = true; return c; } catch (e) { return null; }
  }));
  const randomChartsPromise = Promise.all(randomChartKeys.map(async (k) => {
    try { const c = await DASHBOARD_CHART_BUILDERS[k](); c.pinned = false; return c; } catch (e) { return null; }
  }));

  const overview = await loadOverview();
  const statPool = [
    { key: "stat:totalHerbs", label: "药材总数", value: overview.totalHerbs, unit: "味" },
    { key: "stat:commonHerbs", label: "常用药材", value: overview.commonHerbs, unit: "味" },
    { key: "stat:formulas", label: "方剂总数", value: overview.totalFormulas, unit: "首" },
    { key: "stat:withImage", label: "有图片素材", value: overview.withImage, unit: "味" },
    { key: "stat:withVideo", label: "有视频素材", value: overview.withVideo, unit: "味" },
    { key: "stat:withoutBoth", label: "无图无视频", value: overview.withoutBoth, unit: "味" }
  ];
  const pinnedStats = statPool.filter((s) => pinnedSet.has(s.key)).map((s) => Object.assign({}, s, { pinned: true }));
  const unpinnedStats = shuffle(statPool.filter((s) => !pinnedSet.has(s.key)));
  const randomStats = unpinnedStats.slice(0, Math.max(0, 4 - pinnedStats.length)).map((s) => Object.assign({}, s, { pinned: false }));
  const stats = pinnedStats.concat(randomStats);

  const charts = (await pinnedChartsPromise).filter(Boolean).concat((await randomChartsPromise).filter(Boolean));
  const validKeys = pinnedKeys.filter((k) => Boolean(DASHBOARD_CHART_BUILDERS[k]) || statPool.some((s) => s.key === k));
  return { generatedAt: new Date().toISOString(), stats, charts, pinnedKeys: validKeys };
}

async function warmup() {
  try {
    await getCore();
    await loadOverview();
  } catch (e) { /* 预热失败不影响主流程 */ }
}

module.exports = {
  invalidateCache,
  warmup,
  loadOverview,
  getStatsForAgent,
  getRandomDashboard,
  VALID_METRICS
};