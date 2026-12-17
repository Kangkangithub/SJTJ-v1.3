/**
 * 药材知识图谱路由（Neo4j AuraDB 版）
 * @migration SQLite -> Neo4j AuraDB (neo4j-driver + Cypher)
 */
const express = require("express");
const neo4jManager = require("../config/neo4j-simple");
const databaseManager = require("../config/database-simple");
const router = express.Router();

const cache = new Map();
const pendingBuilds = new Map();
const CACHE_TTL = 30 * 60 * 1000;

function getCached(key) {
  const item = cache.get(key);
  if (!item) return null;
  if (Date.now() > item.expires) { cache.delete(key); return null; }
  return item.value;
}

function setCache(key, value, ttl = CACHE_TTL) {
  cache.set(key, { value, expires: Date.now() + ttl });
}

function getGraphCacheKey(commonOnly) {
  return commonOnly ? 'graph-data-common' : 'graph-data';
}

// 辅助：将 Neo4j Integer 转为 JS number
function toNumber(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === "number") return val;
  if (typeof val === "string") { const n = parseInt(val, 10); return isNaN(n) ? null : n; }
  if (typeof val.toNumber === "function") return val.toNumber();
  return Number(val);
}

function sqliteAll(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

function withTimeout(promise, ms, label) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label + ' timed out after ' + ms + 'ms')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

// 本地 SQLite 兜底：Neo4j 慢/断网时，知识图谱仍可用手机本地库展示
async function buildGraphDataFromSqlite(commonOnly = false) {
  const db = databaseManager.getDatabase();
  const herbFilter = commonOnly ? 'WHERE COALESCE(h.is_common, 0) = 1' : '';
  const [
    herbs, categories, regions, sources, properties, meridians, efficacies,
    herbProperties, herbMeridians, herbEfficacies, formulas, formulaHerbs, compatibilities
  ] = await Promise.all([
    sqliteAll(db, `SELECT h.id, h.name, h.pinyin, h.description, h.category_id, h.region_id, h.source_id,
      c.name AS category_name, r.name AS region_name
      FROM herbs h
      LEFT JOIN herb_categories c ON c.id = h.category_id
      LEFT JOIN herb_regions r ON r.id = h.region_id
      ${herbFilter} ORDER BY h.id`),
    sqliteAll(db, 'SELECT id, name, description FROM herb_categories ORDER BY id'),
    sqliteAll(db, 'SELECT id, name, description FROM herb_regions ORDER BY id'),
    sqliteAll(db, 'SELECT id, name, description FROM herb_sources ORDER BY id'),
    sqliteAll(db, 'SELECT id, name, type, description FROM properties ORDER BY id'),
    sqliteAll(db, 'SELECT id, name, description FROM meridians ORDER BY id'),
    sqliteAll(db, 'SELECT id, name, description FROM efficacies ORDER BY id'),
    sqliteAll(db, 'SELECT herb_id, property_id FROM herb_properties'),
    sqliteAll(db, 'SELECT herb_id, meridian_id FROM herb_meridians'),
    sqliteAll(db, 'SELECT herb_id, efficacy_id FROM herb_efficacies'),
    sqliteAll(db, 'SELECT id, name, description FROM formulas ORDER BY id'),
    sqliteAll(db, 'SELECT formula_id, herb_id, dosage, role FROM formula_herbs'),
    sqliteAll(db, 'SELECT herb1_id, herb2_id, relation_type FROM compatibility_rules')
  ]);

  const nodes = [];
  const links = [];
  const nodeIds = new Set();
  const herbIds = new Set(herbs.map((h) => Number(h.id)));
  const addNode = (node) => {
    if (!node.id || nodeIds.has(node.id)) return;
    nodeIds.add(node.id);
    nodes.push(node);
  };
  const addLink = (source, target, type, extra) => {
    if (!source || !target) return;
    links.push(Object.assign({ source, target, type }, extra || {}));
  };

  herbs.forEach((h) => addNode({
    id: 'herb_' + h.id,
    labels: ['Herb'],
    properties: {
      name: h.name || '', pinyin: h.pinyin || '', description: h.description || '',
      category: h.category_name || '', region: h.region_name || ''
    }
  }));
  categories.forEach((c) => addNode({ id: 'category_' + c.id, labels: ['Category'], properties: { name: c.name || '', description: c.description || '' } }));
  regions.forEach((r) => addNode({ id: 'region_' + r.id, labels: ['Region'], properties: { name: r.name || '', description: r.description || '' } }));
  sources.forEach((src) => addNode({ id: 'source_' + src.id, labels: ['Source'], properties: { name: src.name || '', description: src.description || '' } }));
  properties.forEach((p) => addNode({ id: 'property_' + p.id, labels: ['Property'], properties: { name: p.name || '', type: p.type || '', description: p.description || '' } }));
  meridians.forEach((m) => addNode({ id: 'meridian_' + m.id, labels: ['Meridian'], properties: { name: m.name || '', description: m.description || '' } }));
  efficacies.forEach((e) => addNode({ id: 'efficacy_' + e.id, labels: ['Efficacy'], properties: { name: e.name || '', description: e.description || '' } }));
  formulas.forEach((f) => addNode({ id: 'formula_' + f.id, labels: ['Formula'], properties: { name: f.name || '', description: f.description || '' } }));

  herbs.forEach((h) => {
    const hid = 'herb_' + h.id;
    if (h.category_id) addLink(hid, 'category_' + h.category_id, 'BELONGS_TO_CATEGORY');
    if (h.region_id) addLink(hid, 'region_' + h.region_id, 'FROM_REGION');
    if (h.source_id) addLink(hid, 'source_' + h.source_id, 'FROM_SOURCE');
  });
  herbProperties.forEach((r) => {
    if (herbIds.has(Number(r.herb_id))) addLink('herb_' + r.herb_id, 'property_' + r.property_id, 'HAS_PROPERTY');
  });
  herbMeridians.forEach((r) => {
    if (herbIds.has(Number(r.herb_id))) addLink('herb_' + r.herb_id, 'meridian_' + r.meridian_id, 'MERIDIAN_AFFINITY');
  });
  herbEfficacies.forEach((r) => {
    if (herbIds.has(Number(r.herb_id))) addLink('herb_' + r.herb_id, 'efficacy_' + r.efficacy_id, 'HAS_EFFICACY');
  });
  compatibilities.forEach((r) => {
    if (herbIds.has(Number(r.herb1_id)) && herbIds.has(Number(r.herb2_id))) {
      addLink('herb_' + r.herb1_id, 'herb_' + r.herb2_id, r.relation_type || 'COMPATIBILITY');
    }
  });
  formulaHerbs.forEach((r) => {
    if (herbIds.has(Number(r.herb_id))) {
      addLink('formula_' + r.formula_id, 'herb_' + r.herb_id, 'CONTAINS_HERB', {
        properties: { dosage: r.dosage || '', role: r.role || '' }
      });
    }
  });

  return { nodes, links };
}

