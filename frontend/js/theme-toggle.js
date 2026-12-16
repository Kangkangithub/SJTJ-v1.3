/**
 * 全局深色模式：切换按钮（放在 .user-entry 里「打开个人中心 / 登录」按钮的左侧）
 * - 主题保存在 localStorage（herb_theme），无记录时跟随系统 prefers-color-scheme
 * - 首屏由 <head> 内联脚本提前应用 data-theme，避免闪烁
 */
(function () {
  "use strict";

  var STORE_KEY = "herb_theme";
  var media = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  var systemListenerBound = false;

  function getStored() {
    try {
      var v = localStorage.getItem(STORE_KEY);
      return v === "dark" || v === "light" ? v : null;
    } catch (e) { return null; }
  }

  function currentTheme() {
    return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
  }

  function updateButtons() {
    var dark = currentTheme() === "dark";
    document.querySelectorAll(".theme-toggle").forEach(function (btn) {
      btn.setAttribute("aria-pressed", dark ? "true" : "false");
      btn.setAttribute("aria-label", dark ? "切换到浅色模式" : "切换到深色模式");
      btn.setAttribute("title", dark ? "切换到浅色模式" : "切换到深色模式");
    });
  }

  function applyTheme(theme, persist) {
    var next = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", next);
    if (persist) {
      try { localStorage.setItem(STORE_KEY, next); } catch (e) { /* ignore */ }
    }
    updateButtons();
    try {
      window.dispatchEvent(new CustomEvent("themechange", { detail: { theme: next } }));
    } catch (e) { /* ignore */ }
  }

  function buildButton() {
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "theme-toggle";
    btn.setAttribute("aria-label", "切换到深色模式");
    btn.setAttribute("title", "切换到深色模式");
    btn.setAttribute("aria-pressed", currentTheme() === "dark" ? "true" : "false");
    btn.innerHTML =
      '<span class="theme-toggle-track" aria-hidden="true">' +
        '<svg class="theme-icon theme-icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
          '<circle cx="12" cy="12" r="4.1"/>' +
          '<path d="M12 2.7v2.1M12 19.2v2.1M2.7 12h2.1M19.2 12h2.1M5.5 5.5l1.5 1.5M17 17l1.5 1.5M18.5 5.5 17 7M7 17l-1.5 1.5"/>' +
        '</svg>' +
        '<svg class="theme-icon theme-icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
          '<path d="M20 14.3A8.2 8.2 0 0 1 9.7 4 8.2 8.2 0 1 0 20 14.3Z"/>' +
        '</svg>' +
      '</span>';
    btn.addEventListener("click", function () {
      var next = currentTheme() === "dark" ? "light" : "dark";
      btn.classList.remove("is-switching");
      void btn.offsetWidth;
      btn.classList.add("is-switching");
      window.setTimeout(function () { btn.classList.remove("is-switching"); }, 520);
      applyTheme(next, true);
    });
    return btn;
  }

  function refresh() {
    var entry = document.querySelector(".user-entry");
    if (!entry) return;
    if (!entry.querySelector(".theme-toggle")) {
      entry.insertBefore(buildButton(), entry.firstChild);
    }
    updateButtons();
  }

  function init() {
    refresh();
    /* auth.js / herb-pages.js 会重写 .user-entry 内容，变更后把按钮补回 */
    if (typeof MutationObserver === "function") {
      var entry = document.querySelector(".user-entry");
      if (entry) {
        var observer = new MutationObserver(function () {
          if (!entry.querySelector(".theme-toggle")) {
            entry.insertBefore(buildButton(), entry.firstChild);
            updateButtons();
          }
        });
        observer.observe(entry, { childList: true });
      }
    }
    if (media && !systemListenerBound) {
      systemListenerBound = true;
      var onSystemChange = function () {
        if (!getStored()) applyTheme(media.matches ? "dark" : "light", false);
      };
      if (media.addEventListener) media.addEventListener("change", onSystemChange);
      else if (media.addListener) media.addListener(onSystemChange);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.ThemeToggle = {
    refresh: refresh,
    apply: applyTheme,
    current: currentTheme
  };
})();
