/**
 * 公开统计接口（首页看板使用，只返回知识库公开统计）
 */
const express = require("express");
const router = express.Router();
const herbStatsService = require("../services/herbStatsService");

// GET /api/stats/dashboard —— 首页药材数据看板（随机 4 个 KPI + 2 张图表）
router.get("/dashboard", async (req, res) => {
  try {
    const pinned = String(req.query.pinned || "").split(",").map((x) => x.trim()).filter(Boolean);
    const data = await herbStatsService.getRandomDashboard({ pinned });
    res.json({ success: true, data });
  } catch (error) {
    console.error("[stats-public] dashboard error:", error);
    res.status(500).json({ success: false, message: "读取统计看板失败：" + error.message });
  }
});

module.exports = router;