async function buildRegionDistributionFromSqlite() {
  const db = databaseManager.getDatabase();
  const rows = await sqliteAll(db, `SELECT r.id, r.name, r.description, COUNT(h.id) AS herb_count
    FROM herb_regions r
    LEFT JOIN herbs h ON h.region_id = r.id
    GROUP BY r.id, r.name, r.description
    ORDER BY herb_count DESC, r.name`);
  const regions = rows.map((r) => ({
    id: Number(r.id),
    name: r.name || '',
    description: r.description || '',
    herb_count: Number(r.herb_count) || 0
  }));
  return {
    regions,
    statistics: {
      totalRegions: regions.length,
      totalHerbs: regions.reduce((sum, r) => sum + r.herb_count, 0)
    }
  };
}

// ==================== 知识图谱图数据 ====================
async function buildGraphData(commonOnly) {
    const session = neo4jManager.getSession();
    const nodes = [];
    const links = [];
    const nodeIdMap = new Map();

    try {
      // ---------- 1. 药材节点 ----------
      const herbCypher = commonOnly
        ? "MATCH (h:Herb {is_common: 1}) OPTIONAL MATCH (h)-[:BELONGS_TO_CATEGORY]->(c:Category) OPTIONAL MATCH (h)-[:FROM_REGION]->(r:Region) RETURN h, c.name AS category_name, r.name AS region_name"
        : "MATCH (h:Herb) OPTIONAL MATCH (h)-[:BELONGS_TO_CATEGORY]->(c:Category) OPTIONAL MATCH (h)-[:FROM_REGION]->(r:Region) RETURN h, c.name AS category_name, r.name AS region_name";

      const herbResult = await session.run(herbCypher);
      herbResult.records.forEach(record => {
        const node = record.get('h');
        const nodeId = 'herb_' + node.identity.toString();
        if (!nodeIdMap.has(nodeId)) {
          nodeIdMap.set(nodeId, true);
          nodes.push({
            id: nodeId, labels: ['Herb'],
            properties: {
              name: node.properties.name,
              pinyin: node.properties.pinyin || '',
              description: node.properties.description || '',
              category: record.get('category_name') || '',
              region: record.get('region_name') || ''
            }
          });
        }
      });

      // ---------- 2. 分类节点 ----------
      const catResult = await session.run("MATCH (c:Category) RETURN c ORDER BY c.name");
      catResult.records.forEach(record => {
        const node = record.get('c');
        const nodeId = 'category_' + node.identity.toString();
        if (!nodeIdMap.has(nodeId)) {
          nodeIdMap.set(nodeId, true);
          nodes.push({ id: nodeId, labels: ['Category'], properties: { name: node.properties.name, description: node.properties.description || '' } });
        }
      });

      // ---------- 3. 产地节点 ----------
      const regResult = await session.run("MATCH (r:Region) RETURN r ORDER BY r.name");
      regResult.records.forEach(record => {
        const node = record.get('r');
        const nodeId = 'region_' + node.identity.toString();
        if (!nodeIdMap.has(nodeId)) {
          nodeIdMap.set(nodeId, true);
          nodes.push({ id: nodeId, labels: ['Region'], properties: { name: node.properties.name, description: node.properties.description || '' } });
        }
      });

      // ---------- 4. 来源节点 ----------
      try {
        const srcResult = await session.run("MATCH (s:Source) RETURN s ORDER BY s.name");
        srcResult.records.forEach(record => {
          const node = record.get('s');
          const nodeId = 'source_' + node.identity.toString();
          if (!nodeIdMap.has(nodeId)) {
            nodeIdMap.set(nodeId, true);
            nodes.push({ id: nodeId, labels: ['Source'], properties: { name: node.properties.name } });
          }
        });
      } catch (e) {}

      // ---------- 5. 性味节点 ----------
      const propResult = await session.run("MATCH (p:Property) RETURN p ORDER BY p.name");
      propResult.records.forEach(record => {
        const node = record.get('p');
        const nodeId = 'property_' + node.identity.toString();
        if (!nodeIdMap.has(nodeId)) {
          nodeIdMap.set(nodeId, true);
          nodes.push({ id: nodeId, labels: ['Property'], properties: { name: node.properties.name, type: node.properties.type || '' } });
        }
      });

      // ---------- 6. 归经节点 ----------
      const merResult = await session.run("MATCH (m:Meridian) RETURN m ORDER BY m.name");
      merResult.records.forEach(record => {
        const node = record.get('m');
        const nodeId = 'meridian_' + node.identity.toString();
        if (!nodeIdMap.has(nodeId)) {
          nodeIdMap.set(nodeId, true);
          nodes.push({ id: nodeId, labels: ['Meridian'], properties: { name: node.properties.name } });
        }
      });

      // ---------- 7. 功效节点 ----------
      const effResult = await session.run("MATCH (e:Efficacy) RETURN e ORDER BY e.name");
      effResult.records.forEach(record => {
        const node = record.get('e');
        const nodeId = 'efficacy_' + node.identity.toString();
        if (!nodeIdMap.has(nodeId)) {
          nodeIdMap.set(nodeId, true);
          nodes.push({ id: nodeId, labels: ['Efficacy'], properties: { name: node.properties.name } });
        }
      });

      // ========== 关系边 ==========
      // Herb -> Category
      const hcRes = await session.run(
        "MATCH (h:Herb)-[:BELONGS_TO_CATEGORY]->(c:Category) RETURN h, c"
      );
      hcRes.records.forEach(r => {
        const h = r.get('h'); const c = r.get('c');
        links.push({ source: 'herb_' + h.identity.toString(), target: 'category_' + c.identity.toString(), type: 'BELONGS_TO_CATEGORY' });
      });

      // Herb -> Region
      const hrRes = await session.run(
        "MATCH (h:Herb)-[:FROM_REGION]->(r:Region) RETURN h, r"
      );
      hrRes.records.forEach(r => {
        const h = r.get('h'); const rg = r.get('r');
        links.push({ source: 'herb_' + h.identity.toString(), target: 'region_' + rg.identity.toString(), type: 'FROM_REGION' });
      });

      // Herb -> Property
      const hpRes = await session.run(
        "MATCH (h:Herb)-[:HAS_PROPERTY]->(p:Property) RETURN h, p"
      );
      hpRes.records.forEach(r => {
        const h = r.get('h'); const p = r.get('p');
        links.push({ source: 'herb_' + h.identity.toString(), target: 'property_' + p.identity.toString(), type: 'HAS_PROPERTY' });
      });

      // Herb -> Meridian
      const hmRes = await session.run(
        "MATCH (h:Herb)-[:MERIDIAN_AFFINITY]->(m:Meridian) RETURN h, m"
      );
      hmRes.records.forEach(r => {
        const h = r.get('h'); const m = r.get('m');
        links.push({ source: 'herb_' + h.identity.toString(), target: 'meridian_' + m.identity.toString(), type: 'MERIDIAN_AFFINITY' });
      });

      // Herb -> Efficacy
      const heRes = await session.run(
        "MATCH (h:Herb)-[:HAS_EFFICACY]->(e:Efficacy) RETURN h, e"
      );
      heRes.records.forEach(r => {
        const h = r.get('h'); const e = r.get('e');
        links.push({ source: 'herb_' + h.identity.toString(), target: 'efficacy_' + e.identity.toString(), type: 'HAS_EFFICACY' });
      });

      // Compatibility (Herb-Herb)
      try {
        const compRes = await session.run(
          "MATCH (h1:Herb)-[rel:COMPATIBILITY]->(h2:Herb) RETURN h1, h2, rel"
        );
        compRes.records.forEach(r => {
          const h1 = r.get('h1'); const h2 = r.get('h2'); const rel = r.get('rel');
          links.push({ source: 'herb_' + h1.identity.toString(), target: 'herb_' + h2.identity.toString(), type: rel.properties.relation_type || 'COMPATIBILITY' });
        });
      } catch (e) {}

      // Formula -> Herb
      try {
        const fhRes = await session.run(
          "MATCH (f:Formula)-[rel:CONTAINS_HERB]->(h:Herb) RETURN f, h, rel"
        );
        fhRes.records.forEach(r => {
          const f = r.get('f'); const h = r.get('h'); const rel = r.get('rel');
          links.push({
            source: 'formula_' + f.identity.toString(), target: 'herb_' + h.identity.toString(), type: 'CONTAINS_HERB',
            properties: { dosage: rel.properties.dosage || '', role: rel.properties.role || '' }
          });
        });
        // 添加 Formula 节点
        const fNodesRes = await session.run("MATCH (f:Formula) RETURN f");
        fNodesRes.records.forEach(record => {
          const node = record.get('f');
          const nodeId = 'formula_' + node.identity.toString();
          if (!nodeIdMap.has(nodeId)) {
            nodeIdMap.set(nodeId, true);
            nodes.push({ id: nodeId, labels: ['Formula'], properties: { name: node.properties.name, description: node.properties.description || '' } });
          }
        });
      } catch (e) {}
      return { nodes, links };
    } finally {
      await session.close();
    }
}

