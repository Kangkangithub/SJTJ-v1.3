/**
 * 管理后台统计图表公共模块（AI 助手图表卡片 + 随机看板共用）
 * - 懒加载 ECharts（js/vendor/echarts.min.js）
 * - 渲染图表卡片：stats KPI / bar / pie / line / radar / table
 * - 导出 CSV、导出 PNG
 */
(function () {
  "use strict";

  var instances = [];
  var loadPromise = null;
  var PALETTE = ["#2f7651", "#557b79", "#7fb7b0", "#c67517", "#14766f", "#6b8e7d", "#9bb7a8", "#a83d30", "#4b7f52", "#7a9e9f"];

  function ensureEcharts() {
    if (window.echarts) return Promise.resolve(window.echarts);
    if (loadPromise) return loadPromise;
    loadPromise = new Promise(function (resolve, reject) {
      var script = document.createElement("script");
      script.src = "js/vendor/echarts.min.js";
      script.async = true;
      script.onload = function () { resolve(window.echarts); };
      script.onerror = function () { reject(new Error("图表库加载失败")); };
      document.head.appendChild(script);
    });
    return loadPromise;
  }

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function buildOption(chart) {
    var type = chart.type || "bar";
    if (type === "pie") {
      var pieData = (chart.series && chart.series[0] && chart.series[0].data) || [];
      return {
        color: PALETTE,
        tooltip: { trigger: "item", formatter: "{b}：{c}" + (chart.unit || "") + "（{d}%）" },
        legend: { type: "scroll", bottom: 0, textStyle: { color: "#4c5d57", fontSize: 11 }, itemWidth: 10, itemHeight: 10, itemGap: 10 },
        series: [{
          type: "pie",
          radius: ["40%", "66%"],
          center: ["50%", "42%"],
          avoidLabelOverlap: true,
          itemStyle: { borderColor: "#ffffff", borderWidth: 2, borderRadius: 4 },
          label: { color: "#33443d", fontSize: 11, formatter: "{b}\n{c}" },
          labelLine: { length: 8, length2: 8 },
          data: pieData
        }]
      };
    }
    if (type === "line") {
      return {
        color: PALETTE,
        tooltip: { trigger: "axis" },
        grid: { left: 12, right: 16, top: 16, bottom: 8, containLabel: true },
        xAxis: { type: "category", boundaryGap: false, data: chart.categories || [], axisLabel: { color: "#4c5d57", fontSize: 11 }, axisTick: { show: false } },
        yAxis: { type: "value", splitLine: { lineStyle: { color: "rgba(22,36,29,.08)" } }, axisLabel: { color: "#627069", fontSize: 11 } },
        series: (chart.series || []).map(function (s) {
          return { name: s.name || "数量", type: "line", smooth: true, symbolSize: 6, areaStyle: { opacity: 0.12 }, data: s.data || [] };
        })
      };
    }
    if (type === "radar") {
      var cats = chart.categories || [];
      var rdata = (chart.series || []).map(function (s) {
        return { name: s.name || "数量", value: s.data || [] };
      });
      return {
        color: PALETTE,
        tooltip: {},
        radar: { indicator: cats.map(function (c) { return { name: c, max: chart.max || null }; }), splitLine: { lineStyle: { color: "rgba(22,36,29,.12)" } }, splitArea: { areaStyle: { color: ["rgba(249,251,247,.6)", "rgba(237,243,237,.5)"] } }, axisName: { color: "#4c5d57", fontSize: 11 } },
        series: [{ type: "radar", data: rdata }]
      };
    }
    // default: bar
    var categories = chart.categories || [];
    var rotate = categories.length > 6 ? 32 : 0;
    var series = (chart.series || []).map(function (s, idx) {
      return {
        name: s.name || "数量",
        type: "bar",
        barMaxWidth: 26,
        itemStyle: { borderRadius: [6, 6, 0, 0], color: PALETTE[idx % PALETTE.length] },
        data: s.data || []
      };
    });
    return {
      color: PALETTE,
      tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, valueFormatter: function (v) { return v + (chart.unit || ""); } },
      grid: { left: 12, right: 16, top: 16, bottom: 8, containLabel: true },
      xAxis: {
        type: "category",
        data: categories,
        axisLabel: { color: "#4c5d57", fontSize: 11, interval: 0, rotate: rotate },
        axisLine: { lineStyle: { color: "rgba(22,36,29,.18)" } },
        axisTick: { show: false }
      },
      yAxis: {
        type: "value",
        splitLine: { lineStyle: { color: "rgba(22,36,29,.08)" } },
        axisLabel: { color: "#627069", fontSize: 11 }
      },
      series: series
    };
  }

  function renderChart(container, chart) {
    return ensureEcharts().then(function (echarts) {
      if (!container || !container.isConnected) return null;
      var inst = echarts.init(container, null, { renderer: "canvas" });
      inst.setOption(buildOption(chart));
      instances.push({ inst: inst, el: container });
      return inst;
    }).catch(function (err) {
      if (container) {
        container.innerHTML = '<div class="admin-chart-fallback">图表加载失败，可展开下方数据表查看数据。</div>';
      }
      return null;
    });
  }

  function disposeWithin(root) {
    if (!root) return;
    instances = instances.filter(function (item) {
      if (root.contains(item.el)) {
        try { item.inst.dispose(); } catch (e) { /* ignore */ }
        return false;
      }
      return true;
    });
  }

  function disposeAll() {
    instances.forEach(function (item) { try { item.inst.dispose(); } catch (e) {} });
    instances = [];
  }

  function resizeAll() {
    instances.forEach(function (item) {
      try { if (item.el && item.el.isConnected) item.inst.resize(); } catch (e) {}
    });
  }

  window.addEventListener("resize", function () { resizeAll(); });

  // =============================================
  // CSV / PNG 导出
  // =============================================
  function csvCell(value) {
    var s = String(value == null ? "" : value);
    if (/[",\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function chartToCsv(chart) {
    var rows = [];
    if (chart.table && Array.isArray(chart.table.columns) && Array.isArray(chart.table.rows)) {
      rows.push(chart.table.columns);
      chart.table.rows.forEach(function (r) { rows.push(r); });
    } else if (chart.type === "pie") {
      rows.push(["名称", "数量"]);
      ((chart.series && chart.series[0] && chart.series[0].data) || []).forEach(function (d) { rows.push([d.name, d.value]); });
    } else if (Array.isArray(chart.categories)) {
      var cols = ["名称"].concat((chart.series || []).map(function (s, i) { return s.name || "数量" + (i + 1); }));
      rows.push(cols);
      chart.categories.forEach(function (c, i) {
        rows.push([c].concat((chart.series || []).map(function (s) { return (s.data || [])[i]; })));
      });
    } else if (Array.isArray(chart.stats)) {
      rows.push(["指标", "数值"]);
      chart.stats.forEach(function (s) { rows.push([s.label, String(s.value) + (s.unit || "")]); });
    }
    return "\uFEFF" + rows.map(function (r) { return r.map(csvCell).join(","); }).join("\r\n");
  }

  function downloadBlob(filename, blob) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
  }

  function safeFileName(title) {
    return String(title || "统计图表").replace(/[\\/:*?"<>|]+/g, "-").slice(0, 40);
  }

  function exportCsv(chart) {
    var csv = chartToCsv(chart || {});
    downloadBlob(safeFileName(chart && chart.title) + ".csv", new Blob([csv], { type: "text/csv;charset=utf-8;" }));
  }

  function exportPng(container, chart) {
    if (!window.echarts || !container) return;
    var inst = window.echarts.getInstanceByDom(container);
    if (!inst) return;
    try {
      var url = inst.getDataURL({ type: "png", pixelRatio: 2, backgroundColor: "#ffffff" });
      var byteString = atob(url.split(",")[1]);
      var arr = new Uint8Array(byteString.length);
      for (var i = 0; i < byteString.length; i++) arr[i] = byteString.charCodeAt(i);
      downloadBlob(safeFileName(chart && chart.title) + ".png", new Blob([arr], { type: "image/png" }));
    } catch (e) { /* ignore */ }
  }

  // =============================================
  // 图表卡片 DOM
  // =============================================
  function tableHtml(table) {
    if (!table || !Array.isArray(table.columns) || !Array.isArray(table.rows) || !table.rows.length) return "";
    var head = table.columns.map(function (c) { return "<th>" + esc(c) + "</th>"; }).join("");
    var body = table.rows.map(function (row) {
      return "<tr>" + row.map(function (cell) { return "<td>" + esc(cell) + "</td>"; }).join("") + "</tr>";
    }).join("");
    return '<table class="admin-chart-table-el"><thead><tr>' + head + "</tr></thead><tbody>" + body + "</tbody></table>";
  }

  function createChartCard(chart) {
    if (!chart || typeof chart !== "object") return document.createElement("div");
    var type = chart.type || "bar";
    var card = document.createElement("div");
    card.className = "admin-agent-chart-card";
    card.setAttribute("data-chart-type", type);

    var head = document.createElement("div");
    head.className = "admin-agent-chart-head";
    var titleWrap = document.createElement("div");
    titleWrap.className = "admin-agent-chart-title-wrap";
    titleWrap.innerHTML = '<div class="admin-agent-chart-title">' + esc(chart.title || "统计图表") + '</div>' +
      (chart.subtitle ? '<div class="admin-agent-chart-subtitle">' + esc(chart.subtitle) + "</div>" : "");
    head.appendChild(titleWrap);

    var actions = document.createElement("div");
    actions.className = "admin-agent-chart-actions";
    var csvBtn = document.createElement("button");
    csvBtn.type = "button";
    csvBtn.className = "admin-chart-btn";
    csvBtn.textContent = "导出 CSV";
    csvBtn.addEventListener("click", function () { exportCsv(chart); });
    actions.appendChild(csvBtn);
    head.appendChild(actions);
    card.appendChild(head);

    var bodyEl = document.createElement("div");
    bodyEl.className = "admin-agent-chart-body";
    card.appendChild(bodyEl);

    var canvasEl = null;
    if (type === "stats" && Array.isArray(chart.stats)) {
      var grid = document.createElement("div");
      grid.className = "admin-chart-stats";
      grid.innerHTML = chart.stats.map(function (s) {
        return '<div class="admin-chart-stat-tile"><span class="stat-label">' + esc(s.label || "") + '</span><span class="stat-value">' + esc(s.value) + (s.unit ? '<small>' + esc(s.unit) + "</small>" : "") + "</span></div>";
      }).join("");
      bodyEl.appendChild(grid);
    } else {
      canvasEl = document.createElement("div");
      canvasEl.className = "admin-chart-canvas";
      bodyEl.appendChild(canvasEl);
      renderChart(canvasEl, chart);
      var pngBtn = document.createElement("button");
      pngBtn.type = "button";
      pngBtn.className = "admin-chart-btn";
      pngBtn.textContent = "保存图片";
      pngBtn.addEventListener("click", function () { exportPng(canvasEl, chart); });
      actions.appendChild(pngBtn);
    }

    // 数据表（stats 类型若表格只是重复 KPI 则省略）
    var showTable = chart.table && Array.isArray(chart.table.rows) && chart.table.rows.length;
    if (type === "stats" && showTable) {
      var cols = chart.table.columns || [];
      var dup = cols.length <= 2 && chart.stats && chart.table.rows.length === chart.stats.length;
      if (dup) showTable = false;
    }
    if (showTable) {
      var details = document.createElement("details");
      details.className = "admin-agent-chart-table";
      details.innerHTML = "<summary>查看数据表（" + chart.table.rows.length + " 行）</summary>" + tableHtml(chart.table);
      card.appendChild(details);
    }
    return card;
  }

  window.AdminCharts = {
    ensureEcharts: ensureEcharts,
    renderChart: renderChart,
    createChartCard: createChartCard,
    disposeWithin: disposeWithin,
    disposeAll: disposeAll,
    resizeAll: resizeAll,
    exportCsv: exportCsv,
    exportPng: exportPng,
    chartToCsv: chartToCsv
  };
})();