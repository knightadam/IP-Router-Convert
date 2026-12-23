import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { spawnSync } from "node:child_process";

const source = readFileSync(new URL("../public/core.js", import.meta.url), "utf8");
const sandbox = vm.createContext({});
vm.runInContext(source, sandbox);
const IP = sandbox.IPRouter;

test("Node.js 可通过 require 加载公共 CommonJS 核心 API", () => {
  const result = spawnSync(process.execPath, ["-e", "const core=require('./public/core.js');if(typeof core.parse!== 'function')process.exit(2);console.log(core.parse('1.2.3.4').entries[0].host)"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || "CommonJS require 未导出解析 API");
  assert.equal(result.stdout.trim(), "1.2.3.4");
});

test("Node.js 可通过 ESM 导入公共核心 API", () => {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", "import core from './public/core.js';console.log(core.parse('1.2.3.4').entries[0].host)"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || "ESM import 未导出解析 API");
  assert.equal(result.stdout.trim(), "1.2.3.4");
});

// core.js 在 vm 里执行，产出对象属于另一个 realm，严格比较前先归一化
const norm = (value) => JSON.parse(JSON.stringify(value));
const flat = (entries) => norm(entries.map((e) => [e.host, e.port, e.region, e.kind]));
const only = (entries, fields) =>
  norm(entries.map((e) => fields.map((f) => (f === "region" ? e.region : f === "port" ? e.port : e.host))));

const MIXED = ["1.2.3.4", "5.6.7.8:443", "9.10.11.12:8080#香港", "1.2.3.4:443#日本"].join("\n");
const DOMAINS = ["example.com", "example.com:443", "sub.example.com:443#美国", "*.example.com:8443#香港", "localhost:80"].join("\n");

test("解析三种基础写法并混合识别", () => {
  const r = IP.parse(MIXED);
  assert.equal(r.errors.length, 0);
  assert.deepEqual(flat(r.entries), [
    ["1.2.3.4", null, null, "ip"],
    ["5.6.7.8", 443, null, "ip"],
    ["9.10.11.12", 8080, "香港", "ip"],
    ["1.2.3.4", 443, "日本", "ip"],
  ]);
  assert.deepEqual(norm(r.stats), {
    total: 4, valid: 4, invalid: 0, withPort: 3, withRegion: 2, withIp: 4, withDomain: 0, regions: 2,
  });
});

test("域名写法：裸域名、domain:port、domain:port#地区、通配、单标签", () => {
  const r = IP.parse(DOMAINS);
  assert.equal(r.errors.length, 0);
  assert.deepEqual(flat(r.entries), [
    ["example.com", null, null, "domain"],
    ["example.com", 443, null, "domain"],
    ["sub.example.com", 443, "美国", "domain"],
    ["*.example.com", 8443, "香港", "domain"],
    ["localhost", 80, null, "domain"],
  ]);
  assert.deepEqual(norm(r.stats), {
    total: 5, valid: 5, invalid: 0, withPort: 4, withRegion: 2, withIp: 0, withDomain: 5, regions: 2,
  });
});

test("域名大小写都接受，并原样保留", () => {
  const r = IP.parse("EXAMPLE.COM:443#美国,Example.Com,Mixed.Case.Domain.ORG:8080");
  assert.equal(r.errors.length, 0);
  assert.deepEqual(flat(r.entries), [
    ["EXAMPLE.COM", 443, "美国", "domain"],
    ["Example.Com", null, null, "domain"],
    ["Mixed.Case.Domain.ORG", 8080, null, "domain"],
  ]);
  assert.equal(r.stats.withDomain, 3);
});

test("IP 与域名可以混在同一份数据里", () => {
  const r = IP.parse("1.1.1.1,example.com:443#香港,*.cdn.example.com");
  assert.equal(r.errors.length, 0);
  assert.deepEqual(norm(r.stats), {
    total: 3, valid: 3, invalid: 0, withPort: 1, withRegion: 1, withIp: 1, withDomain: 2, regions: 1,
  });
});

test("残缺 IP 不会被误判成域名", () => {
  const r = IP.parse(["1.2.3", "999.1.1.1", "1.2.3.4.5", "1.2.3.4."].join("\n"));
  assert.equal(r.entries.length, 0);
  assert.deepEqual(norm(r.errors.map((e) => e.code)), ["BAD_HOST", "BAD_HOST", "BAD_HOST", "BAD_HOST"]);
});

test("IPv4 每段拒绝前导零，但允许规范零值", () => {
  const r = IP.parse("00.2.3.4\n001.2.3.4\n1.02.3.4\n1.2.003.4\n1.2.3.004\n0.0.0.0\n10.20.30.40");
  assert.deepEqual(norm(r.entries.map((e) => [e.host, e.kind])), [["0.0.0.0", "ip"], ["10.20.30.40", "ip"]]);
  assert.equal(r.errors.length, 5);
  assert.ok(r.errors.every((e) => e.code === "BAD_HOST"));
});

test("非法域名被拒绝", () => {
  const bad = ["example..com", "-bad.com", "bad-.com", "exa mple.com", "*", "*.", "a".repeat(64) + ".com"];
  const r = IP.parse(bad.join("\n"));
  assert.equal(r.entries.length, 0, "不该有合法条目");
  assert.equal(r.errors.length, bad.length);
  r.errors.forEach((e, i) => {
    assert.equal(e.code, "BAD_HOST", bad[i] + " 应判为 BAD_HOST");
  });
});

test("域名也走端口校验", () => {
  const r = IP.parse(["example.com:99999", "example.com:abc", "example.com:", "example.com:0"].join("\n"));
  assert.equal(r.entries.length, 0);
  assert.deepEqual(norm(r.errors.map((e) => e.code)), ["PORT_RANGE", "BAD_PORT", "EMPTY_PORT", "PORT_RANGE"]);
});

test("分段标题 # 作为默认地区，行内地区优先", () => {
  const r = IP.parse(["# 香港", "1.1.1.1", "2.2.2.2:80", "# 日本", "example.com", "4.4.4.4#新加坡", "#", "5.5.5.5"].join("\n"));
  assert.equal(r.errors.length, 0);
  assert.deepEqual(
    norm(r.entries.map((e) => [e.host, e.region])),
    [["1.1.1.1", "香港"], ["2.2.2.2", "香港"], ["example.com", "日本"], ["4.4.4.4", "新加坡"], ["5.5.5.5", null]]
  );
});

test("本工具生成的文件头注释不会被当作分段标题", () => {
  const r = IP.parse("# ip-routes: 扁平列表 · 共 2 条\n1.1.1.1\n2.2.2.2");
  assert.equal(r.errors.length, 0);
  assert.deepEqual(norm(r.entries.map((e) => [e.host, e.region])), [["1.1.1.1", null], ["2.2.2.2", null]]);
});

test("空行被跳过且不计入 total", () => {
  const r = IP.parse("1.1.1.1\n\n   \n2.2.2.2\n");
  assert.equal(r.stats.total, 2);
  assert.equal(r.stats.valid, 2);
});

test("英文逗号分隔的单行输入等价于逐行输入", () => {
  const r = IP.parse("1.1.1.1,2.2.2.2:80,example.com:443#香港");
  assert.equal(r.errors.length, 0);
  assert.deepEqual(norm(r.entries.map((e) => [e.host, e.port, e.region])), [
    ["1.1.1.1", null, null],
    ["2.2.2.2", 80, null],
    ["example.com", 443, "香港"],
  ]);
  assert.deepEqual(flat(IP.parse("1.1.1.1\n2.2.2.2:80\nexample.com:443#香港").entries), flat(r.entries));
});

test("逗号与换行可以混用，连续与尾随逗号被忽略", () => {
  const r = IP.parse("1.1.1.1,2.2.2.2\n3.3.3.3,,example.com:80,");
  assert.equal(r.errors.length, 0);
  assert.equal(r.entries.length, 4);
  assert.equal(IP.parse(" , ,\n,").stats.total, 0);
});

test("逗号列表中出错片段单独报错并保留物理行号", () => {
  const r = IP.parse("1.1.1.1,1.2.3,2.2.2.2\n3.3.3.3,9.9.9.9:0");
  assert.equal(r.entries.length, 3);
  assert.deepEqual(norm(r.errors.map((e) => [e.line, e.raw, e.code])), [
    [1, "1.2.3", "BAD_HOST"],
    [2, "9.9.9.9:0", "PORT_RANGE"],
  ]);
});

test("全角逗号不是分隔符（会被当作非法行报出）", () => {
  const r = IP.parse("1.1.1.1，2.2.2.2");
  assert.equal(r.entries.length, 0);
  assert.equal(r.errors.length, 1);
  assert.equal(r.errors[0].code, "BAD_HOST");
});

test("TXT 三种行语法互转", () => {
  const parsed = IP.parse("1.2.3.4\n5.6.7.8:443\n9.10.11.12:8080#香港\nexample.com:443#日本");
  const txt = (syntax) => IP.serialize(parsed, { format: "txt", view: "flat", syntax, header: false });
  assert.equal(txt("ip"), "1.2.3.4\n5.6.7.8\n9.10.11.12\nexample.com\n");
  assert.equal(txt("ip_port"), "1.2.3.4\n5.6.7.8:443\n9.10.11.12:8080\nexample.com:443\n");
  assert.equal(txt("ip_port_region"), "1.2.3.4\n5.6.7.8:443\n9.10.11.12:8080#香港\nexample.com:443#日本\n");
});

test("TXT 分组视图带地区表头，并可无损再导入", () => {
  const parsed = IP.parse(MIXED);
  const out = IP.serialize(parsed, { format: "txt", view: "grouped", syntax: "ip_port", header: false });
  assert.equal(
    out,
    ["# 未分组", "1.2.3.4", "5.6.7.8:443", "", "# 香港", "9.10.11.12:8080", "", "# 日本", "1.2.3.4:443", ""].join("\n")
  );
  const again = IP.parse(out);
  assert.equal(again.errors.length, 0);
  assert.deepEqual(flat(again.entries), flat(parsed.entries));
});

test("TXT 往返：所有语法 x 视图组合在可携带字段上保持一致", () => {
  const parsed = IP.parse(MIXED + "\nexample.com:8443#香港\n*.example.com");
  const cases = [
    { view: "flat", syntax: "ip", fields: ["host"] },
    { view: "flat", syntax: "ip_port", fields: ["host", "port"] },
    { view: "flat", syntax: "ip_port_region", fields: ["host", "port", "region"] },
    { view: "grouped", syntax: "ip", fields: ["host", "region"] },
    { view: "grouped", syntax: "ip_port", fields: ["host", "port", "region"] },
    { view: "grouped", syntax: "ip_port_region", fields: ["host", "port", "region"] },
  ];
  // 分组视图会按地区重排条目，因此按多重集比较而不是按顺序
  const sortRows = (rows) => rows.slice().sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
  for (const c of cases) {
    for (const header of [true, false]) {
      const out = IP.serialize(parsed, { format: "txt", view: c.view, syntax: c.syntax, header });
      const again = IP.parse(out);
      const label = c.view + "/" + c.syntax + " header=" + header;
      assert.equal(again.errors.length, 0, label + " 产生非法行:\n" + out);
      assert.deepEqual(sortRows(only(again.entries, c.fields)), sortRows(only(parsed.entries, c.fields)), label);
    }
  }
});

test("JSON 扁平与分组结构带 host / kind", () => {
  const parsed = IP.parse(MIXED);
  assert.deepEqual(norm(JSON.parse(IP.serialize(parsed, { format: "json", view: "flat" }))), [
    { host: "1.2.3.4", kind: "ip" },
    { host: "5.6.7.8", port: 443, kind: "ip" },
    { host: "9.10.11.12", port: 8080, region: "香港", kind: "ip" },
    { host: "1.2.3.4", port: 443, region: "日本", kind: "ip" },
  ]);
  const grouped = norm(JSON.parse(IP.serialize(parsed, { format: "json", view: "grouped" })));
  assert.deepEqual(Object.keys(grouped), ["未分组", "香港", "日本"]);
  assert.deepEqual(grouped["日本"], [{ host: "1.2.3.4", port: 443, region: "日本", kind: "ip" }]);
});

test("JSON 分组保留原型敏感的地区名", () => {
  const parsed = IP.parse("1.1.1.1#__proto__\n2.2.2.2#constructor");
  const output = IP.serialize(parsed, { format: "json", view: "grouped", header: false });
  const data = JSON.parse(output);
  assert.deepEqual(Object.keys(data), ["__proto__", "constructor"]);
  assert.equal(data.__proto__[0].host, "1.1.1.1");
  assert.equal(data.constructor[0].host, "2.2.2.2");
});

test("JSON 里域名条目的 kind 是 domain", () => {
  const parsed = IP.parse("example.com:443#香港");
  assert.deepEqual(norm(JSON.parse(IP.serialize(parsed, { format: "json", view: "flat" }))), [
    { host: "example.com", port: 443, region: "香港", kind: "domain" },
  ]);
});

test("YAML 扁平与分组输出", () => {
  const parsed = IP.parse("1.2.3.4\nexample.com:443#香港");
  assert.equal(
    IP.serialize(parsed, { format: "yaml", view: "flat", header: false }),
    "- host: \"1.2.3.4\"\n  kind: \"ip\"\n- host: \"example.com\"\n  port: 443\n  region: \"香港\"\n  kind: \"domain\"\n"
  );
  assert.equal(
    IP.serialize(parsed, { format: "yaml", view: "grouped", header: false }),
    "\"未分组\":\n  - host: \"1.2.3.4\"\n    kind: \"ip\"\n\n\"香港\":\n  - host: \"example.com\"\n    port: 443\n    region: \"香港\"\n    kind: \"domain\"\n"
  );
});

test("YAML 标量按需加引号", () => {
  const parsed = IP.parse("1.1.1.1#a: b#c");
  assert.match(IP.serialize(parsed, { format: "yaml", view: "flat", header: false }), /region: "a: b#c"/);
});

test("JS 三种风格", () => {
  const parsed = IP.parse("1.2.3.4");
  assert.equal(
    IP.serialize(parsed, { format: "js", view: "flat", jsStyle: "esm", header: false }),
    'export default [\n  {\n    "host": "1.2.3.4",\n    "kind": "ip"\n  }\n];\n'
  );
  assert.match(IP.serialize(parsed, { format: "js", jsStyle: "cjs", header: false }), /^module\.exports = \[/);
  assert.match(IP.serialize(parsed, { format: "js", jsStyle: "var", header: false }), /^const ipRoutes = \[/);
});

test("文件头注释可开关", () => {
  const parsed = IP.parse(MIXED);
  assert.match(IP.serialize(parsed, { format: "txt", view: "flat" }), /^# ip-routes: 扁平列表 · 共 4 条\n/);
  assert.match(IP.serialize(parsed, { format: "txt", view: "grouped" }), /^# ip-routes: 按地区分组 · 共 4 条\n/);
  assert.doesNotMatch(IP.serialize(parsed, { format: "txt", view: "flat", header: false }), /^#/);
  assert.doesNotMatch(IP.serialize(parsed, { format: "json", view: "flat" }), /ip-routes:/);
  assert.match(IP.serialize(parsed, { format: "js", view: "flat" }), /^\/\/ ip-routes: 扁平列表 · 共 4 条\n/);
});

test("空输入返回空字符串", () => {
  const empty = IP.parse("");
  assert.equal(empty.entries.length, 0);
  for (const format of ["txt", "json", "yaml", "js"]) {
    assert.equal(IP.serialize(empty, { format }), "");
  }
});

test("文件名与 MIME", () => {
  assert.equal(IP.fileNameFor("txt", "flat"), "ip-routes-flat.txt");
  assert.equal(IP.fileNameFor("yaml", "grouped"), "ip-routes-grouped.yaml");
  assert.equal(IP.fileNameFor("js", "flat"), "ip-routes-flat.js");
  assert.equal(IP.mimeFor("json"), "application/json;charset=utf-8");
  assert.equal(IP.mimeFor("txt"), "text/plain;charset=utf-8");
});

test("未知选项回退到默认值", () => {
  const parsed = IP.parse("1.2.3.4:80#香港");
  assert.equal(
    IP.serialize(parsed, { format: "bogus", view: "bogus", syntax: "bogus" }),
    IP.serialize(parsed, { format: "txt", view: "flat", syntax: "ip_port_region" })
  );
});

test("布局一：每行逗号结尾，末条不带逗号", () => {
  const parsed = IP.parse("203.0.113.10,203.0.113.11,198.51.100.7,192.0.2.20");
  assert.equal(
    IP.serialize(parsed, { format: "txt", view: "flat", syntax: "comma_line", header: false }),
    "203.0.113.10,\n203.0.113.11,\n198.51.100.7,\n192.0.2.20\n"
  );
});

test("布局二：TYPE,HOST,ACTION（DIRECT）", () => {
  const parsed = IP.parse("203.0.113.10,203.0.113.11,198.51.100.7,192.0.2.20");
  assert.equal(
    IP.serialize(parsed, { format: "txt", view: "flat", syntax: "typed_action", typeToken: "DOMAIN", header: false }),
    "DOMAIN,203.0.113.10,DIRECT\nDOMAIN,203.0.113.11,DIRECT\nDOMAIN,198.51.100.7,DIRECT\nDOMAIN,192.0.2.20,DIRECT\n"
  );
});

test("布局三：TYPE,HOST", () => {
  const parsed = IP.parse("203.0.113.10,203.0.113.11,198.51.100.7,192.0.2.20");
  assert.equal(
    IP.serialize(parsed, { format: "txt", view: "flat", syntax: "typed", typeToken: "DOMAIN", header: false }),
    "DOMAIN,203.0.113.10\nDOMAIN,203.0.113.11\nDOMAIN,198.51.100.7\nDOMAIN,192.0.2.20\n"
  );
});

test("布局四：无逗号结尾换行（等同 ip 语法）", () => {
  const parsed = IP.parse("203.0.113.10,203.0.113.11,198.51.100.7,192.0.2.20");
  assert.equal(
    IP.serialize(parsed, { format: "txt", view: "flat", syntax: "ip", header: false }),
    "203.0.113.10\n203.0.113.11\n198.51.100.7\n192.0.2.20\n"
  );
});

test("布局五：单行逗号分隔，末尾无逗号", () => {
  const parsed = IP.parse("203.0.113.10,203.0.113.11,198.51.100.7,192.0.2.20");
  assert.equal(
    IP.serialize(parsed, { format: "txt", view: "flat", syntax: "comma_inline", header: false }),
    "203.0.113.10,203.0.113.11,198.51.100.7,192.0.2.20\n"
  );
});

test("类型词默认按条目实际类型（IP / DOMAIN），也可强制固定", () => {
  const parsed = IP.parse("1.1.1.1,example.com,*.cdn.example.com,9.9.9.9");
  const out = (o) => IP.serialize(parsed, Object.assign({ format: "txt", view: "flat", header: false }, o));
  assert.equal(out({ syntax: "typed" }), "IP,1.1.1.1\nDOMAIN,example.com\nDOMAIN,*.cdn.example.com\nIP,9.9.9.9\n");
  assert.equal(out({ syntax: "typed", typeToken: "IP" }), "IP,1.1.1.1\nIP,example.com\nIP,*.cdn.example.com\nIP,9.9.9.9\n");
  assert.equal(
    out({ syntax: "typed_action", typeToken: "DOMAIN" }),
    "DOMAIN,1.1.1.1,DIRECT\nDOMAIN,example.com,DIRECT\nDOMAIN,*.cdn.example.com,DIRECT\nDOMAIN,9.9.9.9,DIRECT\n"
  );
});

test("动作词可自定义，逗号会被清掉以免破坏列结构", () => {
  const parsed = IP.parse("1.1.1.1");
  const act = (a) => IP.serialize(parsed, { format: "txt", view: "flat", syntax: "typed_action", header: false, action: a });
  assert.equal(act("REJECT"), "IP,1.1.1.1,REJECT\n");
  assert.equal(act("DIR,ECT"), "IP,1.1.1.1,DIRECT\n");
  assert.equal(act(""), "IP,1.1.1.1,DIRECT\n");
  assert.equal(act("   "), "IP,1.1.1.1,DIRECT\n");
});

test("这几种布局只输出 host，不带端口与地区", () => {
  const parsed = IP.parse("1.1.1.1:8080#香港");
  const out = (syntax) => IP.serialize(parsed, { format: "txt", view: "flat", syntax, header: false });
  for (const syntax of ["ip", "comma_line", "comma_inline", "typed", "typed_action"]) {
    const text = out(syntax);
    assert.doesNotMatch(text, /8080/, syntax + " 不应带端口：" + JSON.stringify(text));
    assert.doesNotMatch(text, /香港/, syntax + " 不应带地区：" + JSON.stringify(text));
    assert.match(text, /1\.1\.1\.1/, syntax + " 应含 host");
  }
  // 原有三种语法仍保留端口/地区
  assert.match(out("ip_port"), /1\.1\.1\.1:8080/);
  assert.match(out("ip_port_region"), /1\.1\.1\.1:8080#香港/);
});

test("分组视图下这几种布局按地区分段", () => {
  const parsed = IP.parse("1.1.1.1#香港,2.2.2.2#香港,3.3.3.3#日本");
  const out = (syntax) => IP.serialize(parsed, { format: "txt", view: "grouped", syntax, header: false });
  assert.equal(out("comma_line"), "# 香港\n1.1.1.1,\n2.2.2.2,\n\n# 日本\n3.3.3.3\n");
  assert.equal(out("comma_inline"), "# 香港\n1.1.1.1,2.2.2.2\n\n# 日本\n3.3.3.3\n");
  assert.equal(out("typed"), "# 香港\nIP,1.1.1.1\nIP,2.2.2.2\n\n# 日本\nIP,3.3.3.3\n");
});

test("逗号布局的产物可以直接再导入", () => {
  const parsed = IP.parse("1.1.1.1,example.com:443#香港,3.3.3.3");
  for (const syntax of ["comma_line", "comma_inline"]) {
    const text = IP.serialize(parsed, { format: "txt", view: "flat", syntax, header: false });
    const again = IP.parse(text);
    assert.equal(again.errors.length, 0, syntax + " 再导入失败：" + JSON.stringify(text));
    assert.deepEqual(norm(again.entries.map((e) => e.host)), ["1.1.1.1", "example.com", "3.3.3.3"]);
  }
});

test("未知布局值回退到默认语法", () => {
  const parsed = IP.parse("1.2.3.4");
  assert.equal(
    IP.serialize(parsed, { format: "txt", view: "flat", syntax: "nope" }),
    IP.serialize(parsed, { format: "txt", view: "flat", syntax: "ip_port_region" })
  );
});

const ROUTE_DATA = "203.0.113.10,example.com,*.cdn.example.com,198.51.100.7";

test("Clash 规则行：IP 用 IP-CIDR/32，域名用 DOMAIN", () => {
  const parsed = IP.parse(ROUTE_DATA);
  assert.equal(
    IP.serialize(parsed, { target: "clash", format: "txt", header: false }),
    "IP-CIDR,203.0.113.10/32,DIRECT\nDOMAIN,example.com,DIRECT\nDOMAIN-SUFFIX,cdn.example.com,DIRECT\nIP-CIDR,198.51.100.7/32,DIRECT\n"
  );
});

test("Clash 域名匹配模式与 no-resolve 第四列", () => {
  const parsed = IP.parse(ROUTE_DATA);
  const out = (o) => IP.serialize(parsed, Object.assign({ target: "clash", format: "txt", header: false }, o));
  assert.equal(
    out({ domainMatch: "suffix", noResolve: true }),
    "IP-CIDR,203.0.113.10/32,DIRECT,no-resolve\nDOMAIN-SUFFIX,example.com,DIRECT\nDOMAIN-SUFFIX,cdn.example.com,DIRECT\nIP-CIDR,198.51.100.7/32,DIRECT,no-resolve\n"
  );
  assert.match(out({ domainMatch: "keyword" }), /^IP-CIDR,203\.0\.113\.10\/32,DIRECT\nDOMAIN-KEYWORD,example\.com,DIRECT\n/);
  // no-resolve 只加在 IP 规则上
  assert.doesNotMatch(out({ noResolve: true }), /DOMAIN.*no-resolve/);
});

test("Clash YAML 输出 rules 块，规则串不加引号", () => {
  const parsed = IP.parse(ROUTE_DATA);
  assert.equal(
    IP.serialize(parsed, { target: "clash", format: "yaml", header: false }),
    "rules:\n  - \"IP-CIDR,203.0.113.10/32,DIRECT\"\n  - \"DOMAIN,example.com,DIRECT\"\n  - \"DOMAIN-SUFFIX,cdn.example.com,DIRECT\"\n  - \"IP-CIDR,198.51.100.7/32,DIRECT\"\n"
  );
});

test("Clash JSON 输出 rules 数组", () => {
  const parsed = IP.parse(ROUTE_DATA);
  assert.deepEqual(norm(JSON.parse(IP.serialize(parsed, { target: "clash", format: "json" }))), {
    rules: [
      "IP-CIDR,203.0.113.10/32,DIRECT",
      "DOMAIN,example.com,DIRECT",
      "DOMAIN-SUFFIX,cdn.example.com,DIRECT",
      "IP-CIDR,198.51.100.7/32,DIRECT",
    ],
  });
});

test("v2ray RuleObject：domain 与 ip 分成两条规则", () => {
  const parsed = IP.parse(ROUTE_DATA);
  assert.deepEqual(norm(JSON.parse(IP.serialize(parsed, { target: "v2ray", format: "json" }))), {
    routing: {
      rules: [
        { type: "field", domain: ["full:example.com", "domain:cdn.example.com"], outboundTag: "DIRECT" },
        { type: "field", ip: ["203.0.113.10", "198.51.100.7"], outboundTag: "DIRECT" },
      ],
    },
  });
});

test("v2ray 域名前缀随匹配模式变化", () => {
  const parsed = IP.parse("example.com,*.x.com");
  const json = (o) => norm(JSON.parse(IP.serialize(parsed, Object.assign({ target: "v2ray", format: "json" }, o)))).routing.rules[0].domain;
  assert.deepEqual(json({}), ["full:example.com", "domain:x.com"]);
  assert.deepEqual(json({ domainMatch: "suffix" }), ["domain:example.com", "domain:x.com"]);
  assert.deepEqual(json({ domainMatch: "keyword" }), ["keyword:example.com", "domain:x.com"]);
});

test("v2ray 文本输出：domain 前缀行与裸 IP 行", () => {
  const parsed = IP.parse(ROUTE_DATA);
  assert.equal(
    IP.serialize(parsed, { target: "v2ray", format: "txt", header: false }),
    "203.0.113.10\nfull:example.com\ndomain:cdn.example.com\n198.51.100.7\n"
  );
});

test("v2ray YAML 输出 routing 结构", () => {
  const parsed = IP.parse(ROUTE_DATA);
  const out = IP.serialize(parsed, { target: "v2ray", format: "yaml", header: false });
  assert.match(out, /^routing:\n  rules:\n/);
  assert.match(out, /- "full:example\.com"/);
  assert.match(out, /outboundTag: "DIRECT"/);
  assert.match(out, /- "203\.0\.113\.10"/);
});

test("YAML 将看似数字的 host、地区和 outboundTag 保持字符串", () => {
  const scalarYaml = IP.serialize(IP.parse("1e3#123"), { format: "yaml", header: false });
  assert.match(scalarYaml, /host: "1e3"/);
  assert.match(scalarYaml, /region: "123"/);
  const routeYaml = IP.serialize(IP.parse("1.2.3.4"), { target: "v2ray", format: "yaml", policy: "123", header: false });
  assert.match(routeYaml, /outboundTag: "123"/);
});

test("策略词同时作用于 Clash POLICY 与 v2ray outboundTag", () => {
  const parsed = IP.parse("1.1.1.1,example.com");
  assert.equal(
    IP.serialize(parsed, { target: "clash", format: "txt", header: false, policy: "Proxy" }),
    "IP-CIDR,1.1.1.1/32,Proxy\nDOMAIN,example.com,Proxy\n"
  );
  const tags = norm(JSON.parse(IP.serialize(parsed, { target: "v2ray", format: "json", policy: "proxy" }))).routing.rules.map((r) => r.outboundTag);
  assert.deepEqual(tags, ["proxy", "proxy"]);
});

test("只有域名或只有 IP 时不会输出空规则", () => {
  const onlyIp = norm(JSON.parse(IP.serialize(IP.parse("1.1.1.1"), { target: "v2ray", format: "json" }))).routing.rules;
  assert.equal(onlyIp.length, 1);
  assert.deepEqual(Object.keys(onlyIp[0]), ["type", "ip", "outboundTag"]);
  const onlyDomain = norm(JSON.parse(IP.serialize(IP.parse("example.com"), { target: "v2ray", format: "json" }))).routing.rules;
  assert.equal(onlyDomain.length, 1);
  assert.deepEqual(Object.keys(onlyDomain[0]), ["type", "domain", "outboundTag"]);
});

test("Clash 分组视图用 # 地区 注释分段", () => {
  const parsed = IP.parse("1.1.1.1#香港,2.2.2.2#香港,example.com#日本");
  assert.equal(
    IP.serialize(parsed, { target: "clash", format: "txt", view: "grouped", header: false }),
    "# 香港\nIP-CIDR,1.1.1.1/32,DIRECT\nIP-CIDR,2.2.2.2/32,DIRECT\n\n# 日本\nDOMAIN,example.com,DIRECT\n"
  );
});

test("v2ray 结构化输出忽略视图", () => {
  const parsed = IP.parse("1.1.1.1#香港,example.com#日本");
  assert.equal(
    IP.serialize(parsed, { target: "v2ray", format: "json", view: "grouped" }),
    IP.serialize(parsed, { target: "v2ray", format: "json", view: "flat" })
  );
});

test("文件名区分输出目标", () => {
  assert.equal(IP.fileNameFor("yaml", "flat", "clash"), "ip-rules-clash-flat.yaml");
  assert.equal(IP.fileNameFor("json", "flat", "v2ray"), "ip-rules-v2ray-flat.json");
  assert.equal(IP.fileNameFor("txt", "grouped", "plain"), "ip-routes-grouped.txt");
  assert.equal(IP.fileNameFor("txt", "flat"), "ip-routes-flat.txt");
});

test("默认目标仍是纯列表，未受新目标影响", () => {
  const parsed = IP.parse("1.1.1.1,example.com");
  assert.deepEqual(norm(JSON.parse(IP.serialize(parsed, { format: "json", view: "flat" }))), [
    { host: "1.1.1.1", kind: "ip" },
    { host: "example.com", kind: "domain" },
  ]);
  for (const target of ["clash", "v2ray"]) {
    for (const format of ["txt", "json", "yaml", "js"]) {
      assert.equal(IP.serialize(IP.parse(""), { target, format }), "", target + "/" + format + " 空输入应为空串");
    }
  }
});

test("JS 分组导出保留 __proto__ 地区数据", () => {
  const parsed = IP.parse("1.2.3.4#__proto__");
  for (const jsStyle of ["esm", "cjs", "var"]) {
    const output = IP.serialize(parsed, { format: "js", view: "grouped", jsStyle, header: false });
    const sandbox = { module: { exports: undefined } };
    vm.runInNewContext(jsStyle === "esm" ? output.replace(/^export default /, "globalThis.result = ") :
      jsStyle === "cjs" ? output : output.replace(/^const ipRoutes = /, "globalThis.result = "), sandbox);
    const actual = jsStyle === "cjs" ? sandbox.module.exports : sandbox.result;
    assert.deepEqual(JSON.parse(JSON.stringify(actual)), JSON.parse('{"__proto__":[{"host":"1.2.3.4","region":"__proto__","kind":"ip"}]}'), jsStyle);
  }
});

test("分组 TXT 往返区分无地区与保留字地区", () => {
  for (const region of ["未分组", "ip-routes: custom"]) {
    const input = IP.parse("1.2.3.4#" + region);
    const output = IP.serialize(input, { format: "txt", view: "grouped", syntax: "ip_port", header: false });
    assert.equal(IP.parse(output).entries[0].region, region);
  }
  const ungrouped = IP.serialize(IP.parse("1.2.3.4"), { format: "txt", view: "grouped", header: false });
  assert.equal(IP.parse(ungrouped).entries[0].region, null);
});

test("去重（按 host）：忽略端口与地区，域名大小写不敏感", () => {
  const parsed = IP.parse("1.1.1.1,1.1.1.1:443,EXAMPLE.COM,example.com:80,example.com#香港");
  const r = IP.dedupe(parsed.entries, "host");
  assert.equal(r.removed, 3);
  assert.deepEqual(norm(r.entries.map((e) => e.host)), ["1.1.1.1", "EXAMPLE.COM"]);
});

test("去重（按 host + 端口）：忽略地区/备注", () => {
  const parsed = IP.parse("1.1.1.1,1.1.1.1:443,1.1.1.1#香港,1.1.1.1:443#香港,1.1.1.1:443#日本");
  const r = IP.dedupe(parsed.entries, "host_port");
  assert.equal(r.removed, 3);
  assert.deepEqual(norm(r.entries.map((e) => [e.host, e.port, e.region])), [
    ["1.1.1.1", null, null],
    ["1.1.1.1", 443, null],
  ]);
});

test("去重（按 host + 端口）：端口不同则保留，域名仍大小写不敏感", () => {
  const parsed = IP.parse("1.1.1.1:80,1.1.1.1:443,EXAMPLE.COM:443,example.com:443,example.com:8443");
  const r = IP.dedupe(parsed.entries, "host_port");
  assert.equal(r.removed, 1);
  assert.deepEqual(norm(r.entries.map((e) => [e.host, e.port])), [
    ["1.1.1.1", 80],
    ["1.1.1.1", 443],
    ["EXAMPLE.COM", 443],
    ["example.com", 8443],
  ]);
});

test("三种去重口径对同一份数据的结果互不相同", () => {
  const parsed = IP.parse("1.1.1.1,1.1.1.1:443,1.1.1.1#香港,1.1.1.1:443#香港");
  const count = (mode) => IP.dedupe(parsed.entries, mode).entries.length;
  assert.equal(count("off"), 4);
  assert.equal(count("host"), 1);
  assert.equal(count("host_port"), 2);
  assert.equal(count("full"), 4);
});

test("去重（按完整记录）：端口或地区不同则保留", () => {
  const parsed = IP.parse("1.1.1.1,1.1.1.1:443,1.1.1.1#香港,1.1.1.1#香港,1.1.1.1:443#香港");
  const r = IP.dedupe(parsed.entries, "full");
  assert.equal(r.removed, 1);
  assert.deepEqual(norm(r.entries.map((e) => [e.host, e.port, e.region])), [
    ["1.1.1.1", null, null],
    ["1.1.1.1", 443, null],
    ["1.1.1.1", null, "香港"],
    ["1.1.1.1", 443, "香港"],
  ]);
});

test("去重关闭时原样返回且不共享数组", () => {
  const parsed = IP.parse("1.1.1.1,1.1.1.1");
  const r = IP.dedupe(parsed.entries, "off");
  assert.equal(r.removed, 0);
  assert.equal(r.entries.length, 2);
  assert.notEqual(r.entries, parsed.entries);
});

test("去重保留首次出现的条目顺序", () => {
  const parsed = IP.parse("3.3.3.3#A,1.1.1.1#B,3.3.3.3#C");
  const r = IP.dedupe(parsed.entries, "host");
  assert.deepEqual(norm(r.entries.map((e) => [e.host, e.region])), [["3.3.3.3", "A"], ["1.1.1.1", "B"]]);
});

test("排序：IP 按数值而不是字典序", () => {
  const parsed = IP.parse("10.0.0.1,9.0.0.1,1.2.3.4,172.16.0.1");
  assert.deepEqual(norm(IP.sortEntries(parsed.entries, "host_asc").map((e) => e.host)), [
    "1.2.3.4", "9.0.0.1", "10.0.0.1", "172.16.0.1",
  ]);
  assert.deepEqual(norm(IP.sortEntries(parsed.entries, "host_desc").map((e) => e.host)), [
    "172.16.0.1", "10.0.0.1", "9.0.0.1", "1.2.3.4",
  ]);
});

test("排序：IP 在前、域名在后，域名按小写字母序", () => {
  const parsed = IP.parse("zzz.com,2.2.2.2,aaa.com,Bbb.com,1.1.1.1");
  assert.deepEqual(norm(IP.sortEntries(parsed.entries, "host_asc").map((e) => e.host)), [
    "1.1.1.1", "2.2.2.2", "aaa.com", "Bbb.com", "zzz.com",
  ]);
});

test("排序：按地区再按 host，无地区的排在最前", () => {
  const parsed = IP.parse("2.2.2.2#香港,3.3.3.3#日本,1.1.1.1#香港,9.9.9.9");
  assert.deepEqual(norm(IP.sortEntries(parsed.entries, "region").map((e) => [e.host, e.region])), [
    ["9.9.9.9", null],
    ["3.3.3.3", "日本"],
    ["1.1.1.1", "香港"],
    ["2.2.2.2", "香港"],
  ]);
});

test("排序：关闭时不改变顺序，且不修改入参数组", () => {
  const parsed = IP.parse("3.3.3.3,1.1.1.1");
  const before = norm(parsed.entries.map((e) => e.host));
  assert.deepEqual(norm(IP.sortEntries(parsed.entries, "off").map((e) => e.host)), before);
  IP.sortEntries(parsed.entries, "host_asc");
  assert.deepEqual(norm(parsed.entries.map((e) => e.host)), before);
});

test("去重后再排序的组合结果", () => {
  const parsed = IP.parse("10.0.0.1,9.0.0.1,10.0.0.1,1.2.3.4");
  const deduped = IP.dedupe(parsed.entries, "host");
  const sorted = IP.sortEntries(deduped.entries, "host_asc");
  assert.equal(deduped.removed, 1);
  assert.deepEqual(norm(sorted.map((e) => e.host)), ["1.2.3.4", "9.0.0.1", "10.0.0.1"]);
});

test("groupByRegion 保持首次出现顺序", () => {
  const parsed = IP.parse("1.1.1.1#B\n2.2.2.2#A\nexample.com#B\n4.4.4.4");
  assert.deepEqual(
    norm(IP.groupByRegion(parsed.entries).map((g) => [g.label, g.entries.length])),
    [["B", 2], ["A", 1], ["未分组", 1]]
  );
});

test("域名与 IP 的分组结果可以混在一起导出", () => {
  const parsed = IP.parse("example.com:443#香港\n1.1.1.1#香港\n*.x.com#日本");
  const grouped = norm(JSON.parse(IP.serialize(parsed, { format: "json", view: "grouped" })));
  assert.deepEqual(grouped["香港"].map((r) => r.host), ["example.com", "1.1.1.1"]);
  assert.deepEqual(grouped["香港"].map((r) => r.kind), ["domain", "ip"]);
});