async function getGraphData(commonOnly = false) {
  const cacheKey = getGraphCacheKey(commonOnly);
  const cached = getCached(cacheKey);
  if (cached) return { data: cached, cached: true };

  if (!pendingBuilds.has(cacheKey)) {
    pendingBuilds.set(cacheKey, buildGraphData(commonOnly)
      .then((data) => {
        setCache(cacheKey, data);
        return data;
      })
      .finally(() => pendingBuilds.delete(cacheKey)));
  }

  const data = await pendingBuilds.get(cacheKey);
  return { data, cached: false };
}

async function warmupGraphCache(options = {}) {
  const commonOnly = options.commonOnly !== false;
  return getGraphData(commonOnly);
}

router.get('/graph-data', async (req, res) => {
  const commonOnly = req.query.common === '1';
  try {
    const result = await withTimeout(getGraphData(commonOnly), 25000, 'Neo4j graph-data');
    return res.json({ success: true, data: result.data, cached: result.cached, source: 'neo4j' });
  } catch (error) {
    console.error('[knowledge-graph] graph-data Neo4j 失败，切换 SQLite 兜底:', error && error.message ? error.message : error);
    try {
      const data = await buildGraphDataFromSqlite(commonOnly);
      return res.json({ success: true, data, cached: false, source: 'sqlite' });
    } catch (fallbackError) {
      console.error('[knowledge-graph] graph-data SQLite 兜底失败:', fallbackError);
      return res.status(500).json({ success: false, message: '知识图谱加载失败，请稍后重试' });
    }
  }
});

