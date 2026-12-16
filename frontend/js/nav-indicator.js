/**
 * 桌面端全局导航（.nav-inner）：单个滑动液态玻璃指示块（.nav-thumb）
 * - 选中 / 悬停 / 键盘聚焦时，玻璃块平滑滑到对应导航项文字下方
 * - 跨页面切换时，从上一个页面的导航位置滑动到当前选中项
 * - 仅桌面端（≥769px）生效；手机端抽屉侧边栏使用自己的玻璃样式
 */
(function () {
  "use strict";

  var STORAGE_KEY = "shennong-nav-indicator-href";
  var DESKTOP_QUERY = "(min-width: 769px)";
  var glassPromise = null;
  var initialSlideChecked = false;
  var pendingFromHref = "";
  var slideTimer = 0;
  var slidePending = false;
  var resizeRaf = 0;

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

  function applyThumbGlass(thumb) {
    if (!thumb || thumb.getAttribute("data-lg-applied") === "1") return;
    ensureLiquidGlassAssets().then(function (lib) {
      if (!lib || typeof lib.createLiquidGlass !== "function") return;
      if (thumb.getAttribute("data-lg-applied") === "1") return;
      if (typeof lib.supportsBackdropFilter === "function") {
        var supported = false;
        try { supported = Boolean(lib.supportsBackdropFilter()); } catch (e) { supported = false; }
        if (!supported) return;
      }
      requestAnimationFrame(function () {
        if (thumb.getAttribute("data-lg-applied") === "1") return;
        var rect = thumb.getBoundingClientRect();
        if (rect.width < 8 || rect.height < 8) return;
        var radius = Math.max(8, Math.min(999, Math.round(rect.height / 2)));
        try {
          lib.createLiquidGlass(thumb, {
            radius: radius,
            bezelWidth: 12,
            glassThickness: 30,
            refractiveIndex: 1.45,
            blur: 0.26,
            saturation: 1.2,
            specularSlope: 0.78
          });
          var inner = thumb.querySelector(".lg-inner");
          var filter = inner ? (inner.style.backdropFilter || inner.style.webkitBackdropFilter || "") : "";
          if (inner && filter.indexOf("url(") !== -1) {
            thumb.setAttribute("data-lg-applied", "1");
          } else {
            thumb.querySelectorAll(".lg-inner, .lg-clone").forEach(function (n) { n.remove(); });
          }
        } catch (e) { /* 保留 CSS 毛玻璃降级 */ }
      });
    }).catch(function () {});
  }

  function isDesktop() {
    return !!window.matchMedia && window.matchMedia(DESKTOP_QUERY).matches;
  }

  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  function refresh() {
    var nav = document.querySelector(".nav-inner");
    if (!nav) return;
    if (!isDesktop()) {
      nav.classList.remove("has-nav-thumb");
      return;
    }
    var links = Array.prototype.slice.call(nav.querySelectorAll(".nav-link"));
    if (!links.length) return;

    var thumb = nav.querySelector(".nav-thumb");
    var isNew = false;
    if (!thumb) {
      thumb = document.createElement("span");
      thumb.className = "nav-thumb";
      thumb.setAttribute("aria-hidden", "true");
      nav.insertBefore(thumb, nav.firstChild);
      isNew = true;
    }
    nav.classList.add("has-nav-thumb");

    function offsetOf(link) {
      var nr = nav.getBoundingClientRect();
      var lr = link.getBoundingClientRect();
      return {
        x: Math.round(lr.left - nr.left - nav.clientLeft),
        y: Math.round(lr.top - nr.top - nav.clientTop),
        w: Math.round(lr.width),
        h: Math.round(lr.height)
      };
    }

    function place(link) {
      if (!link) return;
      var o = offsetOf(link);
      thumb.style.width = o.w + "px";
      thumb.style.height = o.h + "px";
      thumb.style.transform = "translate(" + o.x + "px," + o.y + "px)";
    }

    function currentActive() {
      return nav.querySelector(".nav-link.active") || links[0];
    }

    var activeLink = currentActive();

    if (isNew) {
      if (!initialSlideChecked) {
        initialSlideChecked = true;
        try {
          pendingFromHref = sessionStorage.getItem(STORAGE_KEY) || "";
          if (pendingFromHref) sessionStorage.removeItem(STORAGE_KEY);
        } catch (e) { pendingFromHref = ""; }
      }

      var prevLink = pendingFromHref
        ? links.filter(function (a) { return a.getAttribute("href") === pendingFromHref; })[0] || null
        : null;

      if (prevLink && prevLink !== activeLink && !prefersReducedMotion()) {
        /* 先把玻璃块放在上一个页面的导航项下，待页面稳定后再滑向当前选中项 */
        slidePending = true;
        thumb.classList.add("no-anim");
        place(prevLink);
        clearTimeout(slideTimer);
        slideTimer = setTimeout(function () {
          if (!thumb.isConnected) return;
          thumb.classList.remove("no-anim");
          requestAnimationFrame(function () {
            place(currentActive());
          });
          slidePending = false;
          pendingFromHref = "";
        }, 380);
      } else {
        pendingFromHref = "";
        slidePending = false;
        thumb.classList.add("no-anim");
        place(activeLink);
        void thumb.offsetWidth;
        thumb.classList.remove("no-anim");
      }
    } else if (!slidePending) {
      place(activeLink);
    }

    applyThumbGlass(thumb);

    if (nav.getAttribute("data-nav-indicator-bound") === "1") return;
    nav.setAttribute("data-nav-indicator-bound", "1");

    function linkFromEvent(e) {
      var link = e.target && e.target.closest ? e.target.closest(".nav-link") : null;
      return link && nav.contains(link) ? link : null;
    }

    nav.addEventListener("pointerover", function (e) {
      var link = linkFromEvent(e);
      if (!link) return;
      if (!(window.matchMedia && window.matchMedia("(hover: hover) and (pointer: fine)").matches)) return;
      thumb.classList.add("is-hovering");
      place(link);
    });

    nav.addEventListener("pointerleave", function () {
      thumb.classList.remove("is-hovering");
      place(currentActive());
    });

    nav.addEventListener("focusin", function (e) {
      var link = linkFromEvent(e);
      if (link) place(link);
    });

    nav.addEventListener("focusout", function () {
      thumb.classList.remove("is-hovering");
      place(currentActive());
    });

    nav.addEventListener("click", function (e) {
      var link = linkFromEvent(e);
      if (!link) return;
      /* 记住切换前所在的导航项，下一个页面加载时从它滑向新的选中项 */
      try {
        var prevActive = nav.querySelector(".nav-link.active") || links[0];
        if (prevActive && prevActive !== link) {
          sessionStorage.setItem(STORAGE_KEY, prevActive.getAttribute("href") || "");
        } else {
          sessionStorage.removeItem(STORAGE_KEY);
        }
      } catch (err) { /* ignore */ }
      place(link);
    });

    /* 字体 / 图标加载或布局变化后，重新对齐当前选中项 */
    var reposition = function () {
      if (slidePending || thumb.classList.contains("is-hovering")) return;
      place(currentActive());
    };

    if (typeof ResizeObserver === "function") {
      var ro = new ResizeObserver(reposition);
      ro.observe(nav);
      links.forEach(function (a) { ro.observe(a); });
    }
    if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === "function") {
      document.fonts.ready.then(reposition).catch(function () {});
    }
    window.addEventListener("load", reposition, { once: true });
  }

  function scheduleResize() {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(function () {
      resizeRaf = 0;
      refresh();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", refresh);
  } else {
    refresh();
  }
  window.addEventListener("resize", scheduleResize, { passive: true });
  if (window.matchMedia) {
    var mq = window.matchMedia(DESKTOP_QUERY);
    if (mq.addEventListener) mq.addEventListener("change", refresh);
    else if (mq.addListener) mq.addListener(refresh);
  }

  window.NavIndicator = { refresh: refresh };
})();
