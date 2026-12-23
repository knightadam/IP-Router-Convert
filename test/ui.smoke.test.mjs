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
  assert.equal(page.$("localMode").hidden, true);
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

test("锁定入口指向 Worker 的退出路由", () => {
  const page = boot();
  assert.equal(page.$("lockBtn").getAttribute("href"), "/__logout");
  assert.equal(page.$("lockBtn").getAttribute("aria-label"), "锁定");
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

test("部分无效时通过 live region 播报错误摘要", async () => {
  const page = boot();
  await type(page, "1.2.3.4\nnot a host\nexample.com");
  const live = page.$("srStatus");
  assert.equal(live.getAttribute("role"), "status");
  assert.equal(live.getAttribute("aria-live"), "polite");
  assert.equal(live.getAttribute("aria-atomic"), "true");
  assert.equal(live.textContent, "有 1 条无法解析，其余 2 条照常转换");
  await type(page, "not a host");
  assert.equal(live.textContent, "有 1 条无法解析，没有有效地址");
  await type(page, "1.2.3.4");
  assert.equal(live.textContent, "");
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

test("JS 全局变量选项生成经典脚本声明", async () => {
  const page = boot();
  await type(page, "1.1.1.1");
  page.click('[data-group="format"] button[data-value="js"]');
  const style = page.$("jsStyleSelect");
  style.value = "global";
  style.dispatchEvent(new page.window.Event("change", { bubbles: true }));
  assert.match(page.$("preview").textContent, /\nconst ipRoutes = /);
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

test("转换器监听 storage 事件，实时跟随登录页及其他标签页的主题切换", () => {
  const page = boot();
  const root = page.doc.documentElement;
  const send = (newValue, options = {}) => {
    page.window.dispatchEvent(new page.window.StorageEvent("storage", {
      key: "ip-router-theme",
      newValue,
      storageArea: page.window.localStorage,
      ...options,
    }));
  };

  send("dark");
  assert.equal(root.getAttribute("data-theme"), "dark");
  assert.equal(page.$("themeLabel").textContent, "浅色模式");
  assert.equal(page.$("themeToggle").getAttribute("aria-label"), "切换到浅色模式");
  assert.equal(page.doc.querySelector('meta[name="theme-color"]').content, "#090a0c");

  send("light");
  assert.equal(root.getAttribute("data-theme"), "light");
  assert.equal(page.$("themeLabel").textContent, "深色模式");
  assert.equal(page.$("themeToggle").getAttribute("aria-label"), "切换到深色模式");
  assert.equal(page.doc.querySelector('meta[name="theme-color"]').content, "#f7f8f8");

  // 无关的键与 sessionStorage 的变化不应影响主题
  send("dark", { key: "other-key" });
  send("dark", { key: "ip-router-theme", storageArea: page.window.sessionStorage });
  assert.equal(root.getAttribute("data-theme"), "light");

  // 清空 localStorage 时回退到默认浅色
  send("dark");
  assert.equal(root.getAttribute("data-theme"), "dark");
  page.window.dispatchEvent(new page.window.StorageEvent("storage", { key: null, newValue: null, storageArea: page.window.localStorage }));
  assert.equal(root.getAttribute("data-theme"), "light");
});

test("登录页监听 storage 事件，实时跟随转换器的主题切换", () => {
  const dom = new JSDOM(read("login.html"), { runScripts: "outside-only", url: "https://example.com/login" });
  const { window } = dom;
  const doc = window.document;
  window.localStorage.setItem("ip-router-theme", "light");
  for (const script of doc.scripts) window.eval(script.textContent);
  const root = doc.documentElement;
  const toggle = doc.getElementById("authThemeToggle");
  const send = (newValue) => {
    window.dispatchEvent(new window.StorageEvent("storage", {
      key: "ip-router-theme",
      newValue,
      storageArea: window.localStorage,
    }));
  };

  assert.equal(root.getAttribute("data-theme"), "light");
  send("dark");
  assert.equal(root.getAttribute("data-theme"), "dark");
  assert.equal(toggle.getAttribute("aria-label"), "切换到浅色模式");
  assert.equal(doc.querySelector('meta[name="theme-color"]').content, "#090a0c");

  send("light");
  assert.equal(root.getAttribute("data-theme"), "light");
  assert.equal(toggle.getAttribute("aria-label"), "切换到深色模式");
  assert.equal(doc.querySelector('meta[name="theme-color"]').content, "#f7f8f8");

  // 登录页自身切换仍写入共享存储，供转换器跟随
  toggle.click();
  assert.equal(window.localStorage.getItem("ip-router-theme"), "dark");
  assert.equal(root.getAttribute("data-theme"), "dark");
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

test("去重与排序常驻，切换目标或格式不会强制展开高级选项", () => {
  const page = boot();
  const details = page.doc.querySelector(".advanced-options");
  const visible = (id) => !page.$(id).closest("[hidden]");
  assert.equal(details.open, false);
  for (const id of ["dedupeSelect", "sortSelect"]) {
    assert.equal(details.contains(page.$(id)), false, id);
  }
  page.click('[data-group="target"] button[data-value="clash"]');
  assert.equal(details.open, false);
  page.click('[data-group="format"] button[data-value="js"]');
  assert.equal(details.open, false);
  assert.equal(visible("syntaxSelect"), false);
  assert.equal(visible("domainMatchSelect"), true);
  assert.equal(visible("policyInput"), true);
  assert.equal(visible("noResolveToggle"), true);
  assert.equal(visible("jsStyleSelect"), true);
  assert.equal(visible("headerToggle"), true);
  page.click('[data-group="target"] button[data-value="plain"]');
  page.click('[data-group="format"] button[data-value="json"]');
  assert.equal(details.hidden, true);
  for (const id of ["syntaxSelect", "typeTokenSelect", "jsStyleSelect", "domainMatchSelect", "policyInput", "noResolveToggle", "headerToggle"]) {
    assert.equal(visible(id), false, id);
  }
  page.click('[data-group="format"] button[data-value="txt"]');
  assert.equal(details.hidden, false);
});

test("高级选项折叠摘要显示当前关键设置", async () => {
  const page = boot();
  assert.equal(page.$("advancedSummaryNote").textContent, "行语法 ip:port#地区 · 注释 开");
  page.click('[data-group="target"] button[data-value="clash"]');
  assert.equal(
    page.$("advancedSummaryNote").textContent,
    "域名 精确 · 策略 DIRECT · no-resolve 关 · 注释 开"
  );
  page.$("noResolveToggle").checked = true;
  page.$("noResolveToggle").dispatchEvent(new page.window.Event("change", { bubbles: true }));
  assert.match(page.$("advancedSummaryNote").textContent, /no-resolve 开/);
  page.click('[data-group="format"] button[data-value="json"]');
  assert.equal(page.$("advancedSummaryNote").textContent, "域名 精确 · 策略 DIRECT · no-resolve 开");
  page.click('[data-group="target"] button[data-value="v2ray"]');
  assert.equal(page.$("advancedSummaryNote").textContent, "域名 精确 · 出站 DIRECT");
  page.click('[data-group="target"] button[data-value="plain"]');
  page.click('[data-group="format"] button[data-value="js"]');
  assert.equal(page.$("advancedSummaryNote").textContent, "JS 风格 ESM · 注释 开");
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
  const viewButton = page.doc.querySelector('#viewGroup button[data-value]');
  return {
    target: pressedValue(page, "target"),
    format: pressedValue(page, "format"),
    view: viewButton.disabled ? "flat" : pressedValue(page, "view"),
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

test("隐藏的地区视图不会污染 Clash/v2ray 结构化文件名与文件头", async () => {
  const page = boot();
  await type(page, "1.1.1.1#香港\nexample.com#日本");
  page.click('[data-group="view"] button[data-value="grouped"]');
  page.click('[data-group="target"] button[data-value="clash"]');
  page.click('[data-group="format"] button[data-value="yaml"]');
  assert.equal(pressedValue(page, "view"), "grouped");
  assert.equal(page.$("viewGroup").closest(".control").hidden, true);
  assert.equal(page.$("fileName").textContent, "ip-rules-clash-flat.yaml");
  assert.match(page.$("preview").textContent, /^# ip-routes: 扁平列表 · 共 2 条\n/);

  let downloaded = null;
  const realClick = page.window.HTMLAnchorElement.prototype.click;
  page.window.URL.createObjectURL = () => "blob:mock";
  page.window.URL.revokeObjectURL = () => {};
  page.window.HTMLAnchorElement.prototype.click = function () { downloaded = this.download; };
  page.click("#downloadBtn");
  page.window.HTMLAnchorElement.prototype.click = realClick;
  assert.equal(downloaded, "ip-rules-clash-flat.yaml");

  page.click('[data-group="format"] button[data-value="txt"]');
  assert.equal(page.$("fileName").textContent, "ip-rules-clash-grouped.txt");
  assert.match(page.$("preview").textContent, /^# ip-routes: 按地区分组 · 共 2 条\n/);
  page.click('[data-group="target"] button[data-value="v2ray"]');
  page.click('[data-group="format"] button[data-value="json"]');
  assert.equal(page.$("fileName").textContent, "ip-rules-v2ray-flat.json");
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

test("本地文件显示本地模式、隐藏锁定入口，禁用存储时仍可切换主题和转换", () => {
  const page = boot(new URL("index.html", dir).href);
  assert.equal(page.$("lockBtn").hidden, true);
  assert.equal(page.$("localMode").hidden, false);
  assert.equal(page.$("localMode").textContent, "本地模式");
  assert.equal(page.doc.documentElement.dataset.theme, "light");
  page.click("#themeToggle");
  assert.equal(page.doc.documentElement.dataset.theme, "dark");
  page.click("#loadExample");
  assert.equal(page.$("downloadBtn").disabled, false);
  page.dom.window.close();
});

test("浅深主题的文本与控件边界达到 AA 对比度", () => {
  const css = read("style.css");
  const luminance = (hex) => {
    const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((value) => value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4));
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  };
  const contrast = (a, b) => {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (light + 0.05) / (dark + 0.05);
  };
  const tokensFor = (theme) => {
    const block = css.match(new RegExp('html\\[data-theme="' + theme + '"\\]\\s*\\{([\\s\\S]*?)\\n\\}'))[1];
    return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6});/gi)].map((m) => [m[1], m[2]]));
  };
  const textPairs = [
    ["code-subtle", "code-bg"],
    ["code-comment", "code-bg"],
    ["code-punct", "code-bg"],
    ["muted", "bg"],
    ["muted", "surface"],
    ["muted", "surface-soft"],
    ["rail-muted", "rail-bg"],
  ];
  const controlPairs = [
    ["line-strong", "surface"],
    ["line-strong", "surface-soft"],
    ["line-strong", "field"],
    ["action-text", "action-bg"],
    ["action-bg", "code-head-bg"],
  ];
  for (const theme of ["light", "dark"]) {
    const tokens = tokensFor(theme);
    for (const [fg, bg] of textPairs) {
      assert.ok(contrast(tokens[fg], tokens[bg]) >= 4.5, theme + " " + fg + "/" + bg + " 文本对比度不足");
    }
    for (const [fg, bg] of controlPairs) {
      assert.ok(contrast(tokens[fg], tokens[bg]) >= 3, theme + " " + fg + "/" + bg + " 控件对比度不足");
    }
  }
});

test("页面不含外部资源与 ES module（离线 / file:// 可用）", () => {
  assert.doesNotMatch(html, /https?:\/\//);
  assert.doesNotMatch(html, /type="module"/);
  assert.doesNotMatch(appSource, /^\s*(import|export)\s/m);
  assert.doesNotMatch(read("style.css"), /@import|url\(\s*["']?https?:/);
  const scripts = [...html.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(scripts, ["core.js", "app.js"]);
});
