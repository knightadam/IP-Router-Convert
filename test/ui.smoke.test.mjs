import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { JSDOM } from "jsdom";

const dir = new URL("../public/", import.meta.url);
const read = (name) => readFileSync(new URL(name, dir), "utf8");

const html = read("index.html");
const coreSource = read("core.js");
const appSource = read("app.js");

// 独立的 core 实例（不依赖页面）
const sandbox = vm.createContext({});
vm.runInContext(coreSource, sandbox);
const core = sandbox.IPRouter;

function boot(url = "https://example.com/") {
  const dom = new JSDOM(html, { runScripts: "outside-only", url });
  const { window } = dom;
  window.eval(coreSource);
  window.eval(appSource);
  const doc = window.document;
  const $ = (id) => doc.getElementById(id);
  const click = (selector) => doc.querySelector(selector).click();
  const stat = () => ["statTotal", "statDomain", "statPort", "statRegion", "statRegions", "statInvalid"].map((id) => $(id).textContent);
  return { dom, window, doc, $, click, stat };
}

const tick = (ms) => new Promise((r) => setTimeout(r, ms));

async function type(page, text) {
  page.$("input").value = text;
  page.$("input").dispatchEvent(new page.window.Event("input", { bubbles: true }));
  await tick(200);
}

test("初始态：空预览、按钮禁用、统计归零", () => {
  const page = boot();
  assert.equal(page.$("lockBtn").hidden, false);
  assert.deepEqual(page.stat(), ["0", "0", "0", "0", "0", "0"]);
  assert.equal(page.$("preview").textContent, "");
  assert.equal(page.$("copyBtn").disabled, true);
  assert.equal(page.$("downloadBtn").disabled, true);
  assert.equal(page.$("previewEmpty").hidden, false);
  assert.equal(page.$("errorsEmpty").textContent, "等待输入");
  assert.equal(page.$("clearInput").disabled, true);
  assert.equal(page.$("fileName").textContent, "ip-routes-flat.txt");
  assert.equal(page.$("syntaxSelect").disabled, false);
  assert.equal(page.$("jsStyleSelect").disabled, true);
});

