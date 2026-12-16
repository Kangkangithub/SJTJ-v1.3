/**
 * 药材管理共享服务（管理员 AI 助手专用 + 审计/待确认操作）
 *
 * @description 提供药材查询、新增、修改、删除（Neo4j AuraDB 事务 + SQLite 同步 + 缓存/向量更新），
 *   以及待确认草稿（pending_herb_actions）和审计日志（herb_audit_logs，可撤销）。
 *   所有写操作只允许在管理员确认后进行。
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const neo4j = require("neo4j-driver");
const neo4jManager = require("../config/neo4j-simple");
const databaseManager = require("../config/database-simple");
const embeddingService = require("./embeddingService");
const adminMediaService = require("./adminMediaService");

const AUDIT_TABLE = "herb_audit_logs";
const PENDING_TABLE = "pending_herb_actions";
const PENDING_TTL_MS = 10 * 60 * 1000; // 草稿 10 分钟内有效

let tablesReady = false;

// =============================================
// 基础工具
// =============================================
function toNumber(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === "number") return val;
  if (typeof val === "string") { const n = parseInt(val, 10); return isNaN(n) ? null : n; }
  if (typeof val.toNumber === "function") return val.toNumber();
  return Number(val);
}

function sqliteRun(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) { err ? reject(err) : resolve(this); });
  });
}

function sqliteGet(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => { err ? reject(err) : resolve(row); });
  });
}

function sqliteAll(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => { err ? reject(err) : resolve(rows || []); });
  });
}

function clearRouteCache() {
  try {
    const herbsRoutes = require("../routes/herbs");
    if (herbsRoutes && typeof herbsRoutes.clearRouteCache === "function") herbsRoutes.clearRouteCache();
  } catch (e) { /* 忽略缓存清理失败 */ }
  try {
    const stats = require("./herbStatsService");
    if (stats && typeof stats.invalidateCache === "function") stats.invalidateCache();
  } catch (e) { /* 忽略统计缓存清理失败 */ }
}

async function ensureAdminTables() {
  if (tablesReady) return;
  const db = databaseManager.getDatabase();
  await sqliteRun(db, `CREATE TABLE IF NOT EXISTS ${AUDIT_TABLE} (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    operator_id TEXT,
    operator_name TEXT,
    action TEXT NOT NULL,
    herb_name TEXT NOT NULL,
    before_json TEXT,
    after_json TEXT,
    sources_json TEXT,
    summary TEXT,
    status TEXT NOT NULL DEFAULT 'applied',
    created_at TEXT DEFAULT (datetime('now')),
    undone_at TEXT
  )`);
  await sqliteRun(db, `CREATE TABLE IF NOT EXISTS ${PENDING_TABLE} (
    id TEXT PRIMARY KEY,
    operator_id TEXT,
    operator_name TEXT,
    action TEXT NOT NULL,
    herb_name TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    preview_json TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    confirmed_at TEXT
  )`);
  tablesReady = true;
}

// =============================================
// 字段规范化与校验
// =============================================
function clip(value, max) {
  const s = value == null ? "" : String(value).trim();
  return s.length > max ? s.slice(0, max) : s;
}

function toArray(value) {
  if (Array.isArray(value)) return value.map((v) => String(v == null ? "" : v).trim()).filter(Boolean);
  if (value == null || value === "") return [];
  return String(value).split(/[,，、;；|\/]+|\s+/).map((s) => s.trim()).filter(Boolean);
}

function firstToken(value) {
  const s = String(value == null ? "" : value).trim();
  return s.split(/[,，、;；\/]/)[0].trim();
}

