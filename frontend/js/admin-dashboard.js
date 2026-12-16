/**
 * 管理后台 · 药材数据随机看板（可折叠）
 * - 默认折叠，页面打开后后台预取数据（避免等待）
 * - 首次展开直接渲染；「换一批」重新随机
 */
(function () {
  "use strict";

  var API_BASE = "/api";
  var state = { token: "", hasData: false, rendered: false, loadingPromise: null, loading: false };
  var els = {};

  document.addEventListener("DOMContentLoaded", init);

  function init() {
    els.card = document.getElementById("adminDashboardCard");
    if (!els.card) return;
    state.token = localStorage.getItem("authToken") || localStorage.getItem("token") || "";
    if (!state.token) return;
    els.stats = document.getElementById("adminDashboardStats");
    els.charts = document.getElementById("adminDashboardCharts");
    els.refresh = document.getElementById("adminDashboardRefresh");
    els.status = document.getElementById("adminDashboardStatus");
    els.updated = document.getElementById("adminDashboardUpdated");
    els.hint = document.getElementById("adminDashboardHint");

    if (els.refresh) els.refresh.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      refreshDashboard();
    });

    els.card.addEventListener("toggle", onToggle);

    // 默认展开时直接渲染；若默认折叠则空闲时后台预取
    if (els.card.open) {
      if (els.hint) els.hint.textContent = "收起";
      ensureRendered();
    } else {
      if (els.hint) els.hint.textContent = "展开";
      setTimeout(function () { prefetch(); }, 700);
    }
  }

  function onToggle() {
    var open = Boolean(els.card.open);
    if (els.hint) els.hint.textContent = open ? "收起" : "展开";
    if (!open) return;
    if (state.rendered) {
      if (window.AdminCharts) window.AdminCharts.resizeAll();
      return;
    }
    ensureRendered();
  }

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function pad(n) { return String(n).padStart(2, "0"); }
  function timeLabel(iso) {
    var d = iso ? new Date(iso) : new Date();
    return pad(d.getHours()) + ":" + pad(d.getMinutes());
  }

  function fetchDashboardData() {
    if (state.loadingPromise) return state.loadingPromise;
    state.loadingPromise = fetch(API_BASE + "/admin-agent/dashboard", {
      headers: { Authorization: "Bearer " + state.token }
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok || !data.success) throw new Error(data.message || "加载失败");
        state.loadingPromise = null;
        return data.data || {};
      });
    }).catch(function (error) {
      state.loadingPromise = null;
      throw error;
    });
    return state.loadingPromise;
  }

  async function prefetch() {
    if (state.hasData || state.loadingPromise) return;
    try {
      var data = await fetchDashboardData();
      state.data = data;
      state.hasData = true;
    } catch (e) { /* 展开时再重试 */ }
  }

  async function ensureRendered() {
    if (state.rendered) return;
    if (state.hasData && state.data) {
      render(state.data);
      return;
    }
    if (els.status) els.status.textContent = "正在生成看板…";
    if (els.refresh) els.refresh.disabled = true;
    try {
      var data = await fetchDashboardData();
      state.data = data;
      state.hasData = true;
      render(data);
    } catch (error) {
      if (els.status) els.status.textContent = "看板加载失败：" + (error.message || "请稍后重试");
    } finally {
      if (els.refresh) els.refresh.disabled = false;
    }
  }

  async function refreshDashboard() {
    if (state.loading) return;
    state.loading = true;
    if (els.refresh) els.refresh.disabled = true;
    if (els.status) els.status.textContent = "正在换一批…";
    try {
      // 强制请求新的一批（不复用 pending）
      state.loadingPromise = null;
      var res = await fetch(API_BASE + "/admin-agent/dashboard", {
        headers: { Authorization: "Bearer " + state.token }
      });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok || !data.success) throw new Error(data.message || "加载失败");
      state.data = data.data || {};
      state.hasData = true;
      render(state.data);
    } catch (error) {
      if (els.status) els.status.textContent = "看板加载失败：" + (error.message || "请稍后重试");
    } finally {
      state.loading = false;
      if (els.refresh) els.refresh.disabled = false;
    }
  }

  function render(data) {
    if (els.stats) {
      els.stats.innerHTML = (data.stats || []).map(function (s) {
        return '<div class="admin-dashboard-stat"><span class="label">' + esc(s.label || "") + '</span><span class="value">' + esc(s.value) + (s.unit ? "<small>" + esc(s.unit) + "</small>" : "") + "</span></div>";
      }).join("");
    }
    if (els.charts) {
      if (window.AdminCharts) window.AdminCharts.disposeWithin(els.charts);
      els.charts.innerHTML = "";
      (data.charts || []).forEach(function (chart) {
        if (!window.AdminCharts) return;
        els.charts.appendChild(window.AdminCharts.createChartCard(chart));
      });
    }
    state.rendered = true;
    if (els.status) els.status.textContent = "每次展开随机挑选 · 数据缓存 5 分钟";
    if (els.updated) els.updated.textContent = "更新于 " + timeLabel(data.generatedAt);
  }
})();