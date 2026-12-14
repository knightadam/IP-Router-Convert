/*!
 * app.js — 「IP 路由转换」界面逻辑
 * 经典脚本（非 ES module），无依赖、无网络请求。
 * 只调用 window.IPRouter（core.js）的公开 API：parse / serialize / fileNameFor / mimeFor。
 */
(function () {
  "use strict";

  var THEME_KEY = "ip-router-theme";
  var DEBOUNCE_MS = 120;
  var TOAST_MS = 2400;

  var EMPTY_STATS = { total: 0, valid: 0, invalid: 0, withPort: 0, withRegion: 0, withIp: 0, withDomain: 0, regions: 0 };

  var EXAMPLE_TEXT = [
    "# 中国香港",
    "203.0.113.10:8443",
    "203.0.113.11",
    "198.51.100.7:443#日本",
    "",
    "# 美国",
    "192.0.2.20:2053",
    "example.com:443",
    "*.cdn.example.com#美国西部"
  ].join("\n");

  var core = window.IPRouter;
  // 本地文件没有服务端会话，锁定链接只适用于在线部署。
  byId("lockBtn").hidden = window.location.protocol === "file:";

  if (!core || typeof core.parse !== "function" || typeof core.serialize !== "function") {
    var banner = document.getElementById("errorsEmpty");
    banner.className = "errors-empty is-error";
    banner.textContent = "无法解析，请检查 core.js 是否与 index.html 在同一目录。";
    return;
  }

  var TARGET = core.TARGET || { PLAIN: "plain", CLASH: "clash", V2RAY: "v2ray" };
  var DOMAIN_MATCH = core.DOMAIN_MATCH || { EXACT: "exact", SUFFIX: "suffix", KEYWORD: "keyword" };
  var TYPE_TOKEN = core.TYPE_TOKEN || { AUTO: "auto", DOMAIN: "DOMAIN", IP: "IP" };
  var HOST_ONLY_SYNTAX = core.HOST_ONLY_SYNTAX || ["ip", "comma_line", "comma_inline", "typed", "typed_action"];

  var state = {
    entries: [],
    errors: [],
    stats: EMPTY_STATS,
    output: "",
    target: TARGET.PLAIN,
    format: "txt",
    view: "flat",
    syntax: "ip_port_region",
    typeToken: TYPE_TOKEN.AUTO,
    jsStyle: "esm",
    domainMatch: DOMAIN_MATCH.EXACT,
    policy: "DIRECT",
    noResolve: false,
    dedupe: "off",
    sort: "off",
    header: true,
    lastErrorCount: 0
  };

  var el = {};
  var debounceTimer = null;
  var toastTimer = null;

  /* ---------------- 基础工具 ---------------- */

  function byId(id) {
    return document.getElementById(id);
  }

  /* ---------------- 主题 ---------------- */

  function readTheme() {
    try {
      var value = window.localStorage.getItem(THEME_KEY);
      return value === "light" || value === "dark" ? value : null;
    } catch (err) {
      return null;
    }
  }

  function writeTheme(theme) {
    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch (err) {
      /* 隐私模式 / 存储被禁用：仅本次生效 */
    }
  }

  function applyTheme(theme) {
    var dark = theme === "dark";
    document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
    el.themeLabel.textContent = dark ? "浅色模式" : "深色模式";
    el.themeToggle.setAttribute("aria-label", dark ? "切换到浅色模式" : "切换到深色模式");
    // 让浏览器自带的界面（地址栏等）跟随主题，避免亮色外壳包住深色页面
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", dark ? "#090a0c" : "#f7f8f8");
  }

  /* ---------------- 轻提示 ---------------- */

  function toast(message, kind) {
    el.toast.textContent = message;
    el.toast.className = "toast is-visible" + (kind === "err" ? " toast-err" : kind === "ok" ? " toast-ok" : "");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      el.toast.className = "toast";
    }, TOAST_MS);
  }

  /* ---------------- 渲染 ---------------- */

  function renderStats() {
    var stats = state.stats;
    el.statTotal.textContent = String(stats.total);
    el.statDomain.textContent = String(stats.withDomain);
    el.statPort.textContent = String(stats.withPort);
    el.statRegion.textContent = String(stats.withRegion);
    el.statRegions.textContent = String(stats.regions);
    el.statInvalid.textContent = String(stats.invalid);
    el.statInvalidCell.classList.toggle("is-alert", stats.invalid > 0);
    el.clearInput.disabled = !el.input.value;
  }

  function renderErrors() {
    var errors = state.errors;
    var hasErrors = errors.length > 0;

    el.errorsEmpty.hidden = hasErrors;
    el.errorsEmpty.classList.toggle("is-success", state.entries.length > 0 && !hasErrors);
    if (state.entries.length) {
      el.errorsEmpty.textContent = "已解析 " + state.entries.length + " 条";
    } else {
      el.errorsEmpty.textContent = el.input.value.trim() ? "未找到地址" : "等待输入";
    }
    el.errorsPanel.hidden = !hasErrors;
    el.errorsCount.textContent = String(errors.length);

    var frag = document.createDocumentFragment();
    for (var i = 0; i < errors.length; i++) {
      var item = errors[i];

      var li = document.createElement("li");
      li.className = "error-row";

      var line = document.createElement("span");
      line.className = "error-line";
      line.textContent = "第 " + item.line + " 行";

      var raw = document.createElement("code");
      raw.className = "error-raw";
      raw.textContent = item.raw === "" ? "(空)" : item.raw;

      var msg = document.createElement("span");
      msg.className = "error-msg";
      msg.textContent = item.message;

      li.appendChild(line);
      li.appendChild(raw);
      li.appendChild(msg);
      frag.appendChild(li);
    }

    el.errorsList.textContent = "";
    el.errorsList.appendChild(frag);

    if (hasErrors && state.lastErrorCount === 0) el.errorsPanel.open = true;
    if (!hasErrors) el.errorsPanel.open = false;
    state.lastErrorCount = errors.length;
  }

  function renderPreview() {
    var entries = state.entries;
    var removed = 0;

    if (state.dedupe !== core.DEDUPE.OFF) {
      var deduped = core.dedupe(entries, state.dedupe);
      entries = deduped.entries;
      removed = deduped.removed;
    }

    // 顺序：解析 → 去重 → 排序
    if (state.sort !== core.SORT.OFF) entries = core.sortEntries(entries, state.sort);

    var hasContent = entries.length > 0;
    var text = "";

    if (hasContent) {
      try {
        text = core.serialize(
          { entries: entries, errors: state.errors, stats: state.stats },
          {
            target: state.target,
            format: state.format,
            view: state.view,
            syntax: state.syntax,
            typeToken: state.typeToken,
            jsStyle: state.jsStyle,
            domainMatch: state.domainMatch,
            policy: state.policy,
            noResolve: state.noResolve,
            header: state.header
          }
        );
      } catch (err) {
        text = "";
        hasContent = false;
        toast("生成预览失败：" + (err && err.message ? err.message : err), "err");
      }
    }

    state.output = hasContent ? text : "";
    el.preview.textContent = state.output;
    el.preview.hidden = !hasContent;
    el.previewEmpty.hidden = hasContent;
    el.fileName.textContent = core.fileNameFor(state.format, state.view, state.target);
    el.copyBtn.disabled = el.downloadBtn.disabled = !hasContent || debounceTimer !== null;
    if (!hasContent) renderEmptyPreview();

    if (removed > 0) {
      el.dedupeHint.textContent =
        "已去重 " + removed + " 条，实际输出 " + entries.length + " 条（原始 " + state.entries.length + " 条）。";
      el.dedupeHint.hidden = false;
    } else {
      el.dedupeHint.textContent = "";
      el.dedupeHint.hidden = true;
    }
  }

  function renderEmptyPreview() {
    if (state.entries.length) {
      el.previewTitle.textContent = "预览生成失败";
      el.previewDesc.textContent = "请检查输入内容和输出设置。";
    } else if (state.errors.length) {
      el.previewTitle.textContent = "没有有效地址";
      el.previewDesc.textContent = "请根据输入列表下方的提示修正无效条目。";
    } else {
      el.previewTitle.textContent = "输出预览";
      el.previewDesc.textContent = "粘贴列表或点击“载入示例”，即可查看转换结果。";
    }
  }

  function showControl(field, visible) {
    field.disabled = !visible;
    field.closest(".control").hidden = !visible;
  }

  function syncControls() {
    var groups = document.querySelectorAll("[data-group]");
    for (var i = 0; i < groups.length; i++) {
      var group = groups[i];
      var key = group.getAttribute("data-group");
      var buttons = group.querySelectorAll("button[data-value]");
      for (var j = 0; j < buttons.length; j++) {
        var button = buttons[j];
        button.setAttribute(
          "aria-pressed",
          button.getAttribute("data-value") === state[key] ? "true" : "false"
        );
      }
    }

    var isPlain = state.target === TARGET.PLAIN;
    var isClash = state.target === TARGET.CLASH;
    var isV2ray = state.target === TARGET.V2RAY;
    // clash / v2ray 的结构化输出不分地区，视图对它们没有效果
    var isText = state.format === "txt";
    var viewIgnored = !isPlain && !isText;
    var typedSyntax = state.syntax === "typed" || state.syntax === "typed_action";

    el.syntaxSelect.value = state.syntax;
    el.typeTokenSelect.value = state.typeToken;
    el.jsStyleSelect.value = state.jsStyle;
    el.domainMatchSelect.value = state.domainMatch;
    el.dedupeSelect.value = state.dedupe;
    el.sortSelect.value = state.sort;
    el.headerToggle.checked = state.header;
    el.noResolveToggle.checked = state.noResolve;

    showControl(el.syntaxSelect, isPlain && isText);
    showControl(el.typeTokenSelect, isPlain && isText && typedSyntax);
    showControl(el.jsStyleSelect, state.format === "js");
    showControl(el.domainMatchSelect, !isPlain);
    var hasAction = isPlain && isText && state.syntax === "typed_action";
    showControl(el.policyInput, isClash || (isV2ray && !isText) || hasAction);
    el.policyLabel.textContent = isClash ? "策略（第 3 列）" : isV2ray ? "出站标签 outboundTag" : "动作 ACTION";
    showControl(el.noResolveToggle, isClash);
    el.headerToggle.disabled = state.format === "json";
    el.headerToggle.closest("label").hidden = el.headerToggle.disabled;
    el.headerHint.hidden = !el.headerToggle.disabled;

    el.viewGroup.closest(".control").hidden = viewIgnored;
    for (var v = 0; v < el.viewButtons.length; v++) el.viewButtons[v].disabled = viewIgnored;

    var dropHint = "";
    if (isClash) {
      dropHint = "Clash 规则不含端口和地区，IPv4 地址按 /32 输出。";
    } else if (isV2ray) {
      dropHint = isText ? "v2ray 文本只列出 IP 和域名匹配项，不含端口、地区和出站标签。" :
        "v2ray 规则不含端口和地区。";
    } else if (isText && HOST_ONLY_SYNTAX.indexOf(state.syntax) >= 0) {
      dropHint = "当前行语法不含端口和地区。";
    } else if (isText && state.syntax === "ip_port") {
      dropHint = "当前行语法不含地区。";
    }
    if (dropHint && isText && state.view === "grouped") dropHint += "地区保留在分组标题中。";
    el.dropHint.textContent = dropHint;
    el.dropHint.hidden = dropHint === "";
  }

  /* ---------------- 解析 ---------------- */

  function reparse() {
    window.clearTimeout(debounceTimer);
    debounceTimer = null;
    var result;
    try {
      result = core.parse(el.input.value);
    } catch (err) {
      result = { entries: [], errors: [], stats: EMPTY_STATS };
      toast("解析失败：" + (err && err.message ? err.message : err), "err");
    }
    state.entries = result.entries;
    state.errors = result.errors;
    state.stats = result.stats;

    renderStats();
    renderErrors();
    renderPreview();
  }

  /* ---------------- 复制 / 下载 ---------------- */

  function legacyCopy(text) {
    var area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    area.style.left = "0";
    area.style.opacity = "0";
    document.body.appendChild(area);

    var ok = false;
    try {
      area.select();
      area.setSelectionRange(0, text.length);
      ok = document.execCommand("copy");
    } catch (err) {
      ok = false;
    }
    document.body.removeChild(area);
    return ok;
  }

  function copyOutput() {
    var text = state.output;
    if (!text) return;

    function done(viaFallback) {
      toast(viaFallback ? "已复制到剪贴板（兼容模式）" : "已复制到剪贴板", "ok");
    }
    function fail() {
      toast("复制失败，请手动选中预览内容后复制", "err");
    }

    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(text).then(
        function () { done(false); },
        function () {
          if (legacyCopy(text)) done(true);
          else fail();
        }
      );
      return;
    }

    if (legacyCopy(text)) done(true);
    else fail();
  }

  function downloadOutput() {
    var text = state.output;
    if (!text) return;

    var name = core.fileNameFor(state.format, state.view, state.target);
    try {
      var blob = new Blob([text], { type: core.mimeFor(state.format) });
      var url = URL.createObjectURL(blob);
      var link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.rel = "noopener";
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
      toast("已开始下载 " + name, "ok");
    } catch (err) {
      toast("下载失败：" + (err && err.message ? err.message : err), "err");
    }
  }

  /* ---------------- 事件绑定 ---------------- */

  function bindSegmented() {
    var groups = document.querySelectorAll("[data-group]");
    for (var i = 0; i < groups.length; i++) {
      (function (group) {
        group.addEventListener("click", function (ev) {
          var target = ev.target;
          var button = target && target.closest ? target.closest("button[data-value]") : null;
          if (!button || !group.contains(button)) return;

          var key = group.getAttribute("data-group");
          var value = button.getAttribute("data-value");
          if (state[key] === value) return;

          state[key] = value;
          // Reveal the options introduced by a rule target or JS output.
          if ((key === "target" && value !== TARGET.PLAIN) || (key === "format" && value === "js")) {
            el.advancedOptions.open = true;
          }
          syncControls();
          renderPreview();
        });
      })(groups[i]);
    }
  }

  function bind() {
    el.input.addEventListener("input", function () {
      // 等待本轮解析时，避免复制或下载上一轮结果。
      el.clearInput.disabled = !el.input.value;
      el.copyBtn.disabled = el.downloadBtn.disabled = true;
      window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(reparse, DEBOUNCE_MS);
    });

    el.loadExample.addEventListener("click", function () {
      el.input.value = EXAMPLE_TEXT;
      reparse();
      el.input.focus();
      toast("已载入示例数据", "ok");
    });

    el.clearInput.addEventListener("click", function () {
      el.input.value = "";
      reparse();
      el.input.focus();
      toast("已清空输入");
    });

    bindSegmented();

    el.syntaxSelect.addEventListener("change", function () {
      state.syntax = el.syntaxSelect.value;
      syncControls();
      renderPreview();
    });

    el.typeTokenSelect.addEventListener("change", function () {
      state.typeToken = el.typeTokenSelect.value;
      renderPreview();
    });

    el.jsStyleSelect.addEventListener("change", function () {
      state.jsStyle = el.jsStyleSelect.value;
      renderPreview();
    });

    el.dedupeSelect.addEventListener("change", function () {
      state.dedupe = el.dedupeSelect.value;
      renderPreview();
    });

    el.sortSelect.addEventListener("change", function () {
      state.sort = el.sortSelect.value;
      renderPreview();
    });

    el.domainMatchSelect.addEventListener("change", function () {
      state.domainMatch = el.domainMatchSelect.value;
      renderPreview();
    });

    el.policyInput.addEventListener("input", function () {
      state.policy = el.policyInput.value;
      renderPreview();
    });

    el.noResolveToggle.addEventListener("change", function () {
      state.noResolve = el.noResolveToggle.checked;
      renderPreview();
    });

    el.headerToggle.addEventListener("change", function () {
      state.header = el.headerToggle.checked;
      renderPreview();
    });

    el.copyBtn.addEventListener("click", copyOutput);
    el.downloadBtn.addEventListener("click", downloadOutput);

    el.themeToggle.addEventListener("click", function () {
      var next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
      applyTheme(next);
      writeTheme(next);
    });
  }

  /* ---------------- 启动 ---------------- */

  function init() {
    el.input = byId("input");
    el.loadExample = byId("loadExample");
    el.clearInput = byId("clearInput");
    el.themeToggle = byId("themeToggle");
    el.themeLabel = byId("themeLabel");
    el.statTotal = byId("statTotal");
    el.statDomain = byId("statDomain");
    el.statPort = byId("statPort");
    el.statRegion = byId("statRegion");
    el.statRegions = byId("statRegions");
    el.statInvalid = byId("statInvalid");
    el.statInvalidCell = byId("statInvalidCell");
    el.errorsEmpty = byId("errorsEmpty");
    el.errorsPanel = byId("errorsPanel");
    el.errorsCount = byId("errorsCount");
    el.errorsList = byId("errorsList");
    el.syntaxSelect = byId("syntaxSelect");
    el.typeTokenSelect = byId("typeTokenSelect");
    el.jsStyleSelect = byId("jsStyleSelect");
    el.domainMatchSelect = byId("domainMatchSelect");
    el.dedupeSelect = byId("dedupeSelect");
    el.sortSelect = byId("sortSelect");
    el.dedupeHint = byId("dedupeHint");
    el.policyInput = byId("policyInput");
    el.policyLabel = byId("policyLabel");
    el.noResolveToggle = byId("noResolveToggle");
    el.headerToggle = byId("headerToggle");
    el.headerHint = byId("headerHint");
    el.dropHint = byId("dropHint");
    el.viewGroup = byId("viewGroup");
    el.advancedOptions = document.querySelector(".advanced-options");
    el.viewButtons = document.querySelectorAll('[data-group="view"] button[data-value]');
    el.fileName = byId("fileName");
    el.preview = byId("preview");
    el.previewEmpty = byId("previewEmpty");
    el.previewTitle = byId("previewTitle");
    el.previewDesc = byId("previewDesc");
    el.copyBtn = byId("copyBtn");
    el.downloadBtn = byId("downloadBtn");
    el.toast = byId("toast");

    applyTheme(readTheme() || "light");
    bind();
    syncControls();
    reparse();
  }

  init();
})();