function uniq(arr) {
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    const key = String(item).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function normalizeHerbPayload(input) {
  const raw = input || {};
  const name = clip(raw.name || raw.herb_name || raw.herbName || raw.herb, 100);
  return {
    name,
    pinyin: clip(raw.pinyin, 50),
    latin_name: clip(raw.latin_name || raw.latinName || raw.latin, 100),
    alias: clip(raw.alias, 100),
    description: clip(raw.description, 2000),
    efficacy: clip(raw.efficacy, 2000),
    usage_dosage: clip(raw.usage_dosage || raw.usageDosage || raw.usage || raw.dosage, 500),
    caution: clip(raw.caution, 2000),
    is_common: (raw.is_common === true || raw.is_common === 1 || raw.is_common === "1" || raw.is_common === "true" || raw.is_common === "是") ? 1 : 0,
    category: firstToken(clip(raw.category || raw.category_name || raw.categoryName, 100)),
    region: firstToken(clip(raw.region || raw.region_name || raw.regionName || raw.province, 100)),
    properties_qi: uniq(toArray(raw.properties_qi || raw.qi || raw.qi_properties)).slice(0, 8),
    properties_flavor: uniq(toArray(raw.properties_flavor || raw.flavors || raw.flavor)).slice(0, 8),
    meridians: uniq(toArray(raw.meridians || raw.meridian)).slice(0, 16),
    efficacies: uniq(toArray(raw.efficacies || raw.efficacy_tags || raw.efficacyTags)).slice(0, 30)
  };
}

// 把 update 的 changes 合并进 before 快照（只处理传入的字段）
function mapChangeKeys(changes) {
  const aliases = {
    "用法用量": "usage_dosage", "用量": "usage_dosage", "用法": "usage_dosage",
    "注意事项": "caution", "注意": "caution", "禁忌": "caution",
    "分类": "category", "产地": "region", "归经": "meridians",
    "拼音": "pinyin", "别名": "alias", "描述": "description", "简介": "description",
    "功效概述": "efficacy", "常用": "is_common", "性": "properties_qi", "味": "properties_flavor",
    "性味之气": "properties_qi", "性味之味": "properties_flavor"
  };
  const src = changes && typeof changes === "object" ? changes : {};
  const mapped = {};
  Object.keys(src).forEach((key) => {
    if (key === "功效" && Array.isArray(src[key])) { mapped.efficacies = src[key]; return; }
    if (key === "功效" && typeof src[key] === "string" && /[、,，]/.test(src[key])) { mapped.efficacies = src[key]; return; }
    const target = aliases[key] || key;
    if (mapped[target] === undefined) mapped[target] = src[key];
  });
  return mapped;
}

function applyHerbChanges(before, changes) {
  const src = mapChangeKeys(changes);
  const patch = normalizeHerbPayload(Object.assign({}, before, src));
  const explicitName = src.name || src.herb_name || src.newName || src.new_name;
  if (!explicitName) patch.name = before.name;
  return patch;
}

// =============================================
// 下拉枚举（用于判断“将新建节点”）
// =============================================
async function getDropdownValues() {
  const fallback = { categories: [], regions: [], properties_qi: [], properties_flavor: [], meridians: [], efficacies: [] };
  try {
    const session = neo4jManager.getSession();
    try {
      const catRes = await session.run("MATCH (c:Category) RETURN c.name AS name ORDER BY c.name");
      const regRes = await session.run("MATCH (r:Region) RETURN r.name AS name ORDER BY r.name");
      const qiRes = await session.run("MATCH (p:Property {type: 'qi'}) RETURN p.name AS name ORDER BY p.name");
      const flaRes = await session.run("MATCH (p:Property {type: 'flavor'}) RETURN p.name AS name ORDER BY p.name");
      const merRes = await session.run("MATCH (m:Meridian) RETURN m.name AS name ORDER BY m.name");
      const effRes = await session.run("MATCH (e:Efficacy) RETURN e.name AS name ORDER BY e.name");
      return {
        categories: catRes.records.map((r) => r.get("name")).filter(Boolean),
        regions: regRes.records.map((r) => r.get("name")).filter(Boolean),
        properties_qi: qiRes.records.map((r) => r.get("name")).filter(Boolean),
        properties_flavor: flaRes.records.map((r) => r.get("name")).filter(Boolean),
        meridians: merRes.records.map((r) => r.get("name")).filter(Boolean),
        efficacies: effRes.records.map((r) => r.get("name")).filter(Boolean)
      };
    } finally { await session.close(); }
  } catch (e) {
    console.warn("[herbAdmin] 读取下拉枚举失败:", e.message);
    return fallback;
  }
}
// =============================================
// 药材多媒体素材检查（与 herb_media 工具一致：uploads/herbs、uploads/videos 按药材名命名）
// =============================================
const HERB_IMAGE_DIR = path.join(__dirname, "../../uploads/herbs");
const HERB_VIDEO_DIR = path.join(__dirname, "../../uploads/videos");
const MEDIA_IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const MEDIA_VIDEO_EXT = new Set([".mp4", ".webm", ".mov"]);

function listHerbMediaIndex() {
  const index = new Map();
  const scan = (dir, allowedExts, key) => {
    try {
      for (const file of fs.readdirSync(dir)) {
        const ext = path.extname(file).toLowerCase();
        if (!allowedExts.has(ext)) continue;
        const base = path.basename(file, ext).trim();
        if (!base) continue;
        const k = base.toLowerCase();
        if (!index.has(k)) index.set(k, { images: [], videos: [] });
        index.get(k)[key].push(file);
      }
    } catch (e) { /* 目录不存在则忽略 */ }
  };
  scan(HERB_IMAGE_DIR, MEDIA_IMAGE_EXT, "images");
  scan(HERB_VIDEO_DIR, MEDIA_VIDEO_EXT, "videos");
  return index;
}

function getHerbMediaInfo(name) {
  const key = String(name || "").trim().toLowerCase();
  const empty = { images: [], videos: [], hasImage: false, hasVideo: false };
  if (!key) return empty;
  const entry = listHerbMediaIndex().get(key);
  if (!entry) return empty;
  entry.images.sort();
  entry.videos.sort();
  return {
    images: entry.images,
    videos: entry.videos,
    hasImage: entry.images.length > 0,
    hasVideo: entry.videos.length > 0
  };
}

// =============================================
// 查询：find / detail / formula references
// =============================================
async function findHerbs(query, options = {}) {
  const q = String(query || "").trim();
  if (!q) return [];
  const limit = Math.min(Math.max(Number(options.limit) || 8, 1), 20);
  const map = new Map();

  // Neo4j 主查询
  try {
    const session = neo4jManager.getSession();
    try {
      const res = await session.run(
        `MATCH (h:Herb)
         WHERE toLower(coalesce(h.name,'')) CONTAINS toLower($q)
            OR toLower(coalesce(h.alias,'')) CONTAINS toLower($q)
            OR toLower(coalesce(h.pinyin,'')) CONTAINS toLower($q)
         OPTIONAL MATCH (h)-[:BELONGS_TO_CATEGORY]->(c:Category)
         OPTIONAL MATCH (h)-[:FROM_REGION]->(r:Region)
         RETURN h.name AS name, h.pinyin AS pinyin, h.alias AS alias,
                coalesce(h.description,'') AS description, coalesce(h.efficacy,'') AS efficacy,
                coalesce(h.usage_dosage,'') AS usage_dosage, coalesce(h.caution,'') AS caution,
                h.is_common AS is_common,
                collect(DISTINCT c.name) AS categories, collect(DISTINCT r.name) AS regions
         ORDER BY CASE WHEN h.name = $q THEN 0 WHEN toLower(coalesce(h.name,'')) CONTAINS toLower($q) THEN 1 ELSE 2 END,
                  CASE WHEN h.is_common = 1 THEN 0 ELSE 1 END, h.name
         LIMIT $limit`,
        { q, limit: neo4j.int(limit) }
      );
      for (const rec of res.records) {
        const name = rec.get("name");
        if (!name || map.has(name)) continue;
        const alias = rec.get("alias") || "";
        const aliasList = alias.split(/[,，、;；\s]+/).filter(Boolean);
        map.set(name, {
          name,
          pinyin: rec.get("pinyin") || "",
          alias,
          description: rec.get("description") || "",
          efficacy: rec.get("efficacy") || "",
          usage_dosage: rec.get("usage_dosage") || "",
          caution: rec.get("caution") || "",
          is_common: toNumber(rec.get("is_common")) || 0,
          category: (rec.get("categories") || []).filter(Boolean).join("、"),
          region: (rec.get("regions") || []).filter(Boolean).join("、"),
          exact: name === q,
          matchedByAlias: name !== q && aliasList.includes(q),
          source: "neo4j"
        });
      }
    } finally { await session.close(); }
  } catch (e) {
    console.warn("[herbAdmin] findHerbs Neo4j 查询失败:", e.message);
  }

  // SQLite 补充 / 兜底
  try {
    const db = databaseManager.getDatabase();
    const rows = await sqliteAll(
      db,
      `SELECT h.name, h.pinyin, h.alias, h.description, h.efficacy, h.usage_dosage, h.caution, h.is_common,
              c.name AS category, r.name AS region
       FROM herbs h
       LEFT JOIN herb_categories c ON h.category_id = c.id
       LEFT JOIN herb_regions r ON h.region_id = r.id
       WHERE lower(coalesce(h.name,'')) LIKE lower(?)
          OR lower(coalesce(h.alias,'')) LIKE lower(?)
          OR lower(coalesce(h.pinyin,'')) LIKE lower(?)
       ORDER BY CASE WHEN h.name = ? THEN 0 ELSE 1 END, h.name
       LIMIT ?`,
      ["%" + q + "%", "%" + q + "%", "%" + q + "%", q, limit]
    );
    for (const row of rows) {
      if (!row || !row.name || map.has(row.name)) continue;
      const alias = row.alias || "";
      const aliasList = alias.split(/[,，、;；\s]+/).filter(Boolean);
      map.set(row.name, {
        name: row.name,
        pinyin: row.pinyin || "",
        alias,
        description: row.description || "",
        efficacy: row.efficacy || "",
        usage_dosage: row.usage_dosage || "",
        caution: row.caution || "",
        is_common: Number(row.is_common) || 0,
        category: row.category || "",
        region: row.region || "",
        exact: row.name === q,
        matchedByAlias: row.name !== q && aliasList.includes(q),
        source: "sqlite"
      });
    }
  } catch (e) {
    console.warn("[herbAdmin] findHerbs SQLite 查询失败:", e.message);
  }

  const list = Array.from(map.values());
  list.sort((a, b) => {
    return (Number(b.exact) - Number(a.exact))
      || (Number(b.matchedByAlias) - Number(a.matchedByAlias))
      || (Number(b.is_common) - Number(a.is_common))
      || String(a.name).localeCompare(String(b.name), "zh");
  });
  return list.slice(0, limit);
}

async function getHerbDetail(name) {
  const herbName = String(name || "").trim();
  if (!herbName) return null;

  try {
    const session = neo4jManager.getSession();
    try {
      const res = await session.run(
        `MATCH (h:Herb {name: $name})
         OPTIONAL MATCH (h)-[:BELONGS_TO_CATEGORY]->(c:Category)
         OPTIONAL MATCH (h)-[:FROM_REGION]->(r:Region)
         OPTIONAL MATCH (h)-[:HAS_PROPERTY]->(p:Property)
         OPTIONAL MATCH (h)-[:MERIDIAN_AFFINITY]->(m:Meridian)
         OPTIONAL MATCH (h)-[:HAS_EFFICACY]->(e:Efficacy)
         WITH h, collect(DISTINCT c.name) AS categories, collect(DISTINCT r.name) AS regions,
              collect(DISTINCT {name: p.name, type: p.type}) AS props,
              collect(DISTINCT m.name) AS meridians, collect(DISTINCT e.name) AS efficacies
         RETURN h {.*} AS herb, categories, regions, props, meridians, efficacies`,
        { name: herbName }
      );
      if (!res.records.length) return null;
      const rec = res.records[0];
      const h = rec.get("herb") || {};
      const props = (rec.get("props") || []).filter((p) => p && p.name);
      return {
        name: h.name || herbName,
        pinyin: h.pinyin || "",
        latin_name: h.latin_name || "",
        alias: h.alias || "",
        description: h.description || "",
        efficacy: h.efficacy || "",
        usage_dosage: h.usage_dosage || "",
        caution: h.caution || "",
        is_common: toNumber(h.is_common) || 0,
        category: (rec.get("categories") || []).filter(Boolean)[0] || "",
        region: (rec.get("regions") || []).filter(Boolean)[0] || "",
        properties_qi: props.filter((p) => p.type === "qi").map((p) => p.name),
        properties_flavor: props.filter((p) => p.type !== "qi").map((p) => p.name),
        meridians: (rec.get("meridians") || []).filter(Boolean),
        efficacies: (rec.get("efficacies") || []).filter(Boolean),
        source: "neo4j"
      };
    } finally { await session.close(); }
  } catch (e) {
    console.warn("[herbAdmin] getHerbDetail Neo4j 查询失败:", e.message);
  }

  // SQLite 兜底
  try {
    const db = databaseManager.getDatabase();
    const row = await sqliteGet(
      db,
      `SELECT h.*, c.name AS category_name, r.name AS region_name
       FROM herbs h
       LEFT JOIN herb_categories c ON h.category_id = c.id
       LEFT JOIN herb_regions r ON h.region_id = r.id
       WHERE h.name = ? LIMIT 1`,
      [herbName]
    );
    if (!row) return null;
    const props = await sqliteAll(
      db,
      `SELECT p.name AS name, p.type AS type FROM herb_properties hp JOIN properties p ON hp.property_id = p.id WHERE hp.herb_id = ?`,
      [row.id]
    );
    const mers = await sqliteAll(
      db,
      `SELECT m.name AS name FROM herb_meridians hm JOIN meridians m ON hm.meridian_id = m.id WHERE hm.herb_id = ?`,
      [row.id]
    );
    const effs = await sqliteAll(
      db,
      `SELECT e.name AS name FROM herb_efficacies he JOIN efficacies e ON he.efficacy_id = e.id WHERE he.herb_id = ?`,
      [row.id]
    );
    return {
      name: row.name,
      pinyin: row.pinyin || "",
      latin_name: row.latin_name || "",
      alias: row.alias || "",
      description: row.description || "",
      efficacy: row.efficacy || "",
      usage_dosage: row.usage_dosage || "",
      caution: row.caution || "",
      is_common: Number(row.is_common) || 0,
      category: row.category_name || "",
      region: row.region_name || "",
      properties_qi: props.filter((p) => p.type === "qi").map((p) => p.name),
      properties_flavor: props.filter((p) => p.type !== "qi").map((p) => p.name),
      meridians: mers.map((m) => m.name),
      efficacies: effs.map((e) => e.name),
      source: "sqlite"
    };
  } catch (e) {
    console.warn("[herbAdmin] getHerbDetail SQLite 查询失败:", e.message);
    return null;
  }
}

async function getFormulaReferences(name) {
  const herbName = String(name || "").trim();
  if (!herbName) return [];
  try {
    const session = neo4jManager.getSession();
    try {
      const res = await session.run(
        "MATCH (h:Herb {name: $name})<-[rel:CONTAINS_HERB]-(f:Formula) RETURN f.name AS name, rel.role AS role, rel.dosage AS dosage",
        { name: herbName }
      );
      return res.records.map((r) => ({ name: r.get("name"), role: r.get("role") || "", dosage: r.get("dosage") || "" }));
    } finally { await session.close(); }
  } catch (e) {
    console.warn("[herbAdmin] 查询方剂引用失败:", e.message);
    return [];
  }
}

// =============================================
// Neo4j 写入辅助
// =============================================
async function applyRelations(tx, herb) {
  const herbName = herb.name;
  if (herb.category) {
    await tx.run(
      "MERGE (c:Category {name: $category}) ON CREATE SET c.description = $category WITH c MATCH (h:Herb {name: $herbName}) MERGE (h)-[:BELONGS_TO_CATEGORY]->(c)",
      { category: herb.category, herbName }
    );
  }
  if (herb.region) {
    await tx.run(
      "MERGE (r:Region {name: $region}) ON CREATE SET r.description = $region WITH r MATCH (h:Herb {name: $herbName}) MERGE (h)-[:FROM_REGION]->(r)",
      { region: herb.region, herbName }
    );
  }
  for (const qi of herb.properties_qi || []) {
    await tx.run(
      "MERGE (p:Property {name: $value, type: 'qi'}) WITH p MATCH (h:Herb {name: $herbName}) MERGE (h)-[:HAS_PROPERTY]->(p)",
      { value: qi, herbName }
    );
  }
  for (const flavor of herb.properties_flavor || []) {
    await tx.run(
      "MERGE (p:Property {name: $value, type: 'flavor'}) WITH p MATCH (h:Herb {name: $herbName}) MERGE (h)-[:HAS_PROPERTY]->(p)",
      { value: flavor, herbName }
    );
  }
  for (const meridian of herb.meridians || []) {
    await tx.run(
      "MERGE (m:Meridian {name: $value}) ON CREATE SET m.description = $value WITH m MATCH (h:Herb {name: $herbName}) MERGE (h)-[:MERIDIAN_AFFINITY]->(m)",
      { value: meridian, herbName }
    );
  }
  for (const efficacy of herb.efficacies || []) {
    await tx.run(
      "MERGE (e:Efficacy {name: $value}) WITH e MATCH (h:Herb {name: $herbName}) MERGE (h)-[:HAS_EFFICACY]->(e)",
      { value: efficacy, herbName }
    );
  }
}
// =============================================
// Neo4j -> SQLite 同步（列表/搜索/详情兜底数据）
// =============================================
async function ensureLookupId(db, table, name, extra = {}) {
  const cols = ["name", ...Object.keys(extra)];
  const values = [name, ...Object.values(extra)];
  await sqliteRun(db, `INSERT OR IGNORE INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`, values);
  const row = await sqliteGet(db, `SELECT id FROM ${table} WHERE name = ?`, [name]);
  return row ? row.id : null;
}

async function syncHerbFromNeo4j(name) {
  const session = neo4jManager.getSession();
  let data;
  try {
    const result = await session.run(
      `MATCH (h:Herb {name: $name})
       OPTIONAL MATCH (h)-[:BELONGS_TO_CATEGORY]->(c:Category)
       OPTIONAL MATCH (h)-[:FROM_REGION]->(r:Region)
       OPTIONAL MATCH (h)-[:HAS_PROPERTY]->(p:Property)
       OPTIONAL MATCH (h)-[:MERIDIAN_AFFINITY]->(m:Meridian)
       OPTIONAL MATCH (h)-[:HAS_EFFICACY]->(e:Efficacy)
       RETURN h {.*} AS herb,
              collect(DISTINCT c.name) AS categories,
              collect(DISTINCT r.name) AS regions,
              collect(DISTINCT {name: p.name, type: p.type}) AS properties,
              collect(DISTINCT m.name) AS meridians,
              collect(DISTINCT e.name) AS efficacies`,
      { name }
    );
    if (!result.records.length) return null;
    const rec = result.records[0];
    data = {
      herb: rec.get("herb"),
      category: (rec.get("categories") || []).filter(Boolean)[0] || null,
      region: (rec.get("regions") || []).filter(Boolean)[0] || null,
      properties: (rec.get("properties") || []).filter((p) => p && p.name),
      meridians: (rec.get("meridians") || []).filter(Boolean),
      efficacies: (rec.get("efficacies") || []).filter(Boolean)
    };
  } finally {
    await session.close();
  }

  const db = databaseManager.getDatabase();
  const categoryId = data.category ? await ensureLookupId(db, "herb_categories", data.category) : null;
  const regionId = data.region ? await ensureLookupId(db, "herb_regions", data.region) : null;

  await sqliteRun(
    db,
    `INSERT INTO herbs (name, pinyin, latin_name, alias, category_id, region_id, description, efficacy, usage_dosage, caution, is_common, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
     ON CONFLICT(name) DO UPDATE SET
       pinyin = excluded.pinyin,
       latin_name = excluded.latin_name,
       alias = excluded.alias,
       category_id = excluded.category_id,
       region_id = excluded.region_id,
       description = excluded.description,
       efficacy = excluded.efficacy,
       usage_dosage = excluded.usage_dosage,
       caution = excluded.caution,
       is_common = excluded.is_common,
       updated_at = datetime('now')`,
    [
      data.herb.name, data.herb.pinyin || null, data.herb.latin_name || null, data.herb.alias || null,
      categoryId, regionId, data.herb.description || "", data.herb.efficacy || null,
      data.herb.usage_dosage || null, data.herb.caution || null, data.herb.is_common ? 1 : 0
    ]
  );

  const herbRow = await sqliteGet(db, "SELECT id FROM herbs WHERE name = ?", [data.herb.name]);
  const herbId = herbRow.id;

  await sqliteRun(db, "DELETE FROM herb_properties WHERE herb_id = ?", [herbId]);
  await sqliteRun(db, "DELETE FROM herb_meridians WHERE herb_id = ?", [herbId]);
  await sqliteRun(db, "DELETE FROM herb_efficacies WHERE herb_id = ?", [herbId]);

  for (const p of data.properties) {
    const pid = await ensureLookupId(db, "properties", p.name, { type: p.type === "qi" ? "qi" : "flavor" });
    if (pid) await sqliteRun(db, "INSERT OR IGNORE INTO herb_properties (herb_id, property_id, intensity) VALUES (?, ?, ?)", [herbId, pid, "normal"]);
  }
  for (const m of data.meridians) {
    const mid = await ensureLookupId(db, "meridians", m);
    if (mid) await sqliteRun(db, "INSERT OR IGNORE INTO herb_meridians (herb_id, meridian_id) VALUES (?, ?)", [herbId, mid]);
  }
  for (const e of data.efficacies) {
    const eid = await ensureLookupId(db, "efficacies", e);
    if (eid) await sqliteRun(db, "INSERT OR IGNORE INTO herb_efficacies (herb_id, efficacy_id) VALUES (?, ?)", [herbId, eid]);
  }

  return { name: data.herb.name, id: herbId, properties: data.properties.length, meridians: data.meridians.length, efficacies: data.efficacies.length };
}

// =============================================
// 写入：新增 / 修改 / 删除
// =============================================
async function createHerb(payload) {
  const herb = normalizeHerbPayload(payload);
  if (!herb.name) return { ok: false, code: "INVALID_NAME", message: "药材名称不能为空" };

  const session = neo4jManager.getSession();
  const tx = session.beginTransaction();
  try {
    const exist = await tx.run("MATCH (h:Herb {name: $name}) RETURN h.name AS name LIMIT 1", { name: herb.name });
    if (exist.records.length) {
      await tx.rollback();
      return { ok: false, code: "EXISTS", message: "药材「" + herb.name + "」已存在" };
    }

    await tx.run(
      `CREATE (h:Herb { name: $name, pinyin: $pinyin, latin_name: $latin_name, alias: $alias,
        description: $description, efficacy: $efficacy, usage_dosage: $usage_dosage,
        caution: $caution, is_common: $is_common, quality: '{}' })`,
      {
        name: herb.name,
        pinyin: herb.pinyin,
        latin_name: herb.latin_name,
        alias: herb.alias,
        description: herb.description,
        efficacy: herb.efficacy,
        usage_dosage: herb.usage_dosage,
        caution: herb.caution,
        is_common: herb.is_common
      }
    );
    await applyRelations(tx, herb);
    await tx.commit();

    let sqliteSynced = false;
    try {
      sqliteSynced = Boolean(await syncHerbFromNeo4j(herb.name));
    } catch (syncError) {
      console.error("[herbAdmin] 新增后同步 SQLite 失败:", syncError.message);
    }
    clearRouteCache();
    try { embeddingService.updateOne(herb.name); } catch (e) { /* 异步向量更新 */ }

    return { ok: true, name: herb.name, sqliteSynced, snapshot: herb };
  } catch (error) {
    try { await tx.rollback(); } catch (e) { /* ignore */ }
    const msg = String((error && error.message) || error);
    if (/already exists|constraint/i.test(msg)) {
      return { ok: false, code: "EXISTS", message: "药材「" + herb.name + "」已存在" };
    }
    return { ok: false, code: "NEO4J_ERROR", message: "写入 Neo4j 失败：" + msg };
  } finally {
    await session.close();
  }
}

async function updateHerb(oldName, payload) {
  const oldKey = String(oldName || "").trim();
  if (!oldKey) return { ok: false, code: "INVALID_NAME", message: "缺少原药材名称" };
  const herb = normalizeHerbPayload(payload);
  if (!herb.name) return { ok: false, code: "INVALID_NAME", message: "药材名称不能为空" };

  const session = neo4jManager.getSession();
  const tx = session.beginTransaction();
  try {
    const exist = await tx.run("MATCH (h:Herb {name: $name}) RETURN h.name AS name LIMIT 1", { name: oldKey });
    if (!exist.records.length) {
      await tx.rollback();
      return { ok: false, code: "NOT_FOUND", message: "药材「" + oldKey + "」不存在" };
    }
    if (herb.name !== oldKey) {
      const conflict = await tx.run("MATCH (h:Herb {name: $name}) RETURN h.name AS name LIMIT 1", { name: herb.name });
      if (conflict.records.length) {
        await tx.rollback();
        return { ok: false, code: "EXISTS", message: "药材「" + herb.name + "」已存在，无法改名" };
      }
    }

    await tx.run(
      `MATCH (h:Herb {name: $oldName})
       SET h.name = $name, h.pinyin = $pinyin, h.latin_name = $latin_name, h.alias = $alias,
           h.description = $description, h.efficacy = $efficacy, h.usage_dosage = $usage_dosage,
           h.caution = $caution, h.is_common = $is_common`,
      {
        oldName: oldKey,
        name: herb.name,
        pinyin: herb.pinyin,
        latin_name: herb.latin_name,
        alias: herb.alias,
        description: herb.description,
        efficacy: herb.efficacy,
        usage_dosage: herb.usage_dosage,
        caution: herb.caution,
        is_common: herb.is_common
      }
    );

    const relTypes = ["BELONGS_TO_CATEGORY", "FROM_REGION", "HAS_PROPERTY", "MERIDIAN_AFFINITY", "HAS_EFFICACY"];
    for (const relType of relTypes) {
      await tx.run("MATCH (h:Herb {name: $name})-[r:" + relType + "]->() DELETE r", { name: herb.name });
    }
    await applyRelations(tx, herb);
    await tx.commit();

    let sqliteSynced = false;
    try {
      const db = databaseManager.getDatabase();
      if (herb.name !== oldKey) {
        await sqliteRun(db, "DELETE FROM herbs WHERE name = ?", [oldKey]);
      }
      sqliteSynced = Boolean(await syncHerbFromNeo4j(herb.name));
    } catch (syncError) {
      console.error("[herbAdmin] 修改后同步 SQLite 失败:", syncError.message);
    }
    clearRouteCache();
    try {
      if (herb.name !== oldKey) embeddingService.deleteOne(oldKey);
      embeddingService.updateOne(herb.name);
    } catch (e) { /* ignore */ }

    return { ok: true, name: herb.name, oldName: oldKey, sqliteSynced, snapshot: herb };
  } catch (error) {
    try { await tx.rollback(); } catch (e) { /* ignore */ }
    return { ok: false, code: "NEO4J_ERROR", message: "更新 Neo4j 失败：" + String((error && error.message) || error) };
  } finally {
    await session.close();
  }
}

async function deleteHerb(name) {
  const herbName = String(name || "").trim();
  if (!herbName) return { ok: false, code: "INVALID_NAME", message: "缺少药材名称" };

  const before = await getHerbDetail(herbName);
  if (!before) return { ok: false, code: "NOT_FOUND", message: "药材「" + herbName + "」不存在" };

  const formulas = await getFormulaReferences(herbName);
  if (formulas.length) {
    return {
      ok: false,
      code: "REFERENCED",
      message: "该药材被以下方剂引用，无法删除：" + formulas.map((f) => f.name + (f.role ? "（" + f.role + "）" : "")).join("、"),
      formulas
    };
  }

  const session = neo4jManager.getSession();
  try {
    await session.run("MATCH (h:Herb {name: $name}) DETACH DELETE h", { name: herbName });

    let sqliteDeleted = false;
    try {
      const db = databaseManager.getDatabase();
      const result = await sqliteRun(db, "DELETE FROM herbs WHERE name = ?", [herbName]);
      sqliteDeleted = result.changes > 0;
    } catch (syncError) {
      console.error("[herbAdmin] 删除后同步 SQLite 失败:", syncError.message);
    }
    clearRouteCache();
    try { embeddingService.deleteOne(herbName); } catch (e) { /* ignore */ }

    return { ok: true, name: herbName, sqliteDeleted, before };
  } catch (error) {
    return { ok: false, code: "NEO4J_ERROR", message: "删除 Neo4j 失败：" + String((error && error.message) || error) };
  } finally {
    await session.close();
  }
}
// =============================================
// 待确认操作（pending actions）
// =============================================
async function createPendingAction(user, payload, preview) {
  await ensureAdminTables();
  const db = databaseManager.getDatabase();
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + PENDING_TTL_MS).toISOString();
  const operatorId = String((user && (user.userId || user.id)) || "");
  const operatorName = String((user && user.username) || "");
  const herbName = payload.herb && payload.herb.name ? payload.herb.name
    : (payload.after && payload.after.name) ? payload.after.name
      : (payload.herbName || payload.name || "");
  await sqliteRun(
    db,
    `INSERT INTO ${PENDING_TABLE} (id, operator_id, operator_name, action, herb_name, payload_json, preview_json, status, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', datetime('now'), ?)`,
    [id, operatorId, operatorName, payload.action, herbName, JSON.stringify(payload), JSON.stringify(preview || {}), expiresAt]
  );
  return { id, expiresAt };
}