// ==================== 药材详情（Neo4j 版） ====================
router.get('/herb-details/:name', async (req, res) => {
  try {
    const herbName = decodeURIComponent(req.params.name);
    const session = neo4jManager.getSession();
    try {
      const result = await session.run(
        "MATCH (h:Herb {name: $name}) OPTIONAL MATCH (h)-[:BELONGS_TO_CATEGORY]->(c:Category) OPTIONAL MATCH (h)-[:FROM_REGION]->(r:Region) RETURN h, c.name AS category_name, r.name AS region_name",
        { name: herbName }
      );

      if (result.records.length === 0) {
        return res.status(404).json({ success: false, message: '药材不存在' });
      }

      const record = result.records[0];
      const herb = record.get('h');
      const basicInfo = {
        id: herb.identity.toString(),
        name: herb.properties.name,
        pinyin: herb.properties.pinyin || '',
        latin_name: herb.properties.latin_name || '',
        alias: herb.properties.alias || '',
        description: herb.properties.description || '',
        efficacy: herb.properties.efficacy || '',
        usage_dosage: herb.properties.usage_dosage || '',
        caution: herb.properties.caution || '',
        is_common: herb.properties.is_common || 0,
        category_name: record.get('category_name') || '',
        region_name: record.get('region_name') || ''
      };

      // 性味
      const pRes = await session.run(
        "MATCH (h:Herb {name: $name})-[:HAS_PROPERTY]->(p:Property) RETURN p.name AS name, p.type AS type",
        { name: herbName }
      );
      const properties = pRes.records.map(r => ({ name: r.get('name'), type: r.get('type') }));

      // 归经
      const mRes = await session.run(
        "MATCH (h:Herb {name: $name})-[:MERIDIAN_AFFINITY]->(m:Meridian) RETURN m.name AS name, m.abbreviation AS abbreviation",
        { name: herbName }
      );
      const meridians = mRes.records.map(r => ({ name: r.get('name'), abbreviation: r.get('abbreviation') }));

      // 功效
      const eRes = await session.run(
        "MATCH (h:Herb {name: $name})-[:HAS_EFFICACY]->(e:Efficacy) RETURN e.name AS name",
        { name: herbName }
      );
      const efficacies = eRes.records.map(r => ({ name: r.get('name') }));

      // 方剂
      let formulas = [];
      try {
        const fRes = await session.run(
          "MATCH (h:Herb {name: $name})<-[r:CONTAINS_HERB]-(f:Formula) RETURN f.name AS name, r.dosage AS dosage, r.role AS role",
          { name: herbName }
        );
        formulas = fRes.records.map(r => ({ name: r.get('name'), dosage: r.get('dosage'), role: r.get('role') }));
      } catch (e) {}

      // 配伍禁忌
      let incompatibilities = [];
      try {
        const iRes = await session.run(
          "MATCH (h1:Herb {name: $name})-[cr:COMPATIBILITY]-(h2:Herb) WHERE cr.relation_type IN ['相反','相恶'] RETURN h2.name AS herb2_name, cr.relation_type AS relation_type, cr.description AS description",
          { name: herbName }
        );
        incompatibilities = iRes.records.map(r => ({ herb2_name: r.get('herb2_name'), relation_type: r.get('relation_type'), description: r.get('description') }));
      } catch (e) {}

      res.json({ success: true, data: { basicInfo, properties, meridians, efficacies, formulas, incompatibilities } });
    } finally {
      await session.close();
    }
  } catch (error) {
    console.error('[knowledge-graph] herb-details error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// ==================== 产地分布（优化版：单次查询） ====================
router.get('/region-distribution', async (req, res) => {
  try {
    const data = await withTimeout((async () => {
      const session = neo4jManager.getSession();
      try {
        const result = await session.run(
          "MATCH (r:Region) OPTIONAL MATCH (r)<-[:FROM_REGION]-(h:Herb) RETURN r, count(h) AS herb_count ORDER BY herb_count DESC"
        );
        const regions = [];
        for (const record of result.records) {
          const r = record.get('r');
          const hCount = toNumber(record.get('herb_count'));
          const sqliteId = toNumber(r.properties.id) || r.identity.toNumber();
          regions.push({
            id: sqliteId,
            name: r.properties.name,
            description: r.properties.description || '',
            herb_count: hCount
          });
        }
        return {
          regions,
          statistics: {
            totalRegions: regions.length,
            totalHerbs: regions.reduce((sum, r) => sum + r.herb_count, 0)
          }
        };
      } finally {
        await session.close();
      }
    })(), 12000, 'Neo4j region-distribution');
    return res.json({ success: true, data, source: 'neo4j' });
  } catch (error) {
    console.error('[knowledge-graph] region-distribution Neo4j 失败，切换 SQLite 兜底:', error && error.message ? error.message : error);
    try {
      const data = await buildRegionDistributionFromSqlite();
      return res.json({ success: true, data, source: 'sqlite' });
    } catch (fallbackError) {
      console.error('[knowledge-graph] region-distribution SQLite 兜底失败:', fallbackError);
      return res.status(500).json({ success: false, message: error.message });
    }
  }
});

module.exports = router;
module.exports.warmupGraphCache = warmupGraphCache;
module.exports.CACHE_TTL = CACHE_TTL;

