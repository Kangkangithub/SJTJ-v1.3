/**
 * 全站彩蛋：连续输入 "herb" 打开/关闭液态玻璃透镜
 * - 打开状态与位置保存在 sessionStorage，切换页面后依然保持显示；
 * - 回到任意页面都会恢复，直到再次输入 "herb" 关闭；
 * - 圆角矩形清透玻璃，边缘 SVG 位移折射（@avenra/liquid-glass），中心无变形、无内容；
 * - 可鼠标 / 触摸拖动。
 */
(function () {
  "use strict";

  var SEQUENCE = "herb";
  var STORE_KEY = "shennong-herb-lens";
  var buffer = "";
  var lens = null;
  var pos = { x: 0, y: 0 };
  var dragState = null;
  var glassPromise = null;
  var closeTimer = 0;

  function ensureLiquidGlass() {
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

  function applyLensGlass(el) {
    ensureLiquidGlass().then(function (lib) {
      if (!lib || typeof lib.createLiquidGlass !== "function" || !el.isConnected) return;
      if (el.getAttribute("data-lg-applied") === "1") return;
      if (typeof lib.supportsBackdropFilter === "function") {
        try { if (!lib.supportsBackdropFilter()) return; } catch (e) { return; }
      }
      requestAnimationFrame(function () {
        if (!el.isConnected || el.getAttribute("data-lg-applied") === "1") return;
        try {
          lib.createLiquidGlass(el, {
            radius: 28,
            bezelWidth: 26,
            glassThickness: 92,
            refractiveIndex: 1.54,
            blur: 0.22,
            saturation: 1.16,
            specularSlope: 0.82
          });
          var inner = el.querySelector(".lg-inner");
          var filter = inner ? (inner.style.backdropFilter || inner.style.webkitBackdropFilter || "") : "";
          if (inner && filter.indexOf("url(") !== -1) {
            el.setAttribute("data-lg-applied", "1");
          } else {
            el.querySelectorAll(".lg-inner, .lg-clone").forEach(function (n) { n.remove(); });
          }
        } catch (e) { /* 保留 CSS 磨砂降级 */ }
      });
    }).catch(function () {});
  }

  function readState() {
    try {
      var raw = sessionStorage.getItem(STORE_KEY);
      if (!raw) return null;
      var data = JSON.parse(raw);
      if (!data || data.open !== true) return null;
      return {
        x: typeof data.x === "number" ? data.x : null,
        y: typeof data.y === "number" ? data.y : null
      };
    } catch (e) { return null; }
  }

  function saveState() {
    try {
      if (lens) {
        sessionStorage.setItem(STORE_KEY, JSON.stringify({ open: true, x: Math.round(pos.x), y: Math.round(pos.y) }));
      } else {
        sessionStorage.removeItem(STORE_KEY);
      }
    } catch (e) { /* ignore */ }
  }

  function clampPos(x, y) {
    if (!lens) return { x: x, y: y };
    var w = lens.offsetWidth || 276;
    var h = lens.offsetHeight || 172;
    var maxX = Math.max(0, window.innerWidth - w);
    var maxY = Math.max(0, window.innerHeight - h);
    return {
      x: Math.max(0, Math.min(maxX, x)),
      y: Math.max(0, Math.min(maxY, y))
    };
  }

  function setPos(x, y) {
    if (!lens) return;
    lens.style.transform = "translate3d(" + Math.round(x) + "px," + Math.round(y) + "px,0)";
  }

  function bindDrag(el) {
    var pointerId = null;

    el.addEventListener("pointerdown", function (e) {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      pointerId = e.pointerId;
      try { el.setPointerCapture(pointerId); } catch (err) { /* ignore */ }
      dragState = { startX: e.clientX, startY: e.clientY, origX: pos.x, origY: pos.y };
      el.classList.add("is-dragging");
      e.preventDefault();
    });

    el.addEventListener("pointermove", function (e) {
      if (!dragState) return;
      var next = clampPos(
        dragState.origX + (e.clientX - dragState.startX),
        dragState.origY + (e.clientY - dragState.startY)
      );
      pos.x = next.x;
      pos.y = next.y;
      setPos(pos.x, pos.y);
    });

    function endDrag() {
      if (!dragState) return;
      dragState = null;
      el.classList.remove("is-dragging");
      try {
        if (pointerId != null && typeof el.releasePointerCapture === "function" && el.hasPointerCapture(pointerId)) {
          el.releasePointerCapture(pointerId);
        }
      } catch (err) { /* ignore */ }
      pointerId = null;
      saveState();
    }

    el.addEventListener("pointerup", endDrag);
    el.addEventListener("pointercancel", endDrag);
    el.addEventListener("lostpointercapture", endDrag);
  }

  function openLens(restorePos, animate) {
    if (lens) return;
    clearTimeout(closeTimer);
    var existing = document.querySelector(".lg-lens");
    if (existing) existing.remove();

    lens = document.createElement("div");
    lens.className = "lg-lens";
    lens.setAttribute("aria-hidden", "true");
    document.body.appendChild(lens);
    bindDrag(lens);

    var w = lens.offsetWidth || 276;
    var h = lens.offsetHeight || 172;
    if (restorePos && typeof restorePos.x === "number" && typeof restorePos.y === "number") {
      pos = clampPos(restorePos.x, restorePos.y);
    } else {
      pos = clampPos(
        Math.round((window.innerWidth - w) / 2),
        Math.round((window.innerHeight - h) / 2 - 20)
      );
    }
    setPos(pos.x, pos.y);

    requestAnimationFrame(function () {
      if (!lens) return;
      lens.classList.add("is-open");
      if (animate) {
        lens.classList.add("is-popping");
        window.setTimeout(function () { if (lens) lens.classList.remove("is-popping"); }, 460);
      }
    });

    applyLensGlass(lens);
    saveState();
  }

  function closeLens() {
    if (!lens) return;
    var el = lens;
    lens = null;
    dragState = null;
    el.classList.remove("is-open", "is-dragging", "is-popping");
    el.classList.add("is-closing");
    closeTimer = window.setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 230);
    saveState();
  }

  function toggleLens() {
    if (lens) closeLens();
    else openLens(null, true);
  }

  function isEditableTarget(target) {
    if (!target || !target.tagName) return false;
    var tag = target.tagName.toUpperCase();
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable === true;
  }

  window.addEventListener("keydown", function (e) {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isEditableTarget(e.target)) return;
    if (!e.key || e.key.length !== 1) {
      if (e.key === "Backspace") buffer = buffer.slice(0, -1);
      return;
    }
    buffer = (buffer + e.key.toLowerCase()).slice(-SEQUENCE.length);
    if (buffer === SEQUENCE) {
      buffer = "";
      toggleLens();
    }
  });

  window.addEventListener("resize", function () {
    if (!lens) return;
    var next = clampPos(pos.x, pos.y);
    pos.x = next.x;
    pos.y = next.y;
    setPos(pos.x, pos.y);
    saveState();
  });

  /* 进入页面时：若之前透镜是打开状态，则按原位置恢复显示 */
  var stored = readState();
  if (stored) {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", function () { openLens(stored, false); });
    } else {
      openLens(stored, false);
    }
  }
})();