async function claimPendingAction(user, id) {
  await ensureAdminTables();
  const db = databaseManager.getDatabase();
  const row = await sqliteGet(db, `SELECT * FROM ${PENDING_TABLE} WHERE id = ?`, [id]);
  if (!row) return { ok: false, code: "NOT_FOUND", status: 404, message: "待确认操作不存在或已失效" };
  const operatorId = String((user && (user.userId || user.id)) || "");
  if (String(row.operator_id) !== operatorId) {
    return { ok: false, code: "FORBIDDEN", status: 403, message: "无权操作他人的待确认草稿" };
  }
  if (row.status !== "pending") {
    const messages = { confirmed: "该操作已经执行过了", cancelled: "该操作已取消", expired: "该草稿已过期，请重新发起", failed: "该操作已执行失败，请重新发起" };
    return { ok: false, code: "NOT_PENDING", status: 409, message: messages[row.status] || "该操作已失效" };
  }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await sqliteRun(db, `UPDATE ${PENDING_TABLE} SET status = 'expired' WHERE id = ?`, [id]);
    return { ok: false, code: "EXPIRED", status: 410, message: "草稿已过期（有效期 10 分钟），请重新发起" };
  }
  let payload = {}; let preview = {};
  try { payload = JSON.parse(row.payload_json || "{}"); } catch (e) { payload = {}; }
  try { preview = JSON.parse(row.preview_json || "{}"); } catch (e) { preview = {}; }
  return { ok: true, row, payload, preview };
}

