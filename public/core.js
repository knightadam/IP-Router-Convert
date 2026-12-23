/*!
 * core.js — IP 路由表解析与序列化核心
 * 经典脚本：挂载全局 window.IPRouter；同时支持 CommonJS require（供单元测试使用）。
 * 无任何依赖、无网络请求。
 * 输入：换行或英文逗号分隔；每条形如 host / host:port / host:port#地区，
 * host 可以是 IPv4 或域名（含 *.example.com 通配）；行首 # 为地区分段标题。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module && module.exports) module.exports = api;
  if (root) root.IPRouter = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var VERSION = "1.0.0";

  var SYNTAX = {
    IP: "ip",
    IP_PORT: "ip_port",
    IP_PORT_REGION: "ip_port_region",
    COMMA_LINE: "comma_line",
    COMMA_INLINE: "comma_inline",
    TYPED: "typed",
    TYPED_ACTION: "typed_action"
  };
  var SYNTAX_VALUES = [
    SYNTAX.IP,
    SYNTAX.IP_PORT,
    SYNTAX.IP_PORT_REGION,
    SYNTAX.COMMA_LINE,
    SYNTAX.COMMA_INLINE,
    SYNTAX.TYPED,
    SYNTAX.TYPED_ACTION
  ];
  // 只输出 host 的布局（不携带端口/地区）
  var HOST_ONLY_SYNTAX = [SYNTAX.IP, SYNTAX.COMMA_LINE, SYNTAX.COMMA_INLINE, SYNTAX.TYPED, SYNTAX.TYPED_ACTION];
  var TYPE_TOKEN = { AUTO: "auto", DOMAIN: "DOMAIN", IP: "IP" };
  var DEFAULT_ACTION = "DIRECT";
  var TARGET = { PLAIN: "plain", CLASH: "clash", V2RAY: "v2ray" };
  var DEDUPE = { OFF: "off", HOST: "host", HOST_PORT: "host_port", FULL: "full" };
  var SORT = { OFF: "off", HOST_ASC: "host_asc", HOST_DESC: "host_desc", REGION: "region" };
  var DOMAIN_MATCH = { EXACT: "exact", SUFFIX: "suffix", KEYWORD: "keyword" };
  var WILDCARD_PREFIX_STR = "*.";
  var FORMAT = { TXT: "txt", JSON: "json", YAML: "yaml", JS: "js" };
  var VIEW = { FLAT: "flat", GROUPED: "grouped" };
  var JS_STYLE = { ESM: "esm", CJS: "cjs", VAR: "var" };
  var UNGROUPED_LABEL = "未分组";
  var REGION_JSON_MARK = "ip-routes-region-json:";

  var ERR = {
    BAD_HOST: "BAD_HOST",
    EMPTY_PORT: "EMPTY_PORT",
    BAD_PORT: "BAD_PORT",
    PORT_RANGE: "PORT_RANGE",
    EMPTY_BODY: "EMPTY_BODY"
  };

  var KIND = { IP: "ip", DOMAIN: "domain" };
  var WILDCARD_PREFIX = "*.";
  var HOST_MAX = 253;
  var LABEL_MAX = 63;

  /* ---------------- 校验 ---------------- */

  function isIPv4(s) {
    var parts = s.split(".");
    if (parts.length !== 4) return false;
    for (var i = 0; i < 4; i++) {
      if (!/^(0|[1-9]\d{0,2})$/.test(parts[i])) return false;
      if (Number(parts[i]) > 255) return false;
    }
    return true;
  }

  function isDomainLabel(label) {
    if (label.length < 1 || label.length > LABEL_MAX) return false;
    if (!/^[A-Za-z0-9]$/.test(label.charAt(0))) return false;
    if (!/^[A-Za-z0-9]$/.test(label.charAt(label.length - 1))) return false;
    return /^[A-Za-z0-9-]+$/.test(label);
  }

  function isDomain(s) {
    var body = s;
    if (body.slice(0, 2) === WILDCARD_PREFIX) body = body.slice(2);
    else if (body.charAt(0) === "*") return false;
    if (!body || body.length > HOST_MAX) return false;
    // 纯数字点串按 IP 处理，避免把 1.2.3 / 999.1.1.1 这类残缺 IP 当成域名放行
    if (/^[0-9.]+$/.test(body)) return false;
    var labels = body.split(".");
    for (var i = 0; i < labels.length; i++) {
      if (!isDomainLabel(labels[i])) return false;
    }
    return true;
  }

  function classifyHost(host) {
    if (isIPv4(host)) return KIND.IP;
    if (isDomain(host)) return KIND.DOMAIN;
    return null;
  }

  /* ---------------- 解析 ---------------- */

  function makeError(line, raw, code, message) {
    return { line: line, raw: raw, code: code, message: message };
  }

  function parseLine(trimmed, lineNo, raw, sectionRegion) {
    var body = trimmed;
    var region = null;

    var hash = trimmed.indexOf("#");
    if (hash >= 0) {
      body = trimmed.slice(0, hash).trim();
      region = trimmed.slice(hash + 1).trim() || null;
    }
    if (!body) {
      return { error: makeError(lineNo, raw, ERR.EMPTY_BODY, "缺少 IP 地址") };
    }

    var host = body;
    var port = null;
    var colon = body.lastIndexOf(":");
    if (colon >= 0) {
      host = body.slice(0, colon).trim();
      var portText = body.slice(colon + 1).trim();
      if (portText === "") {
        return { error: makeError(lineNo, raw, ERR.EMPTY_PORT, "冒号后缺少端口") };
      }
      if (!/^\d+$/.test(portText)) {
        return { error: makeError(lineNo, raw, ERR.BAD_PORT, "端口不是数字：" + portText) };
      }
      port = Number(portText);
      if (port < 1 || port > 65535) {
        return { error: makeError(lineNo, raw, ERR.PORT_RANGE, "端口需在 1-65535 之间：" + portText) };
      }
    }

    var kind = classifyHost(host);
    if (!kind) {
      return {
        error: makeError(
          lineNo,
          raw,
          ERR.BAD_HOST,
          "既不是合法 IPv4 也不是合法域名：" + (host || "(空)")
        )
      };
    }

    return {
      entry: {
        host: host,
        port: port,
        region: region !== null ? region : sectionRegion,
        kind: kind,
        line: lineNo,
        raw: raw
      }
    };
  }

  function parse(text) {
    var source = text === null || text === undefined ? "" : String(text);
    var lines = source.split(/\r\n|\r|\n/);
    var entries = [];
    var errors = [];
    var sectionRegion = null;

    for (var i = 0; i < lines.length; i++) {
      var lineNo = i + 1;
      // 一行可以包含多条：英文逗号同样是条目分隔符
      var tokens = lines[i].split(",");
      for (var t = 0; t < tokens.length; t++) {
        var token = tokens[t].trim();
        if (token === "") continue;
        if (token.charAt(0) === "#") {
          var comment = token.slice(1).trim();
          if (comment.indexOf(REGION_JSON_MARK) === 0) {
            try {
              var decodedRegion = JSON.parse(comment.slice(REGION_JSON_MARK.length).trim());
              if (decodedRegion === null || typeof decodedRegion === "string") {
                sectionRegion = decodedRegion;
                continue;
              }
            } catch (err) {
              // Keep malformed marker text as a normal user region below.
            }
          }
          if (isHeaderComment(comment)) continue;
          // 分组视图把无地区条目归入「未分组」，重新导入时还原为无地区
          sectionRegion = !comment || comment === UNGROUPED_LABEL ? null : comment;
          continue;
        }
        var res = parseLine(token, lineNo, token, sectionRegion);
        if (res.entry) entries.push(res.entry);
        else errors.push(res.error);
      }
    }

    return { entries: entries, errors: errors, stats: buildStats(entries, errors) };
  }

  function buildStats(entries, errors) {
    var withPort = 0;
    var withRegion = 0;
    var withIp = 0;
    var withDomain = 0;
    var seen = Object.create(null);
    var regions = 0;
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (e.kind === KIND.DOMAIN) withDomain++;
      else withIp++;
      if (e.port !== null) withPort++;
      if (e.region !== null) {
        withRegion++;
        if (!seen[e.region]) {
          seen[e.region] = true;
          regions++;
        }
      }
    }
    return {
      total: entries.length + errors.length,
      valid: entries.length,
      invalid: errors.length,
      withPort: withPort,
      withRegion: withRegion,
      withIp: withIp,
      withDomain: withDomain,
      regions: regions
    };
  }

  /* ---------------- 分组 ---------------- */

  function groupByRegion(entries) {
    var order = [];
    var bucket = Object.create(null);
    for (var i = 0; i < entries.length; i++) {
      var label = entries[i].region === null ? UNGROUPED_LABEL : entries[i].region;
      if (!bucket[label]) {
        bucket[label] = [];
        order.push(label);
      }
      bucket[label].push(entries[i]);
    }
    var groups = [];
    for (var j = 0; j < order.length; j++) {
      groups.push({ label: order[j], entries: bucket[order[j]] });
    }
    return groups;
  }

  /* ---------------- 去重 ---------------- */

  var DEDUPE_MODES = [DEDUPE.HOST, DEDUPE.HOST_PORT, DEDUPE.FULL];

  function dedupeKey(entry, mode) {
    // 域名大小写不敏感；IP 本来就是数字，不受影响
    var host = entry.host.toLowerCase();
    if (mode === DEDUPE.HOST) return host;
    var key = host + "\u0000" + (entry.port === null ? "" : String(entry.port));
    if (mode === DEDUPE.HOST_PORT) return key;
    return key + "\u0000" + (entry.region === null ? "" : entry.region);
  }

  function dedupe(entries, mode) {
    var list = entries || [];
    if (DEDUPE_MODES.indexOf(mode) < 0) {
      return { entries: list.slice(), removed: 0 };
    }
    var seen = Object.create(null);
    var kept = [];
    var removed = 0;
    for (var i = 0; i < list.length; i++) {
      var key = dedupeKey(list[i], mode);
      if (seen[key] === true) {
        removed++;
        continue;
      }
      seen[key] = true;
      kept.push(list[i]);
    }
    return { entries: kept, removed: removed };
  }

  /* ---------------- 排序 ---------------- */

  function ipToInt(host) {
    var parts = host.split(".");
    if (parts.length !== 4) return null;
    var value = 0;
    for (var i = 0; i < 4; i++) {
      if (!/^\d{1,3}$/.test(parts[i])) return null;
      var n = Number(parts[i]);
      if (n > 255) return null;
      value = value * 256 + n;
    }
    return value;
  }

  // IP 按数值比较，域名按小写字母序；混排时 IP 在前
  function compareHost(a, b) {
    var ia = ipToInt(a.host);
    var ib = ipToInt(b.host);
    if (ia !== null && ib !== null) return ia - ib;
    if (ia !== null) return -1;
    if (ib !== null) return 1;
    var la = a.host.toLowerCase();
    var lb = b.host.toLowerCase();
    if (la === lb) return 0;
    return la < lb ? -1 : 1;
  }

  function compareRegion(a, b) {
    var ra = a.region === null ? "" : a.region;
    var rb = b.region === null ? "" : b.region;
    if (ra !== rb) return ra < rb ? -1 : 1;
    return compareHost(a, b);
  }

  function sortEntries(entries, mode) {
    var list = (entries || []).slice();
    if (mode === SORT.HOST_ASC) list.sort(compareHost);
    else if (mode === SORT.HOST_DESC) list.sort(function (a, b) { return compareHost(b, a); });
    else if (mode === SORT.REGION) list.sort(compareRegion);
    return list;
  }

  /* ---------------- 行语法 ---------------- */

  function toSyntaxLine(entry, syntax) {
    if (syntax === SYNTAX.IP) return entry.host;
    if (syntax === SYNTAX.IP_PORT) {
      return entry.port !== null ? entry.host + ":" + entry.port : entry.host;
    }
    if (syntax === SYNTAX.IP_PORT_REGION) {
      var base = entry.host;
      if (entry.port !== null) base += ":" + entry.port;
      if (entry.region !== null) base += "#" + entry.region;
      return base;
    }
    // 其余布局只输出 host（端口/地区不携带）
    return entry.host;
  }

  /* ---------------- 序列化 ---------------- */

  function normalizeOptions(options) {
    var o = options || {};
    var format = Object.prototype.hasOwnProperty.call(FORMAT, String(o.format).toUpperCase()) ? o.format : null;
    if ([FORMAT.TXT, FORMAT.JSON, FORMAT.YAML, FORMAT.JS].indexOf(o.format) < 0) format = FORMAT.TXT;
    var view = o.view === VIEW.GROUPED ? VIEW.GROUPED : VIEW.FLAT;
    var syntax = SYNTAX_VALUES.indexOf(o.syntax) >= 0 ? o.syntax : SYNTAX.IP_PORT_REGION;
    var typeToken = o.typeToken === TYPE_TOKEN.DOMAIN || o.typeToken === TYPE_TOKEN.IP
      ? o.typeToken
      : TYPE_TOKEN.AUTO;
    var policySource = typeof o.policy === "string" ? o.policy : typeof o.action === "string" ? o.action : "";
    var policy = DEFAULT_ACTION;
    if (policySource) {
      var cleanedPolicy = policySource.replace(/[,\r\n]+/g, "").trim();
      if (cleanedPolicy) policy = cleanedPolicy;
    }
    var target = [TARGET.CLASH, TARGET.V2RAY].indexOf(o.target) >= 0 ? o.target : TARGET.PLAIN;
    var domainMatch = [DOMAIN_MATCH.SUFFIX, DOMAIN_MATCH.KEYWORD].indexOf(o.domainMatch) >= 0
      ? o.domainMatch
      : DOMAIN_MATCH.EXACT;
    var jsStyle = [JS_STYLE.ESM, JS_STYLE.CJS, JS_STYLE.VAR].indexOf(o.jsStyle) >= 0
      ? o.jsStyle
      : JS_STYLE.ESM;
    return {
      format: format,
      view: view,
      syntax: syntax,
      jsStyle: jsStyle,
      typeToken: typeToken,
      policy: policy,
      action: policy,
      target: target,
      domainMatch: domainMatch,
      noResolve: Boolean(o.noResolve),
      header: o.header === undefined ? true : Boolean(o.header)
    };
  }

  function toRecord(entry) {
    var rec = { host: entry.host };
    if (entry.port !== null) rec.port = entry.port;
    if (entry.region !== null) rec.region = entry.region;
    rec.kind = entry.kind;
    return rec;
  }

  function payloadOf(entries, view) {
    if (view !== VIEW.GROUPED) return entries.map(toRecord);
    var groups = groupByRegion(entries);
    // 地区名来自用户输入，不能让 __proto__ / constructor 等键改变对象行为。
    var obj = Object.create(null);
    for (var i = 0; i < groups.length; i++) {
      obj[groups[i].label] = groups[i].entries.map(toRecord);
    }
    return obj;
  }

  var HEADER_MARK = "ip-routes:";

  function summaryLine(entries, opts) {
    var shape = opts.view === VIEW.GROUPED ? "按地区分组" : "扁平列表";
    return HEADER_MARK + " " + shape + " · 共 " + entries.length + " 条";
  }

  function isHeaderComment(text) {
    return text.toLowerCase().indexOf(HEADER_MARK) === 0;
  }

  function typeTokenOf(entry, opts) {
    if (opts.typeToken === TYPE_TOKEN.DOMAIN) return TYPE_TOKEN.DOMAIN;
    if (opts.typeToken === TYPE_TOKEN.IP) return TYPE_TOKEN.IP;
    return entry.kind === KIND.DOMAIN ? TYPE_TOKEN.DOMAIN : TYPE_TOKEN.IP;
  }

  function lineFor(entry, opts) {
    if (opts.syntax === SYNTAX.TYPED) return typeTokenOf(entry, opts) + "," + entry.host;
    if (opts.syntax === SYNTAX.TYPED_ACTION) {
      return typeTokenOf(entry, opts) + "," + entry.host + "," + opts.policy;
    }
    return toSyntaxLine(entry, opts.syntax);
  }

  function toTxt(entries, opts) {
    var blocks =
      opts.view === VIEW.GROUPED
        ? groupTxtByRegion(entries)
        : [{ label: null, entries: entries }];
    var body = [];
    var i;

    if (opts.syntax === SYNTAX.COMMA_INLINE) {
      // 单行逗号分隔：扁平视图只有一行，分组视图每组一行
      for (i = 0; i < blocks.length; i++) {
        if (i > 0) body.push({ text: "", data: false });
        if (blocks[i].label !== null) body.push({ text: "# " + sectionLine(blocks[i].label, blocks[i].entries[0].region === null), data: false });
        body.push({ text: hostsOf(blocks[i].entries).join(","), data: true });
      }
    } else {
      for (i = 0; i < blocks.length; i++) {
        var grouped = blocks[i].label !== null;
        if (grouped && (i > 0 || opts.header)) body.push({ text: "", data: false });
        if (grouped) body.push({ text: "# " + sectionLine(blocks[i].label, blocks[i].entries[0].region === null), data: false });
        for (var j = 0; j < blocks[i].entries.length; j++) {
          body.push({ text: lineFor(blocks[i].entries[j], opts), data: true });
        }
      }
      if (opts.syntax === SYNTAX.COMMA_LINE) {
        // 每行以逗号结尾，只有整份输出的最后一条不带逗号
        var last = -1;
        for (i = body.length - 1; i >= 0; i--) {
          if (body[i].data) { last = i; break; }
        }
        for (i = 0; i < body.length; i++) {
          if (body[i].data && i !== last) body[i].text += ",";
        }
      }
    }

    var out = [];
    if (opts.header) out.push("# " + summaryLine(entries, opts));
    for (i = 0; i < body.length; i++) out.push(body[i].text);
    return out.join("\n") + "\n";
  }

  function hostsOf(entries) {
    var hosts = [];
    for (var i = 0; i < entries.length; i++) hosts.push(entries[i].host);
    return hosts;
  }

  function sectionLine(label, ungrouped) {
    return !ungrouped && (label === UNGROUPED_LABEL || label.toLowerCase().indexOf(HEADER_MARK) === 0 || label.indexOf(REGION_JSON_MARK) === 0)
      ? REGION_JSON_MARK + " " + JSON.stringify(label)
      : label;
  }

  function groupTxtByRegion(entries) {
    var groups = [];
    var byRegion = new Map();
    for (var i = 0; i < entries.length; i++) {
      var region = entries[i].region;
      var group = byRegion.get(region);
      if (!group) {
        group = { region: region, label: region === null ? UNGROUPED_LABEL : region, entries: [] };
        groups.push(group);
        byRegion.set(region, group);
      }
      group.entries.push(entries[i]);
    }
    return groups;
  }

  function yamlScalar(value) {
    if (typeof value === "number") return String(value);
    var s = String(value);
    return JSON.stringify(s);
  }

  function toYaml(entries, opts) {
    var out = [];
    if (opts.header) out.push("# " + summaryLine(entries, opts));

    function emitRecord(rec, firstPrefix, restPrefix) {
      var keys = Object.keys(rec);
      for (var k = 0; k < keys.length; k++) {
        out.push((k === 0 ? firstPrefix : restPrefix) + keys[k] + ": " + yamlScalar(rec[keys[k]]));
      }
    }

    if (opts.view === VIEW.GROUPED) {
      var groups = groupByRegion(entries);
      for (var g = 0; g < groups.length; g++) {
        if (out.length > 0) out.push("");
        out.push(yamlScalar(groups[g].label) + ":");
        for (var i = 0; i < groups[g].entries.length; i++) {
          emitRecord(toRecord(groups[g].entries[i]), "  - ", "    ");
        }
      }
    } else {
      for (var j = 0; j < entries.length; j++) {
        emitRecord(toRecord(entries[j]), "- ", "  ");
      }
    }
    return out.join("\n") + "\n";
  }

  function toJson(entries, opts) {
    return JSON.stringify(payloadOf(entries, opts.view), null, 2) + "\n";
  }

  function toJs(entries, opts) {
    var json = JSON.stringify(payloadOf(entries, opts.view), null, 2);
    var body = json.indexOf('\"__proto__\":') >= 0 ? "JSON.parse(" + JSON.stringify(json) + ")" : json;
    var head = opts.header ? "// " + summaryLine(entries, opts) + "\n" : "";
    var decl;
    if (opts.jsStyle === JS_STYLE.CJS) decl = "module.exports = " + body + ";\n";
    else if (opts.jsStyle === JS_STYLE.VAR) decl = "const ipRoutes = " + body + ";\n";
    else decl = "export default " + body + ";\n";
    return head + decl;
  }

  /* ---------------- 路由规则目标（Clash / v2ray） ---------------- */

  function isWildcardHost(host) {
    return host.slice(0, 2) === WILDCARD_PREFIX_STR;
  }

  function bareDomain(host) {
    return isWildcardHost(host) ? host.slice(2) : host;
  }

  function clashLine(entry, opts) {
    if (entry.kind === KIND.DOMAIN) {
      var type;
      if (isWildcardHost(entry.host) || opts.domainMatch === DOMAIN_MATCH.SUFFIX) type = "DOMAIN-SUFFIX";
      else if (opts.domainMatch === DOMAIN_MATCH.KEYWORD) type = "DOMAIN-KEYWORD";
      else type = "DOMAIN";
      return type + "," + bareDomain(entry.host) + "," + opts.policy;
    }
    var line = "IP-CIDR," + entry.host + "/32," + opts.policy;
    if (opts.noResolve) line += ",no-resolve";
    return line;
  }

  function v2rayDomainToken(host, opts) {
    var bare = bareDomain(host);
    if (isWildcardHost(host) || opts.domainMatch === DOMAIN_MATCH.SUFFIX) return "domain:" + bare;
    if (opts.domainMatch === DOMAIN_MATCH.KEYWORD) return "keyword:" + bare;
    return "full:" + bare;
  }

  function v2rayTextLine(entry, opts) {
    return entry.kind === KIND.DOMAIN ? v2rayDomainToken(entry.host, opts) : entry.host;
  }

  function v2rayPayload(entries, opts) {
    var domains = [];
    var ips = [];
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].kind === KIND.DOMAIN) domains.push(v2rayDomainToken(entries[i].host, opts));
      else ips.push(entries[i].host);
    }
    var rules = [];
    if (domains.length) rules.push({ type: "field", domain: domains, outboundTag: opts.policy });
    if (ips.length) rules.push({ type: "field", ip: ips, outboundTag: opts.policy });
    return { routing: { rules: rules } };
  }

  function linesBlock(entries, opts, lineFn) {
    var blocks = opts.view === VIEW.GROUPED ? groupByRegion(entries) : [{ label: null, entries: entries }];
    var body = [];
    for (var i = 0; i < blocks.length; i++) {
      var grouped = blocks[i].label !== null;
      if (grouped && (i > 0 || opts.header)) body.push("");
      if (grouped) body.push("# " + sectionLine(blocks[i].label, blocks[i].entries[0].region === null));
      for (var j = 0; j < blocks[i].entries.length; j++) {
        body.push(lineFn(blocks[i].entries[j]));
      }
    }
    return body;
  }

  function withHeader(entries, opts, body) {
    var out = [];
    if (opts.header) out.push("# " + summaryLine(entries, opts));
    return out.concat(body);
  }

  function yamlify(value, indent, out) {
    var pad = "";
    for (var p = 0; p < indent; p++) pad += "  ";
    if (Array.isArray(value)) {
      if (value.length === 0) {
        out.push(pad + "[]");
        return;
      }
      for (var i = 0; i < value.length; i++) {
        var item = value[i];
        if (item !== null && typeof item === "object") {
          var sub = [];
          yamlify(item, indent + 1, sub);
          out.push(pad + "- " + sub[0].slice((indent + 1) * 2));
          for (var k = 1; k < sub.length; k++) out.push(sub[k]);
        } else {
          out.push(pad + "- " + yamlScalar(item));
        }
      }
      return;
    }
    if (value !== null && typeof value === "object") {
      var keys = Object.keys(value);
      if (keys.length === 0) {
        out.push(pad + "{}");
        return;
      }
      for (var j = 0; j < keys.length; j++) {
        var v = value[keys[j]];
        if (v !== null && typeof v === "object") {
          out.push(pad + keys[j] + ":");
          yamlify(v, indent + 1, out);
        } else {
          out.push(pad + keys[j] + ": " + yamlScalar(v));
        }
      }
      return;
    }
    out.push(pad + yamlScalar(value));
  }

  function jsWrap(payload, opts, summary) {
    var json = JSON.stringify(payload, null, 2);
    var body = json.indexOf('\"__proto__\":') >= 0 ? "JSON.parse(" + JSON.stringify(json) + ")" : json;
    var head = opts.header && summary ? "// " + summary + "\n" : "";
    if (opts.jsStyle === JS_STYLE.CJS) return head + "module.exports = " + body + ";\n";
    if (opts.jsStyle === JS_STYLE.VAR) return head + "const ipRoutes = " + body + ";\n";
    return head + "export default " + body + ";\n";
  }

  function structuredOutput(payload, entries, opts) {
    if (opts.format === FORMAT.JSON) return JSON.stringify(payload, null, 2) + "\n";
    if (opts.format === FORMAT.JS) return jsWrap(payload, opts, summaryLine(entries, opts));
    var out = [];
    if (opts.header) out.push("# " + summaryLine(entries, opts));
    yamlify(payload, 0, out);
    return out.join("\n") + "\n";
  }

  function serializeClash(entries, opts) {
    if (opts.format === FORMAT.TXT) {
      var lines = linesBlock(entries, opts, function (e) { return clashLine(e, opts); });
      return withHeader(entries, opts, lines).join("\n") + "\n";
    }
    var payload = { rules: entries.map(function (e) { return clashLine(e, opts); }) };
    return structuredOutput(payload, entries, opts);
  }

  function serializeV2ray(entries, opts) {
    if (opts.format === FORMAT.TXT) {
      var lines = linesBlock(entries, opts, function (e) { return v2rayTextLine(e, opts); });
      return withHeader(entries, opts, lines).join("\n") + "\n";
    }
    return structuredOutput(v2rayPayload(entries, opts), entries, opts);
  }

  function serialize(input, options) {
    var opts = normalizeOptions(options);
    var entries = Array.isArray(input) ? input : (input && input.entries) || [];
    if (entries.length === 0) return "";
    if (opts.target === TARGET.CLASH) return serializeClash(entries, opts);
    if (opts.target === TARGET.V2RAY) return serializeV2ray(entries, opts);
    if (opts.format === FORMAT.JSON) return toJson(entries, opts);
    if (opts.format === FORMAT.YAML) return toYaml(entries, opts);
    if (opts.format === FORMAT.JS) return toJs(entries, opts);
    return toTxt(entries, opts);
  }

  /* ---------------- 元信息 ---------------- */

  function fileNameFor(format, view, target) {
    var fmt = [FORMAT.TXT, FORMAT.JSON, FORMAT.YAML, FORMAT.JS].indexOf(format) >= 0 ? format : FORMAT.TXT;
    var shape = view === VIEW.GROUPED ? "grouped" : "flat";
    var prefix = target === TARGET.CLASH || target === TARGET.V2RAY ? "ip-rules-" + target : "ip-routes";
    return prefix + "-" + shape + "." + fmt;
  }

  function mimeFor(format) {
    if (format === FORMAT.JSON) return "application/json;charset=utf-8";
    if (format === FORMAT.YAML) return "application/yaml;charset=utf-8";
    if (format === FORMAT.JS) return "text/javascript;charset=utf-8";
    return "text/plain;charset=utf-8";
  }

  return {
    VERSION: VERSION,
    SYNTAX: SYNTAX,
    FORMAT: FORMAT,
    VIEW: VIEW,
    JS_STYLE: JS_STYLE,
    UNGROUPED_LABEL: UNGROUPED_LABEL,
    KIND: KIND,
    TYPE_TOKEN: TYPE_TOKEN,
    TARGET: TARGET,
    DOMAIN_MATCH: DOMAIN_MATCH,
    DEDUPE: DEDUPE,
    SORT: SORT,
    dedupe: dedupe,
    sortEntries: sortEntries,
    DEFAULT_ACTION: DEFAULT_ACTION,
    HOST_ONLY_SYNTAX: HOST_ONLY_SYNTAX,
    ERR: ERR,
    parse: parse,
    serialize: serialize,
    groupByRegion: groupByRegion,
    toSyntaxLine: toSyntaxLine,
    fileNameFor: fileNameFor,
    mimeFor: mimeFor
  };
});
