/**
 * 顶部导航液态玻璃（.topbar-inner / .nav-inner，以及 admin 的 .profile-account-header）
 * 供未使用 herb-pages.js 的独立页面（qa.html / quiz.html / herb-recognition.html / admin.html）使用
 * 依赖本地 vendor：css/vendor/liquid-glass.css、js/vendor/liquid-glass.umd.min.js（按需懒加载）
 * 桌面端与手机端均启用；浏览器不支持 backdrop-filter: url() 时保留 CSS 磨砂降级。
 */
(function () {
  "use strict";

  var glassPromise = null;
  var watcherBound = false;

  function ensureLiquidGlassAssets() {
    if (window.LiquidGlass && typeof window.LiquidGlass.createLiquidGlass === "function") {
      return Promise.resolve(window.LiquidGlass);
    }
    if (glassPromise) return glassPromise;
    glassPromise = new Promise(function (resolve, reject) {
      if (!document.querySelector("link[data-liquid-glass-css]")) {
        var link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = "css/vendor/liquid-glass.css?v=1.2.0";
        link.setAttribute("data-liquid-glass-css", "1");
        document.head.appendChild(link);
      }
      var existing = document.querySelector("script[data-liquid-glass-js]");
      if (existing) {
        if (window.LiquidGlass) { resolve(window.LiquidGlass); return; }
        existing.addEventListener("load", function () { resolve(window.LiquidGlass); });
        existing.addEventListener("error", function () { reject(new Error("liquid glass load failed")); });
        return;
      }
      var script = document.createElement("script");
      script.src = "js/vendor/liquid-glass.umd.min.js?v=1.2.0";
      script.async = true;
      script.setAttribute("data-liquid-glass-js", "1");
      script.onload = function () { resolve(window.LiquidGlass); };
      script.onerror = function () { glassPromise = null; reject(new Error("liquid glass load failed")); };
      document.head.appendChild(script);
    });
    return glassPromise;
  }

  function clearLayers(el) {
    if (!el) return;
    el.removeAttribute("data-lg-applied");
    el.querySelectorAll(".lg-inner, .lg-clone").forEach(function (n) { n.remove(); });
    Array.prototype.slice.call(el.children).forEach(function (node) {
      if (node.tagName && node.tagName.toLowerCase() === "svg" && node.getAttribute("aria-hidden") === "true" && !node.getAttribute("class")) {
        node.remove();
      }
    });
  }

  function applyTopbarLiquidGlass() {
    var hasTopbar = document.querySelectorAll(".topbar-inner, .nav-inner").length > 0;
    var profileHeader = document.querySelector(".profile-account-header");
    if (!hasTopbar && !profileHeader) return;
    ensureLiquidGlassAssets().then(function (lib) {
      if (!lib || typeof lib.createLiquidGlass !== "function") return;
      var isDesktop = !window.matchMedia || window.matchMedia("(min-width: 769px)").matches;
      var root = document.documentElement;

      function applyTargets(targets, rootClass) {
        if (!targets.length) return 0;
        root.classList.add(rootClass);
        var applied = 0;
        targets.forEach(function (target) {
          var el = document.querySelector(target.selector);
          if (!el) return;
          if (el.getAttribute("data-lg-applied") === "1") { applied += 1; return; }
          try {
            var rect = el.getBoundingClientRect();
            var cs = window.getComputedStyle(el);
            var fr = parseFloat(cs.borderTopLeftRadius || "");
            var radius = (isFinite(fr) && fr > 0)
              ? Math.min(999, Math.round(fr))
              : Math.max(12, Math.min(999, Math.round((rect.height || target.fallbackRadius * 2) / 2)));
            lib.createLiquidGlass(target.selector, Object.assign({ radius: radius }, target.options));
            var inner = el.querySelector(".lg-inner");
            var filter = inner ? (inner.style.backdropFilter || inner.style.webkitBackdropFilter || "") : "";
            if (inner && filter.indexOf("url(") !== -1) {
              el.setAttribute("data-lg-applied", "1");
              applied += 1;
            } else {
              clearLayers(el);
            }
          } catch (e) { /* ignore */ }
        });
        if (!applied) root.classList.remove(rootClass);
        return applied;
      }

      if (!isDesktop) {
        /* 手机端只启用悬浮 topbar-inner / 管理页 header；抽屉导航保持普通样式 */
        document.querySelectorAll(".nav-inner[data-lg-applied='1']").forEach(clearLayers);
      }

      if (hasTopbar) {
        var topbarTargets = [
          { selector: ".topbar-inner", options: { bezelWidth: 18, glassThickness: 46, refractiveIndex: 1.45, blur: 0.28, saturation: 1.18, specularSlope: 0.72 }, fallbackRadius: 24 }
        ];
        if (isDesktop) {
          topbarTargets.push({ selector: ".nav-inner", options: { bezelWidth: 16, glassThickness: 38, refractiveIndex: 1.42, blur: 0.26, saturation: 1.18, specularSlope: 0.72 }, fallbackRadius: 24 });
        }
        applyTargets(topbarTargets, "topbar-liquid-glass");
      }
      if (profileHeader) {
        applyTargets([
          { selector: ".profile-account-header", options: { bezelWidth: 18, glassThickness: 46, refractiveIndex: 1.45, blur: 0.28, saturation: 1.18, specularSlope: 0.72 }, fallbackRadius: 24 }
        ], "profile-header-liquid-glass");
      }
    }).catch(function () {
      document.documentElement.classList.remove("topbar-liquid-glass");
      document.documentElement.classList.remove("profile-header-liquid-glass");
    });
  }

  function initTopbarGlassWatcher() {
    if (watcherBound || !window.matchMedia) return;
    watcherBound = true;
    var mq = window.matchMedia("(min-width: 769px)");
    var onChange = function () { applyTopbarLiquidGlass(); };
    if (mq.addEventListener) mq.addEventListener("change", onChange);
    else if (mq.addListener) mq.addListener(onChange);
  }

  function init() {
    initTopbarGlassWatcher();
    applyTopbarLiquidGlass();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  function removeDrawerGlass(nav) {
    if (!nav) return;
    var handle = nav._lgDrawerHandle;
    if (handle && typeof handle.destroy === "function") {
      try { handle.destroy(); } catch (e) { /* ignore */ }
    }
    nav._lgDrawerHandle = null;
    nav.removeAttribute("data-lg-applied");
    nav.querySelectorAll(".lg-inner, .lg-clone").forEach(function (n) { n.remove(); });
    Array.prototype.slice.call(nav.children).forEach(function (node) {
      if (node.tagName && node.tagName.toLowerCase() === "svg" && node.getAttribute("aria-hidden") === "true" && !node.getAttribute("class")) node.remove();
    });
  }

  function glassDrawer(nav) {
    if (!nav || !nav.classList.contains("open")) return;
    if (!window.matchMedia || window.matchMedia("(min-width: 769px)").matches) return;
    if (nav.getAttribute("data-lg-applied") === "1") return;
    ensureLiquidGlassAssets().then(function (lib) {
      if (!lib || typeof lib.createLiquidGlass !== "function") return;
      if (!nav.classList.contains("open")) return;
      if (typeof lib.supportsBackdropFilter === "function") {
        var supported = false;
        try { supported = Boolean(lib.supportsBackdropFilter()); } catch (e) { supported = false; }
        if (!supported) return;
      }
      requestAnimationFrame(function () {
        if (!nav.classList.contains("open") || nav.getAttribute("data-lg-applied") === "1") return;
        var rect = nav.getBoundingClientRect();
        if (rect.width < 8 || rect.height < 8) return;
        var cs = window.getComputedStyle(nav);
        var fr = parseFloat(cs.borderTopLeftRadius || "");
        var radius = isFinite(fr) && fr > 0 ? Math.min(999, Math.round(fr)) : 28;
        try {
          var handle = lib.createLiquidGlass(nav, {
            radius: radius,
            bezelWidth: 20,
            glassThickness: 52,
            refractiveIndex: 1.48,
            blur: 0.3,
            saturation: 1.2,
            specularSlope: 0.78
          });
          var inner = nav.querySelector(".lg-inner");
          var filter = inner ? (inner.style.backdropFilter || inner.style.webkitBackdropFilter || "") : "";
          if (inner && filter.indexOf("url(") !== -1) {
            nav._lgDrawerHandle = handle;
            nav.setAttribute("data-lg-applied", "1");
          } else {
            try { if (handle && typeof handle.destroy === "function") handle.destroy(); } catch (e2) { /* ignore */ }
            nav.querySelectorAll(".lg-inner, .lg-clone").forEach(function (n) { n.remove(); });
          }
        } catch (e) { /* 保留 CSS 毛玻璃降级 */ }
      });
    }).catch(function () {});
  }

  window.TopbarGlass = { apply: applyTopbarLiquidGlass, glassDrawer: glassDrawer, removeDrawerGlass: removeDrawerGlass };
})();