async function confirmPendingAction(user, id, options = {}) {
  const claim = await claimPendingAction(user, id);
  if (!claim.ok) return claim;
  const payload = claim.payload;
  const preview = claim.preview;
  const db = databaseManager.getDatabase();

  if (payload.action === "delete") {
    const expect = String(payload.name || "").trim();
    const input = String(options.confirmName || "").trim();
    if (input !== expect) {
      return { ok: false, code: "CONFIRM_NAME_MISMATCH", status: 400, message: "请输入完整药名「" + expect + "」确认删除" };
    }
  }

  const claimed = await sqliteRun(
    db,
    `UPDATE ${PENDING_TABLE} SET status = 'confirmed', confirmed_at = datetime('now') WHERE id = ? AND status = 'pending'`,
    [id]
  );
  if (claimed.changes !== 1) {
    return { ok: false, code: "NOT_PENDING", status: 409, message: "该操作已在处理中或已失效" };
  }

  // 素材导入（视频/图片）
  if (payload.action === "media") {
    const mediaResult = await adminMediaService.importMedia(payload);
    if (!mediaResult.ok) {
      await sqliteRun(db, `UPDATE ${PENDING_TABLE} SET status = 'failed' WHERE id = ?`, [id]);
      return { ok: false, code: "MEDIA_IMPORT_FAILED", status: 409, message: mediaResult.message };
    }
    await adminMediaService.markAttachmentUsed(payload.attachmentId);
    clearRouteCache();
    const auditId = await recordAudit({
      user,
      action: "media",
      herbName: payload.herbName,
      before: mediaResult.before,
      after: mediaResult.after,
      sources: [],
      summary: preview.summary || ""
    });
    return {
      ok: true,
      auditId,
      action: "media",
      herbName: payload.herbName,
      message: "已为药材【" + payload.herbName + "】导入" + (payload.kind === "video" ? "视频" : "图片") + "素材：" + mediaResult.targetFile + "。"
    };
  }

  let result;
  if (payload.action === "add") result = await createHerb(payload.herb);
  else if (payload.action === "update") result = await updateHerb(payload.oldName, payload.after);
  else if (payload.action === "delete") result = await deleteHerb(payload.name);
  else result = { ok: false, message: "不支持的操作类型" };

  if (!result.ok) {
    await sqliteRun(db, `UPDATE ${PENDING_TABLE} SET status = 'failed' WHERE id = ?`, [id]);
    return { ok: false, code: result.code || "EXEC_FAILED", status: 409, message: result.message };
  }

  const herbName = payload.action === "delete" ? payload.name
    : (result.name || (payload.herb && payload.herb.name) || (payload.after && payload.after.name) || payload.name);
  const auditId = await recordAudit({
    user,
    action: payload.action,
    herbName,
    before: payload.before || null,
    after: payload.action === "delete" ? null : (result.snapshot || payload.after || payload.herb || null),
    sources: payload.sources || [],
    summary: preview.summary || ""
  });

  const messages = {
    add: "已新增药材【" + herbName + "】，Neo4j 与 SQLite 已同步。",
    update: "已更新药材【" + herbName + "】，Neo4j 与 SQLite 已同步。",
    delete: "已删除药材【" + herbName + "】，Neo4j 与 SQLite 已同步。"
  };
  return {
    ok: true,
    auditId,
    action: payload.action,
    herbName,
    message: messages[payload.action] || "操作已完成",
    sqliteSynced: result.sqliteSynced,
    sqliteDeleted: result.sqliteDeleted
  };
}

