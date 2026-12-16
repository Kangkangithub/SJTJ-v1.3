/**
 * 液态玻璃交互：触碰时轻压、拖动轻微伸展、松手约 420ms 弹性回弹
 * 作用于玻璃顶栏 (.topbar-inner / .nav-inner) 及其内部导航项与按钮。
 * 使用事件委托，兼顾 herb-pages.js 动态重渲染后的新 DOM。
 */
(function () {
  "use strict";

  var activeControl = null;
  var activeCapsule = null;
  var startX = 0;
  var startY = 0;
  var dragging = false;

  var CONTROL_SELECTOR = ".nav-link, .topbar-inner .btn, .topbar-inner .brand, .topbar-inner .nav-toggle, .qa-liquid-composer .qa-plus-btn, .qa-liquid-composer #qaSendBtn, .qa-liquid-composer .qa-attach-item, .profile-account-header .btn, .profile-account-header .profile-brand, .search-toolbar .btn, .formula-toolbar .btn";
  var CAPSULE_SELECTOR = ".topbar-inner, .nav-inner";

  function prefersReducedMotion() {
    return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  function clearCapsule() {
    if (activeCapsule) {
      activeCapsule.classList.remove("is-pressing");
      activeCapsule.classList.remove("is-dragging");
    }
    activeCapsule = null;
    dragging = false;
  }

  function onPointerDown(event) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (prefersReducedMotion()) return;
    var target = event.target;
    if (!target || typeof target.closest !== "function") return;

    var control = target.closest(CONTROL_SELECTOR);
    if (control) {
      clearCapsule();
      if (activeControl && activeControl !== control) activeControl.classList.remove("is-pressing");
      activeControl = control;
      control.classList.add("is-pressing");
      return;
    }

    var capsule = target.closest(CAPSULE_SELECTOR);
    if (!capsule) return;
    if (target.closest("a, button, input, select, textarea, label")) return;

    if (activeControl) {
      activeControl.classList.remove("is-pressing");
      activeControl = null;
    }
    clearCapsule();
    activeCapsule = capsule;
    startX = event.clientX || 0;
    startY = event.clientY || 0;
    dragging = false;
    capsule.classList.remove("is-dragging");
    capsule.classList.add("is-pressing");
  }

  function onPointerMove(event) {
    if (!activeCapsule) return;
    var dx = (event.clientX || 0) - startX;
    var dy = (event.clientY || 0) - startY;
    if (!dragging && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) {
      dragging = true;
      activeCapsule.classList.remove("is-pressing");
      activeCapsule.classList.add("is-dragging");
    }
  }

  function release() {
    if (activeControl) {
      activeControl.classList.remove("is-pressing");
      activeControl = null;
    }
    clearCapsule();
  }

  document.addEventListener("pointerdown", onPointerDown, { passive: true });
  document.addEventListener("pointermove", onPointerMove, { passive: true });
  document.addEventListener("pointerup", release, { passive: true });
  document.addEventListener("pointercancel", release, { passive: true });
  document.addEventListener("touchend", release, { passive: true });
  window.addEventListener("blur", release);
})();