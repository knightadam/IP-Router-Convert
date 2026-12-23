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
  var TARGET_LABEL = { plain: "纯列表", clash: "Clash", v2ray: "v2ray" };
  var FORMAT_LABEL = { txt: "TXT", json: "JSON", yaml: "YAML", js: "JS" };
  var DEDUPE_LABEL = { host: "按 host 去重", host_port: "按 host + 端口去重", full: "按完整记录去重" };
  var SORT_LABEL = { host_asc: "host 升序", host_desc: "host 降序", region: "按地区排序" };
  var SYNTAX_LABEL = {
    ip: "仅 host",
    ip_port: "ip:port",
    ip_port_region: "ip:port#地区",
    comma_line: "host, 每行",
    comma_inline: "host, 单行",
    typed: "TYPE,host",
    typed_action: "TYPE,host,ACTION"
  };
  var TYPE_TOKEN_LABEL = { auto: "自动", DOMAIN: "DOMAIN", IP: "IP" };
  var JS_STYLE_LABEL = { esm: "ESM", cjs: "CommonJS", global: "全局变量" };
  var DOMAIN_MATCH_LABEL = { exact: "精确", suffix: "后缀", keyword: "关键字" };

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
  var isLocalFile = window.location.protocol === "file:";
  byId("lockBtn").hidden = isLocalFile;
  byId("localMode").hidden = !isLocalFile;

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
    outputCount: 0,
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

  function isViewIgnored() {
    return state.target !== TARGET.PLAIN && state.format !== "txt";
  }

  function effectiveView() {
    return isViewIgnored() ? "flat" : state.view;
  }

  function effectivePolicy() {
    return state.policy.replace(/[,\r\n]+/g, "").trim() || core.DEFAULT_ACTION || "DIRECT";
  }

  function effectiveJsStyle() {
    return state.jsStyle === "global" ? "var" : state.jsStyle;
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

  function handleThemeStorage(event) {
    if (event.key !== THEME_KEY && event.key !== null) return;
    if (event.storageArea) {
      try {
        if (event.storageArea !== window.localStorage) return;
      } catch (err) {
        return;
      }
    }
    applyTheme(event.newValue === "dark" ? "dark" : "light");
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

    // 读数轨里的 IP / 域名占比只统计有效条目
    var valid = stats.withIp + stats.withDomain;
    var domainShare = valid > 0 ? Math.round((stats.withDomain / valid) * 100) : 0;
    // 动效只走 transform：用 share 变量驱动 scaleX / translateX。
    el.mixMeter.style.setProperty("--mix-ip-share", String(valid > 0 ? (100 - domainShare) / 100 : 0));
    el.mixMeter.style.setProperty("--mix-domain-share", String(valid > 0 ? domainShare / 100 : 0));
    el.railIpCount.textContent = String(stats.withIp);
    el.railDomainCount.textContent = String(stats.withDomain);
    el.mixMeter.setAttribute("aria-label", "有效条目中 IP " + stats.withIp + " 条，域名 " + stats.withDomain + " 条");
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
    var liveMessage = "";
    if (hasErrors) {
      liveMessage = "有 " + errors.length + " 条无法解析，" +
        (state.entries.length ? "其余 " + state.entries.length + " 条照常转换" : "没有有效地址");
    }
    if (el.srStatus.textContent !== liveMessage) el.srStatus.textContent = liveMessage;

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
    var view = effectiveView();

    if (hasContent) {
      try {
        text = core.serialize(
          { entries: entries, errors: state.errors, stats: state.stats },
          {
            target: state.target,
            format: state.format,
            view: view,
            syntax: state.syntax,
            typeToken: state.typeToken,
            jsStyle: effectiveJsStyle(),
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
    state.outputCount = hasContent ? entries.length : 0;

    if (hasContent) {
      renderHighlightedCode(state.output);
      renderCodeGutter(state.output);
    } else {
      el.preview.textContent = "";
      el.codeGutter.textContent = "";
    }
    el.preview.hidden = !hasContent;
    el.previewEmpty.hidden = hasContent;
    el.codeShell.classList.toggle("is-ready", hasContent);
    el.codeGutter.hidden = !hasContent;
    el.preview.scrollTop = 0;
    el.preview.scrollLeft = 0;
    el.codeGutter.scrollTop = 0;
    el.outputMeta.textContent = hasContent
      ? countOutputLines(state.output) + " 行 · " + state.output.length.toLocaleString("zh-CN") + " 字符"
      : "等待生成";
    el.fileName.textContent = core.fileNameFor(state.format, view, state.target);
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
    updateRouteSummary(entries.length);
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
      el.previewDesc.textContent = "解析后的路由规则会显示在这里。";
    }
  }

  /* ---------------- 流程摘要与代码预览 ---------------- */

  function updateRouteSummary(outputCount) {
    var stats = state.stats;
    el.routeInput.textContent = stats.total > 0 ? stats.total + " 条原始记录" : "等待清单";

    var steps = [];
    if (stats.invalid > 0) steps.push("剔除 " + stats.invalid + " 条无效");
    if (state.dedupe !== "off" && DEDUPE_LABEL[state.dedupe]) steps.push(DEDUPE_LABEL[state.dedupe]);
    if (state.sort !== "off" && SORT_LABEL[state.sort]) steps.push(SORT_LABEL[state.sort]);
    el.routeClean.textContent = steps.length ? steps.join(" · ") : (stats.total > 0 ? "保持原样" : "等待输入");

    var isText = state.format === "txt";
    var viewIgnored = isViewIgnored();
    var out = (TARGET_LABEL[state.target] || state.target) + " · " + (FORMAT_LABEL[state.format] || state.format);
    if (!viewIgnored && state.view === "grouped") out += " · 分组视图";
    el.routeOut.textContent = out;
    el.routeStrip.classList.toggle("is-live", outputCount > 0);
  }

  function countOutputLines(text) {
    if (!text) return 0;
    var lines = text.split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    return lines.length;
  }

  function renderCodeGutter(text) {
    var count = countOutputLines(text);
    if (count === 0) {
      el.codeGutter.textContent = "";
      return;
    }
    var numbers = [];
    for (var i = 1; i <= count; i++) numbers.push(String(i));
    el.codeGutter.textContent = numbers.join("\n");
  }

  function appendSpan(parent, text, className) {
    if (!text) return;
    if (!className) {
      parent.appendChild(document.createTextNode(text));
      return;
    }
    var span = document.createElement("span");
    span.className = className;
    span.textContent = text;
    parent.appendChild(span);
  }

  // 仅用文本节点拼装着色片段，保证预览的 textContent 与导出内容逐字节一致。
  function renderHighlightedCode(text) {
    var frag = document.createDocumentFragment();
    var lines = text.split("\n");
    for (var i = 0; i < lines.length; i++) {
      highlightLine(frag, lines[i]);
      if (i < lines.length - 1) frag.appendChild(document.createTextNode("\n"));
    }
    el.preview.textContent = "";
    el.preview.appendChild(frag);
  }

  function highlightLine(frag, line) {
    var indent = line.match(/^[ \t]*/)[0];
    var rest = line.slice(indent.length);
    if (!rest) return;

    // 注释：// 为 JS 注释；# ip-routes: 是文件头，# 地区 是分组标题
    if (rest.slice(0, 2) === "//") {
      appendSpan(frag, indent, "");
      appendSpan(frag, "//", "tok-punct");
      appendSpan(frag, rest.slice(2), "tok-comment");
      return;
    }
    if (rest.charAt(0) === "#") {
      appendSpan(frag, indent, "");
      appendSpan(frag, "#", "tok-punct");
      var comment = rest.slice(1);
      appendSpan(frag, comment, /^\s*ip-routes:/.test(comment) ? "tok-comment" : "tok-region");
      return;
    }

    // Clash 规则行（TXT 或 YAML 列表）
    if (state.target === TARGET.CLASH && (state.format === "txt" || state.format === "yaml")) {
      var rule = rest.match(/^(-\s+)?((?:IP-CIDR6?|DOMAIN(?:-SUFFIX|-KEYWORD)?),.*)$/);
      if (rule) {
        appendSpan(frag, indent, "");
        if (rule[1]) {
          appendSpan(frag, "-", "tok-punct");
          appendSpan(frag, rule[1].slice(1), "");
        }
        highlightClashRule(frag, rule[2]);
        return;
      }
    }

    if (state.target === TARGET.PLAIN && state.format === "txt") {
      appendSpan(frag, indent, "");
      if (rest.indexOf(",") >= 0) highlightCommaLine(frag, rest);
      else highlightHostLine(frag, rest);
      return;
    }

    if (state.target === TARGET.V2RAY && state.format === "txt") {
      appendSpan(frag, indent, "");
      var matcher = rest.match(/^(full:|domain:|keyword:)(.*)$/);
      if (matcher) {
        appendSpan(frag, matcher[1], "tok-type");
        highlightHostLine(frag, matcher[2]);
      } else {
        highlightHostLine(frag, rest);
      }
      return;
    }

    if (state.format === "json" || state.format === "js") {
      appendSpan(frag, indent, "");
      if (state.format === "js") {
        var wrap = rest.match(/^(export default|module\.exports =|const ipRoutes =)(\s*)(.*)$/);
        if (wrap) {
          appendSpan(frag, wrap[1], "tok-keyword");
          appendSpan(frag, wrap[2], "");
          highlightJsonLike(frag, wrap[3]);
          return;
        }
      }
      highlightJsonLike(frag, rest);
      return;
    }

    if (state.format === "yaml") {
      highlightYamlLine(frag, indent, rest);
      return;
    }

    appendSpan(frag, line, "");
  }

  function highlightClashRule(frag, text) {
    var parts = text.split(",");
    appendSpan(frag, parts[0], "tok-type");
    for (var i = 1; i < parts.length; i++) {
      appendSpan(frag, ",", "tok-punct");
      var cls = i === 1 ? "tok-host" : i === 2 ? "tok-policy" : "tok-flag";
      appendSpan(frag, parts[i], cls);
    }
  }

  function highlightHostLine(frag, text) {
    var lead = text.match(/^\s*/)[0];
    var trail = text.match(/\s*$/)[0];
    var body = text.slice(lead.length, text.length - trail.length);
    if (!body) {
      appendSpan(frag, text, "");
      return;
    }
    var hash = body.indexOf("#");
    var main = hash >= 0 ? body.slice(0, hash) : body;
    var region = hash >= 0 ? body.slice(hash) : "";
    var colon = main.lastIndexOf(":");
    var host = main;
    var port = "";
    if (colon > 0 && /^\d+$/.test(main.slice(colon + 1))) {
      host = main.slice(0, colon);
      port = main.slice(colon);
    }
    appendSpan(frag, lead, "");
    appendSpan(frag, host, "tok-host");
    appendSpan(frag, port, "tok-port");
    appendSpan(frag, region, "tok-region");
    appendSpan(frag, trail, "");
  }

  function highlightCommaLine(frag, text) {
    var parts = text.split(",");
    var hasType = parts.length > 1 && (parts[0] === "IP" || parts[0] === "DOMAIN");
    var hasAction = hasType && state.syntax === "typed_action" && parts.length >= 3;
    for (var i = 0; i < parts.length; i++) {
      if (i > 0) appendSpan(frag, ",", "tok-punct");
      if (i === 0 && hasType) appendSpan(frag, parts[i], "tok-type");
      else if (hasAction && i === parts.length - 1) appendSpan(frag, parts[i], "tok-policy");
      else highlightHostLine(frag, parts[i]);
    }
  }

  function highlightJsonLike(frag, text) {
    var re = /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b/g;
    var last = 0;
    var m;
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) appendSpan(frag, text.slice(last, m.index), "");
      if (m[1] !== undefined) {
        if (m[2]) {
          appendSpan(frag, m[1], "tok-key");
          var colon = m[2].indexOf(":");
          appendSpan(frag, m[2].slice(0, colon), "");
          appendSpan(frag, ":", "tok-punct");
        } else {
          appendSpan(frag, m[1], "tok-string");
        }
      } else if (m[3] !== undefined) {
        appendSpan(frag, m[3], "tok-number");
      } else {
        appendSpan(frag, m[4], "tok-bool");
      }
      last = re.lastIndex;
    }
    if (last < text.length) appendSpan(frag, text.slice(last), "");
  }

  function findYamlColon(text) {
    var quote = "";
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (quote) {
        if (quote === "\"" && ch === "\\") { i++; continue; }
        if (ch === quote) quote = "";
        continue;
      }
      if (ch === "\"" || ch === "'") { quote = ch; continue; }
      if (ch === ":") {
        var next = text.charAt(i + 1);
        return next === "" || next === " " || next === "\t" ? i : -1;
      }
    }
    return -1;
  }

  function appendYamlValue(frag, text) {
    var lead = text.match(/^[ \t]*/)[0];
    appendSpan(frag, lead, "");
    var value = text.slice(lead.length);
    if (!value) return;
    if (value.charAt(0) === '"' || value.charAt(0) === "'") {
      highlightJsonLike(frag, value);
    } else if (/^-?\d+(?:\.\d+)?$/.test(value)) {
      appendSpan(frag, value, "tok-number");
    } else if (/^(?:true|false|null)$/.test(value)) {
      appendSpan(frag, value, "tok-bool");
    } else {
      appendSpan(frag, value, "tok-host");
    }
  }

  function highlightYamlLine(frag, indent, rest) {
    var colon = findYamlColon(rest);
    if (colon >= 0) {
      var left = rest.slice(0, colon);
      var right = rest.slice(colon + 1);
      var item = left.match(/^(-\s+)?(.*)$/);
      appendSpan(frag, indent, "");
      if (item[1]) {
        appendSpan(frag, "-", "tok-punct");
        appendSpan(frag, item[1].slice(1), "");
      }
      appendSpan(frag, item[2], "tok-key");
      appendSpan(frag, ":", "tok-punct");
      appendYamlValue(frag, right);
      return;
    }
    appendSpan(frag, indent, "");
    var dash = rest.match(/^(-\s+)(.*)$/);
    if (dash) {
      appendSpan(frag, "-", "tok-punct");
      appendSpan(frag, dash[1].slice(1), "");
      var item = dash[2];
      // v2ray 的 ip 列表是不带引号的裸地址，整段按 host 着色，避免把 IPv4 拆成数字片段
      if (item.charAt(0) !== '"' && item.charAt(0) !== "'" && /^[0-9A-Za-z*.:_-]+$/.test(item)) {
        highlightHostLine(frag, item);
      } else {
        highlightJsonLike(frag, item);
      }
    } else {
      highlightJsonLike(frag, rest);
    }
  }

  function showOption(field, visible) {
    field.disabled = !visible;
    field.closest("[data-option]").hidden = !visible;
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
    var viewIgnored = isViewIgnored();
    var typedSyntax = state.syntax === "typed" || state.syntax === "typed_action";

    el.syntaxSelect.value = state.syntax;
    el.typeTokenSelect.value = state.typeToken;
    el.jsStyleSelect.value = state.jsStyle;
    el.domainMatchSelect.value = state.domainMatch;
    el.dedupeSelect.value = state.dedupe;
    el.sortSelect.value = state.sort;
    el.headerToggle.checked = state.header;
    el.noResolveToggle.checked = state.noResolve;

    var showSyntax = isPlain && isText;
    var showTypeToken = showSyntax && typedSyntax;
    var showJsStyle = state.format === "js";
    var showDomainMatch = !isPlain;
    showOption(el.syntaxSelect, showSyntax);
    showOption(el.typeTokenSelect, showTypeToken);
    showOption(el.jsStyleSelect, showJsStyle);
    showOption(el.domainMatchSelect, showDomainMatch);
    var hasAction = isPlain && isText && state.syntax === "typed_action";
    var showPolicy = isClash || (isV2ray && !isText) || hasAction;
    var showNoResolve = isClash;
    var showHeader = state.format !== "json";
    var hasAdvanced = showSyntax || showTypeToken || showJsStyle || showDomainMatch || showPolicy || showNoResolve || showHeader;
    showOption(el.policyInput, showPolicy);
    el.policyLabel.textContent = isClash ? "策略（第 3 列）" : isV2ray ? "出站标签 outboundTag" : "动作 ACTION";
    showOption(el.noResolveToggle, showNoResolve);
    el.headerToggle.disabled = !showHeader;
    el.headerToggle.closest('[data-option=\"header\"]').hidden = el.headerToggle.disabled;
    el.headerHint.hidden = !el.headerToggle.disabled;
    el.advancedOptions.hidden = !hasAdvanced;
    if (!hasAdvanced) el.advancedOptions.open = false;

    var summary = [];
    if (showSyntax) summary.push("行语法 " + (SYNTAX_LABEL[state.syntax] || state.syntax));
    if (showTypeToken) summary.push("类型词 " + (TYPE_TOKEN_LABEL[state.typeToken] || state.typeToken));
    if (showJsStyle) summary.push("JS 风格 " + (JS_STYLE_LABEL[state.jsStyle] || state.jsStyle));
    if (showDomainMatch) summary.push("域名 " + (DOMAIN_MATCH_LABEL[state.domainMatch] || state.domainMatch));
    if (showPolicy) {
      summary.push((isClash ? "策略 " : isV2ray ? "出站 " : "动作 ") + effectivePolicy());
    }
    if (showNoResolve) summary.push("no-resolve " + (state.noResolve ? "开" : "关"));
    if (showHeader) summary.push("注释 " + (state.header ? "开" : "关"));
    var summaryText = summary.join(" · ");
    el.advancedSummaryNote.textContent = summaryText;
    el.advancedSummaryNote.title = summaryText;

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
    updateRouteSummary(state.outputCount);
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

    var name = core.fileNameFor(state.format, effectiveView(), state.target);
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
          syncControls();
          renderPreview();
        });
      })(groups[i]);
    }
  }

  function loadExampleData() {
    el.input.value = EXAMPLE_TEXT;
    reparse();
    el.input.focus();
    toast("已载入示例数据", "ok");
  }

  function bind() {
    el.input.addEventListener("input", function () {
      // 等待本轮解析时，避免复制或下载上一轮结果。
      el.clearInput.disabled = !el.input.value;
      el.copyBtn.disabled = el.downloadBtn.disabled = true;
      window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(reparse, DEBOUNCE_MS);
    });

    el.loadExample.addEventListener("click", loadExampleData);
    el.preview.addEventListener("scroll", function () {
      el.codeGutter.scrollTop = el.preview.scrollTop;
    }, { passive: true });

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
      syncControls();
      renderPreview();
    });

    el.jsStyleSelect.addEventListener("change", function () {
      state.jsStyle = el.jsStyleSelect.value;
      syncControls();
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
      syncControls();
      renderPreview();
    });

    el.policyInput.addEventListener("input", function () {
      state.policy = el.policyInput.value;
      syncControls();
      renderPreview();
    });

    el.noResolveToggle.addEventListener("change", function () {
      state.noResolve = el.noResolveToggle.checked;
      syncControls();
      renderPreview();
    });

    el.headerToggle.addEventListener("change", function () {
      state.header = el.headerToggle.checked;
      syncControls();
      renderPreview();
    });

    el.copyBtn.addEventListener("click", copyOutput);
    el.downloadBtn.addEventListener("click", downloadOutput);

    el.themeToggle.addEventListener("click", function () {
      var next = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
      applyTheme(next);
      writeTheme(next);
    });

    // 其他已打开的页面（如登录页）切换主题时，通过 storage 事件实时跟随
    window.addEventListener("storage", handleThemeStorage);
    window.addEventListener("pageshow", function (event) {
      if (event.persisted) applyTheme(readTheme() || "light");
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
    el.srStatus = byId("srStatus");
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
    el.advancedSummaryNote = byId("advancedSummaryNote");
    el.viewButtons = document.querySelectorAll('[data-group="view"] button[data-value]');
    el.fileName = byId("fileName");
    el.preview = byId("preview");
    el.previewEmpty = byId("previewEmpty");
    el.previewTitle = byId("previewTitle");
    el.previewDesc = byId("previewDesc");
    el.copyBtn = byId("copyBtn");
    el.downloadBtn = byId("downloadBtn");
    el.toast = byId("toast");
    el.mixMeter = byId("mixMeter");
    el.railIpCount = byId("railIpCount");
    el.railDomainCount = byId("railDomainCount");
    el.routeStrip = byId("routeStrip");
    el.routeInput = byId("routeInput");
    el.routeClean = byId("routeClean");
    el.routeOut = byId("routeOut");
    el.codeShell = byId("codeShell");
    el.codeGutter = byId("codeGutter");
    el.outputMeta = byId("outputMeta");

    applyTheme(readTheme() || "light");
    bind();
    syncControls();
    reparse();
  }

  init();
})();