async function cancelPendingAction(user, id) {
  await ensureAdminTables();
  const db = databaseManager.getDatabase();
  const row = await sqliteGet(db, `SELECT * FROM ${PENDING_TABLE} WHERE id = ?`, [id]);
  if (!row) return { ok: false, code: "NOT_FOUND", status: 404, message: "待确认操作不存在" };
  const operatorId = String((user && (user.userId || user.id)) || "");
  if (String(row.operator_id) !== operatorId) return { ok: false, code: "FORBIDDEN", status: 403, message: "无权操作他人的待确认草稿" };
  if (row.status !== "pending") return { ok: true, already: true, status: row.status, message: "该操作已处理，无需重复取消" };
  await sqliteRun(db, `UPDATE ${PENDING_TABLE} SET status = 'cancelled' WHERE id = ?`, [id]);
  return { ok: true, message: "已取消该操作" };
}

// =============================================
// 审计日志与撤销
// =============================================
async function recordAudit(entry) {
  await ensureAdminTables();
  const db = databaseManager.getDatabase();
  const user = entry.user || {};
  const result = await sqliteRun(
    db,
    `INSERT INTO ${AUDIT_TABLE} (operator_id, operator_name, action, herb_name, before_json, after_json, sources_json, summary, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'applied', datetime('now'))`,
    [
      String(user.userId || user.id || ""),
      String(user.username || ""),
      entry.action,
      entry.herbName,
      entry.before ? JSON.stringify(entry.before) : null,
      entry.after ? JSON.stringify(entry.after) : null,
      entry.sources ? JSON.stringify(entry.sources) : null,
      entry.summary || ""
    ]
  );
  return result.lastID;
}