test("载入示例：统计与预览正确", () => {
  const page = boot();
  page.click("#loadExample");
  assert.deepEqual(page.stat(), ["6", "2", "4", "6", "4", "0"]);
  assert.equal(page.$("copyBtn").disabled, false);
  assert.equal(page.$("downloadBtn").disabled, false);
  assert.match(page.$("preview").textContent, /^# ip-routes: 扁平列表 · 共 6 条\n/);
  assert.equal(page.$("errorsEmpty").hidden, false);
  assert.equal(page.$("errorsEmpty").textContent, "已解析 6 条");
  assert.equal(page.$("errorsPanel").hidden, true);
});

test("替换输入时暂时停用导出，全部无效时提示修正错误", async () => {
  const page = boot();
  page.click("#loadExample");
  const pending = type(page, "999.1.1.1");
  page.click('[data-group="format"] button[data-value="json"]');
  assert.equal(page.$("copyBtn").disabled, true);
  assert.equal(page.$("downloadBtn").disabled, true);
  await pending;
  assert.equal(page.$("preview").hidden, true);
  assert.equal(page.$("previewTitle").textContent, "没有有效地址");
  assert.equal(page.$("errorsPanel").open, true);
  await type(page, "example.com");
  assert.equal(page.$("copyBtn").disabled, false);
  assert.equal(page.$("downloadBtn").disabled, false);
  assert.equal(page.$("errorsPanel").hidden, true);
  assert.equal(page.$("previewEmpty").hidden, true);
});

test("8 种格式 x 视图组合与 core 输出一致且非空", async () => {
  const page = boot();
  await type(page, "# 香港\n1.1.1.1\n2.2.2.2:80\n3.3.3.3:443#日本\n4.4.4.4");
  const parsed = core.parse(page.$("input").value);
  for (const format of ["txt", "json", "yaml", "js"]) {
    for (const view of ["flat", "grouped"]) {
      page.click('[data-group="format"] button[data-value="' + format + '"]');
      page.click('[data-group="view"] button[data-value="' + view + '"]');
      const shown = page.$("preview").textContent;
      const expected = core.serialize(parsed, { format, view, syntax: page.$("syntaxSelect").value, jsStyle: page.$("jsStyleSelect").value, header: page.$("headerToggle").checked });
      assert.ok(shown.length > 0, format + "/" + view + " 预览为空");
      assert.equal(shown, expected, format + "/" + view + " 与 core 不一致");
      assert.equal(page.$("fileName").textContent, core.fileNameFor(format, view));
      assert.equal(page.$("syntaxSelect").disabled, format !== "txt");
      assert.equal(page.$("jsStyleSelect").disabled, format !== "js");
    }
  }
});

test("txt 三种行语法产出不同", async () => {
  const page = boot();
  await type(page, "1.1.1.1\n2.2.2.2:80#香港");
  const outputs = {};
  for (const syntax of ["ip", "ip_port", "ip_port_region"]) {
    const select = page.$("syntaxSelect");
    select.value = syntax;
    select.dispatchEvent(new page.window.Event("change", { bubbles: true }));
    outputs[syntax] = page.$("preview").textContent;
  }
  assert.match(outputs.ip, /2\.2\.2\.2\n/);
  assert.match(outputs.ip_port, /2\.2\.2\.2:80\n/);
  assert.match(outputs.ip_port_region, /2\.2\.2\.2:80#香港\n/);
  assert.equal(new Set(Object.values(outputs)).size, 3);
});

test("非法行：面板列出行号与原因，且不影响其它行", async () => {
  const page = boot();
  await type(page, "1.2.3\n1.2.3.4:99999\n1.2.3.4:80");
  assert.deepEqual(page.stat(), ["3", "0", "1", "0", "0", "2"]);
  assert.equal(page.$("errorsPanel").hidden, false);
  assert.equal(page.$("errorsEmpty").hidden, true);
  assert.equal(page.$("errorsCount").textContent, "2");
  const rows = [...page.doc.querySelectorAll("#errorsList li")].map((li) => li.textContent);
  assert.equal(rows.length, 2);
  assert.match(rows[0], /第 1 行.*1\.2\.3.*既不是合法 IPv4 也不是合法域名/);
  assert.match(rows[1], /第 2 行.*99999.*端口需在 1-65535 之间/);
  assert.match(page.$("preview").textContent, /1\.2\.3\.4:80/);
  assert.doesNotMatch(page.$("preview").textContent, /99999/);
});

test("文件头开关与 JS 风格切换生效", async () => {
  const page = boot();
  await type(page, "1.1.1.1");
  page.click('[data-group="format"] button[data-value="txt"]');
  assert.match(page.$("preview").textContent, /^# ip-routes:/);
  page.$("headerToggle").checked = false;
  page.$("headerToggle").dispatchEvent(new page.window.Event("change", { bubbles: true }));
  assert.equal(page.$("preview").textContent, "1.1.1.1\n");

  page.click('[data-group="format"] button[data-value="js"]');
  page.$("headerToggle").checked = true;
  page.$("headerToggle").dispatchEvent(new page.window.Event("change", { bubbles: true }));
  const style = page.$("jsStyleSelect");
  style.value = "cjs";
  style.dispatchEvent(new page.window.Event("change", { bubbles: true }));
  assert.match(page.$("preview").textContent, /^\/\/ ip-routes:.*\nmodule\.exports = \[/s);
});

test("复制写入剪贴板并提示", async () => {
  const page = boot();
  await type(page, "1.1.1.1");
  let copied = null;
  Object.defineProperty(page.window.navigator, "clipboard", {
    value: { writeText: (text) => { copied = text; return Promise.resolve(); } },
    configurable: true,
  });
  page.click("#copyBtn");
  await tick(30);
  assert.equal(copied, page.$("preview").textContent);
  assert.match(page.$("toast").className, /is-visible/);
  assert.match(page.$("toast").textContent, /已复制到剪贴板/);
});

test("下载使用与预览一致的文件名和 MIME", async () => {
  const page = boot();
  await type(page, "1.1.1.1:80#香港");
  page.click('[data-group="format"] button[data-value="yaml"]');
  page.click('[data-group="view"] button[data-value="grouped"]');

  const seen = {};
  page.window.URL.createObjectURL = (blob) => { seen.type = blob.type; return "blob:mock"; };
  page.window.URL.revokeObjectURL = () => {};
  const realClick = page.window.HTMLAnchorElement.prototype.click;
  page.window.HTMLAnchorElement.prototype.click = function () {
    seen.download = this.download;
    seen.href = this.href;
  };
  page.click("#downloadBtn");
  page.window.HTMLAnchorElement.prototype.click = realClick;

  assert.equal(seen.download, "ip-routes-grouped.yaml");
  assert.equal(seen.download, page.$("fileName").textContent);
  assert.equal(seen.type, "application/yaml;charset=utf-8");
  assert.equal(seen.href, "blob:mock");
  assert.match(page.$("toast").textContent, /已开始下载 ip-routes-grouped\.yaml/);
});

test("清空输入回到空状态并禁用按钮", async () => {
  const page = boot();
  await type(page, "1.1.1.1");
  assert.equal(page.$("downloadBtn").disabled, false);
  page.click("#clearInput");
  assert.deepEqual(page.stat(), ["0", "0", "0", "0", "0", "0"]);
  assert.equal(page.$("downloadBtn").disabled, true);
  assert.equal(page.$("copyBtn").disabled, true);
  assert.equal(page.$("previewEmpty").hidden, false);
});

test("主题切换写入 localStorage 并更新文案", () => {
  const page = boot();
  const root = page.doc.documentElement;
  assert.equal(root.getAttribute("data-theme"), "light");
  page.click("#themeToggle");
  assert.equal(root.getAttribute("data-theme"), "dark");
  assert.equal(page.window.localStorage.getItem("ip-router-theme"), "dark");
  assert.equal(page.$("themeLabel").textContent, "浅色模式");
  assert.equal(page.doc.querySelector('meta[name="theme-color"]').content, "#090a0c");
  page.click("#themeToggle");
  assert.equal(root.getAttribute("data-theme"), "light");
  assert.equal(page.window.localStorage.getItem("ip-router-theme"), "light");
  assert.equal(page.doc.querySelector('meta[name="theme-color"]').content, "#f7f8f8");
});

test("登录页恢复深色主题，重新输入时移除上次的错误提示", () => {
  const dom = new JSDOM(read("login.html"), { runScripts: "outside-only", url: "https://example.com/login?e=1" });
  const { window } = dom;
  const doc = window.document;
  window.localStorage.setItem("ip-router-theme", "dark");
  for (const script of doc.scripts) window.eval(script.textContent);
  assert.equal(doc.documentElement.dataset.theme, "dark");
  assert.equal(doc.querySelector('meta[name="theme-color"]').content, "#090a0c");
  const input = doc.getElementById("password");
  assert.equal(input.getAttribute("aria-invalid"), "true");
  assert.equal(doc.getElementById("authError").hidden, false);
  input.dispatchEvent(new window.Event("input"));
  assert.equal(input.hasAttribute("aria-invalid"), false);
  assert.equal(doc.getElementById("authError").hidden, true);
  dom.window.close();
});

test("仅显示当前目标和文件格式可用的设置，切回 TXT 时保留设置", () => {
  const page = boot();
  const visible = (id) => !page.$(id).closest("[hidden]");
  const syntax = page.$("syntaxSelect");
  syntax.value = "typed_action";
  syntax.dispatchEvent(new page.window.Event("change"));
  assert.equal(visible("typeTokenSelect"), true);
  assert.equal(visible("policyInput"), true);
  page.click('[data-group="format"] button[data-value="json"]');
  for (const id of ["syntaxSelect", "typeTokenSelect", "headerToggle", "policyInput", "dropHint"]) {
    assert.equal(visible(id), false, id);
  }
  page.click('[data-group="target"] button[data-value="v2ray"]');
  assert.equal(visible("policyInput"), true);
  assert.equal(visible("viewGroup"), false);
  page.click('[data-group="format"] button[data-value="txt"]');
  assert.equal(visible("policyInput"), false);
  assert.equal(visible("viewGroup"), true);
  page.click('[data-group="target"] button[data-value="plain"]');
  assert.equal(visible("headerToggle"), true);
  assert.equal(visible("typeTokenSelect"), true);
  assert.equal(syntax.value, "typed_action");
});

test("逗号分隔的单行输入在界面中直接生效", async () => {
  const page = boot();
  await type(page, "1.1.1.1,2.2.2.2:80,3.3.3.3:443#香港");
  assert.deepEqual(page.stat(), ["3", "0", "2", "1", "1", "0"]);
  page.click('[data-group="format"] button[data-value="json"]');
  assert.deepEqual(JSON.parse(page.$("preview").textContent), [
    { host: "1.1.1.1", kind: "ip" },
    { host: "2.2.2.2", port: 80, kind: "ip" },
    { host: "3.3.3.3", port: 443, region: "香港", kind: "ip" },
  ]);
});

function pressedValue(page, group) {
  const btn = [...page.doc.querySelectorAll('[data-group="' + group + '"] button[data-value]')].find(
    (b) => b.getAttribute("aria-pressed") === "true"
  );
  return btn ? btn.getAttribute("data-value") : null;
}

function uiOptions(page) {
  return {
    target: pressedValue(page, "target"),
    format: pressedValue(page, "format"),
    view: pressedValue(page, "view"),
    syntax: page.$("syntaxSelect").value,
    jsStyle: page.$("jsStyleSelect").value,
    typeToken: page.$("typeTokenSelect").value,
    domainMatch: page.$("domainMatchSelect").value,
    policy: page.$("policyInput").value,
    noResolve: page.$("noResolveToggle").checked,
    header: page.$("headerToggle").checked,
  };
}

const ROUTE_INPUT = "203.0.113.10,example.com,*.cdn.example.com,198.51.100.7";

test("默认输出目标是纯列表，新控件按规则禁用", () => {
  const page = boot();
  assert.equal(pressedValue(page, "target"), "plain");
  assert.equal(page.$("syntaxSelect").disabled, false);
  assert.equal(page.$("domainMatchSelect").disabled, true);
  assert.equal(page.$("policyInput").disabled, true);
  assert.equal(page.$("noResolveToggle").disabled, true);
  assert.equal(page.$("typeTokenSelect").disabled, true);
  assert.equal(page.$("dropHint").hidden, true);
});

test("切到 Clash：控件启用矩阵正确", async () => {
  const page = boot();
  await type(page, ROUTE_INPUT);
  page.click('[data-group="target"] button[data-value="clash"]');
  assert.equal(pressedValue(page, "target"), "clash");
  assert.equal(page.$("syntaxSelect").disabled, true);
  assert.equal(page.$("domainMatchSelect").disabled, false);
  assert.equal(page.$("policyInput").disabled, false);
  assert.equal(page.$("noResolveToggle").disabled, false);
  assert.equal(page.$("dropHint").hidden, false);
  assert.equal(page.$("fileName").textContent, "ip-rules-clash-flat.txt");
  assert.match(page.$("preview").textContent, /IP-CIDR,203\.0\.113\.10\/32,DIRECT/);
  assert.match(page.$("preview").textContent, /DOMAIN-SUFFIX,cdn\.example\.com,DIRECT/);
});

test("Clash 后缀匹配 + no-resolve + 自定义策略", async () => {
  const page = boot();
  await type(page, ROUTE_INPUT);
  page.click('[data-group="target"] button[data-value="clash"]');
  const dm = page.$("domainMatchSelect");
  dm.value = "suffix";
  dm.dispatchEvent(new page.window.Event("change", { bubbles: true }));
  page.$("noResolveToggle").checked = true;
  page.$("noResolveToggle").dispatchEvent(new page.window.Event("change", { bubbles: true }));
  page.$("policyInput").value = "PROXY";
  page.$("policyInput").dispatchEvent(new page.window.Event("input", { bubbles: true }));
  const out = page.$("preview").textContent;
  assert.match(out, /IP-CIDR,203\.0\.113\.10\/32,PROXY,no-resolve/);
  assert.match(out, /DOMAIN-SUFFIX,example\.com,PROXY/);
  assert.doesNotMatch(out, /DOMAIN-SUFFIX,example\.com,PROXY,no-resolve/);
});

test("v2ray JSON 与预览一致，且结构化时视图被禁用", async () => {
  const page = boot();
  await type(page, ROUTE_INPUT);
  page.click('[data-group="target"] button[data-value="v2ray"]');
  page.click('[data-group="format"] button[data-value="json"]');
  const viewBtns = [...page.doc.querySelectorAll('[data-group="view"] button[data-value]')];
  assert.deepEqual(viewBtns.map((b) => b.disabled), [true, true]);
  const data = JSON.parse(page.$("preview").textContent);
  assert.deepEqual(data.routing.rules[0].domain, ["full:example.com", "domain:cdn.example.com"]);
  assert.deepEqual(data.routing.rules[1].ip, ["203.0.113.10", "198.51.100.7"]);
  assert.equal(data.routing.rules[0].outboundTag, "DIRECT");
  assert.equal(page.$("fileName").textContent, "ip-rules-v2ray-flat.json");
});

test("Clash 结构化输出同样禁用视图（regression）", async () => {
  const page = boot();
  await type(page, ROUTE_INPUT);
  page.click('[data-group="target"] button[data-value="clash"]');
  page.click('[data-group="format"] button[data-value="yaml"]');
  const viewBtns = [...page.doc.querySelectorAll('[data-group="view"] button[data-value]')];
  assert.deepEqual(viewBtns.map((b) => b.disabled), [true, true]);
  page.click('[data-group="format"] button[data-value="txt"]');
  const again = [...page.doc.querySelectorAll('[data-group="view"] button[data-value]')];
  assert.deepEqual(again.map((b) => b.disabled), [false, false]);
});

test("12 种 target x format 组合的预览与 core 逐字节一致", async () => {
  const page = boot();
  await type(page, ROUTE_INPUT + ",1.1.1.1:8443#香港");
  const parsed = core.parse(page.$("input").value);
  for (const target of ["plain", "clash", "v2ray"]) {
    page.click('[data-group="target"] button[data-value="' + target + '"]');
    for (const format of ["txt", "json", "yaml", "js"]) {
      page.click('[data-group="format"] button[data-value="' + format + '"]');
      for (const view of ["flat", "grouped"]) {
        const btns = [...page.doc.querySelectorAll('[data-group="view"] button[data-value]')];
        const viewBtn = btns.find((b) => b.getAttribute("data-value") === view);
        if (!viewBtn.disabled) viewBtn.click();
        const opts = uiOptions(page);
        const expected = core.serialize(parsed, opts);
        const label = target + "/" + format + "/" + view + " opts=" + JSON.stringify(opts);
        assert.equal(page.$("preview").textContent, expected, label);
        assert.equal(page.$("fileName").textContent, core.fileNameFor(opts.format, opts.view, opts.target), label);
      }
    }
  }
});

test("纯列表下 TYPE,IP 布局可选，类型词随之启用", async () => {
  const page = boot();
  await type(page, "1.1.1.1,example.com");
  page.click('[data-group="target"] button[data-value="plain"]');
  const sel = page.$("syntaxSelect");
  assert.deepEqual([...sel.options].map((o) => o.value), [
    "ip", "ip_port", "ip_port_region", "comma_line", "comma_inline", "typed", "typed_action",
  ]);
  // 用户点名的第一种与第五种布局必须可选
  sel.value = "comma_line";
  sel.dispatchEvent(new page.window.Event("change", { bubbles: true }));
  assert.equal(page.$("preview").textContent, "# ip-routes: 扁平列表 · 共 2 条\n1.1.1.1,\nexample.com\n");
  sel.value = "comma_inline";
  sel.dispatchEvent(new page.window.Event("change", { bubbles: true }));
  assert.equal(page.$("preview").textContent, "# ip-routes: 扁平列表 · 共 2 条\n1.1.1.1,example.com\n");
  sel.value = "typed";
  sel.dispatchEvent(new page.window.Event("change", { bubbles: true }));
  assert.equal(page.$("typeTokenSelect").disabled, false);
  assert.equal(page.$("preview").textContent, "# ip-routes: 扁平列表 · 共 2 条\nIP,1.1.1.1\nDOMAIN,example.com\n");
});

test("界面去重：按 host 生效并提示去掉多少条", async () => {
  const page = boot();
  await type(page, "1.1.1.1,1.1.1.1:443,EXAMPLE.COM,example.com:80");
  assert.equal(page.$("dedupeHint").hidden, true);
  const sel = page.$("dedupeSelect");
  sel.value = "host";
  sel.dispatchEvent(new page.window.Event("change", { bubbles: true }));
  assert.equal(page.$("dedupeHint").hidden, false);
  assert.match(page.$("dedupeHint").textContent, /已去重 2 条，实际输出 2 条（原始 4 条）/);
  // 文件头描述的是实际输出内容，因此用去重后的条数
  assert.equal(page.$("preview").textContent, "# ip-routes: 扁平列表 · 共 2 条\n1.1.1.1\nEXAMPLE.COM\n");
  assert.equal(page.stat()[0], "4", "统计仍显示原始条数");
});

test("界面去重：host + 端口口径忽略地区/备注", async () => {
  const page = boot();
  await type(page, "1.1.1.1#香港,1.1.1.1:443#香港,1.1.1.1#日本");
  const sel = page.$("dedupeSelect");
  assert.deepEqual([...sel.options].map((o) => o.value), ["off", "host", "host_port", "full"]);
  sel.value = "host_port";
  sel.dispatchEvent(new page.window.Event("change", { bubbles: true }));
  assert.equal(page.$("dedupeSelect").value, "host_port");
  assert.match(page.$("dedupeHint").textContent, /已去重 1 条，实际输出 2 条（原始 3 条）/);
  assert.equal(page.$("preview").textContent, "# ip-routes: 扁平列表 · 共 2 条\n1.1.1.1#香港\n1.1.1.1:443#香港\n");
});

test("界面排序：host 升序与按地区", async () => {
  const page = boot();
  await type(page, "10.0.0.1,9.0.0.1,1.2.3.4");
  const sel = page.$("sortSelect");
  sel.value = "host_asc";
  sel.dispatchEvent(new page.window.Event("change", { bubbles: true }));
  assert.equal(page.$("preview").textContent, "# ip-routes: 扁平列表 · 共 3 条\n1.2.3.4\n9.0.0.1\n10.0.0.1\n");

  await type(page, "2.2.2.2#香港,3.3.3.3#日本,1.1.1.1#香港");
  sel.value = "region";
  sel.dispatchEvent(new page.window.Event("change", { bubbles: true }));
  assert.equal(page.$("preview").textContent, "# ip-routes: 扁平列表 · 共 3 条\n3.3.3.3#日本\n1.1.1.1#香港\n2.2.2.2#香港\n");
});

test("去重 + 排序 + Clash 目标三者叠加", async () => {
  const page = boot();
  await type(page, "10.0.0.1,9.0.0.1,10.0.0.1,example.com,example.com");
  page.click('[data-group="target"] button[data-value="clash"]');
  const dd = page.$("dedupeSelect");
  dd.value = "host";
  dd.dispatchEvent(new page.window.Event("change", { bubbles: true }));
  const so = page.$("sortSelect");
  so.value = "host_asc";
  so.dispatchEvent(new page.window.Event("change", { bubbles: true }));
  assert.equal(
    page.$("preview").textContent,
    "# ip-routes: 扁平列表 · 共 3 条\nIP-CIDR,9.0.0.1/32,DIRECT\nIP-CIDR,10.0.0.1/32,DIRECT\nDOMAIN,example.com,DIRECT\n"
  );
  assert.match(page.$("dedupeHint").textContent, /已去重 2 条，实际输出 3 条（原始 5 条）/);
});

test("本地文件不显示会话锁定入口，禁用存储时仍可切换主题和转换", () => {
  const page = boot(new URL("index.html", dir).href);
  assert.equal(page.$("lockBtn").hidden, true);
  assert.equal(page.doc.documentElement.dataset.theme, "light");
  page.click("#themeToggle");
  assert.equal(page.doc.documentElement.dataset.theme, "dark");
  page.click("#loadExample");
  assert.equal(page.$("downloadBtn").disabled, false);
  page.dom.window.close();
});

test("页面不含外部资源与 ES module（离线 / file:// 可用）", () => {
  assert.doesNotMatch(html, /https?:\/\//);
  assert.doesNotMatch(html, /type="module"/);
  assert.doesNotMatch(appSource, /^\s*(import|export)\s/m);
  assert.doesNotMatch(read("style.css"), /@import|url\(\s*["']?https?:/);
  const scripts = [...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(scripts, ["core.js", "app.js"]);
});