async function listChanges(limit = 10) {
  await ensureAdminTables();
  const db = databaseManager.getDatabase();
  const lim = Math.min(Math.max(Number(limit) || 10, 1), 30);
  const rows = await sqliteAll(
    db,
    `SELECT id, operator_name, action, herb_name, summary, status, created_at, undone_at FROM ${AUDIT_TABLE} ORDER BY id DESC LIMIT ?`,
    [lim]
  );
  return rows.map((r) => ({
    id: r.id,
    operatorName: r.operator_name || "",
    action: r.action,
    herbName: r.herb_name,
    summary: r.summary || "",
    status: r.status,
    createdAt: r.created_at,
    undoneAt: r.undone_at,
    canUndo: r.status === "applied"
  }));
}

const ACTION_LABELS = { add: "新增", update: "修改", delete: "删除", media: "素材" };

async function undoChange(user, logId) {
  await ensureAdminTables();
  const db = databaseManager.getDatabase();
  const operatorId = String((user && (user.userId || user.id)) || "");
  let row = null;
  if (logId) {
    row = await sqliteGet(db, `SELECT * FROM ${AUDIT_TABLE} WHERE id = ?`, [logId]);
  } else {
    row = await sqliteGet(
      db,
      `SELECT * FROM ${AUDIT_TABLE} WHERE status = 'applied' AND operator_id = ? ORDER BY id DESC LIMIT 1`,
      [operatorId]
    );
  }
  if (!row) return { ok: false, message: logId ? "未找到对应的修改记录" : "没有可撤销的修改记录" };
  if (row.status !== "applied") return { ok: false, message: "该记录已撤销或不可撤销" };

  let before = null; let after = null;
  try { before = row.before_json ? JSON.parse(row.before_json) : null; } catch (e) { before = null; }
  try { after = row.after_json ? JSON.parse(row.after_json) : null; } catch (e) { after = null; }

  let result;
  if (row.action === "add") {
    const target = (after && after.name) || row.herb_name;
    result = await deleteHerb(target);
  } else if (row.action === "update") {
    if (!before) return { ok: false, message: "缺少修改前快照，无法撤销" };
    const currentName = (after && after.name) || row.herb_name;
    result = await updateHerb(currentName, before);
  } else if (row.action === "delete") {
    if (!before) return { ok: false, message: "缺少删除前快照，无法恢复" };
    result = await createHerb(before);
  } else if (row.action === "media") {
    result = await adminMediaService.undoMedia(before, after);
    if (result.ok) clearRouteCache();
  } else {
    return { ok: false, message: "不支持撤销该类型操作" };
  }

  if (!result.ok) return { ok: false, message: "撤销失败：" + result.message };

  await sqliteRun(db, `UPDATE ${AUDIT_TABLE} SET status = 'undone', undone_at = datetime('now') WHERE id = ?`, [row.id]);
  return {
    ok: true,
    logId: row.id,
    action: row.action,
    herbName: row.herb_name,
    message: "已撤销「" + row.herb_name + "」的" + (ACTION_LABELS[row.action] || row.action) + "操作"
  };
}

module.exports = {
  normalizeHerbPayload,
  applyHerbChanges,
  getDropdownValues,
  findHerbs,
  getHerbDetail,
  getFormulaReferences,
  getHerbMediaInfo,
  syncHerbFromNeo4j,
  createHerb,
  updateHerb,
  deleteHerb,
  createPendingAction,
  claimPendingAction,
  confirmPendingAction,
  cancelPendingAction,
  recordAudit,
  listChanges,
  undoChange
};