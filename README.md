# IP 路由转换

纯前端 IP 路由表格式转换器：把「IP / `IP:PORT` / `IP:PORT#地区`」三种写法互转，
其中 IP 处也可以填域名（大小写均可，支持 `*.example.com` 通配），
并导出为 **txt · json · yaml · js** 四种文件，支持**扁平列表**与**按地区分组**两种视图。
除了纯列表，还能直接产出 **Clash 规则**与 **v2ray / Xray 路由规则**。
前端零依赖、零构建，可离线使用，并可直接部署到 **Cloudflare Workers**（静态资源 + 鉴权 Worker）。

## 快速开始

| 方式 | 说明 | 详细步骤 |
| --- | --- | --- |
| 直接打开 | 双击 `public/index.html`——只给本机自己看，**不经过密码门禁** | — |
| 本地预览 | 填好密码后在 http://localhost:8787 打开 | [本地开发](#本地开发) |
| 部署 | 发布到 Cloudflare Workers | [部署到 Cloudflare Workers](#部署到-cloudflare-workers) |
| 测试 | `npm test`，共 124 项（核心 67 · 界面 35 · 鉴权 Worker 22） | — |

## 界面

界面采用自绘的「信号台」主题：**实时读数轨**展示总条数、IP / 域名占比、无效条目、端口、地区和写法速查；右侧是 **01 输入 → 02 整理 → 03 输出** 的流程带与双阶段工作台。输入阶段粘贴清单，输出阶段用三张目标卡选择纯列表 / Clash / v2ray，再选文件格式与分组视图；去重、排序常驻，输出语法等低频设置收在可折叠的“高级选项”里，折叠行显示当前关键设置摘要，切换目标或格式不会强制展开。预览区使用等宽代码台，带行号与语法着色，随主题切换明暗；输入区可一键载入示例，复制与下载按钮只在有有效输出时启用。默认浅色主题，顶栏可切换深色；登录页自带主题切换，并与其他已打开的同源页面实时同步主题。宽屏下读数轨与工作台并排，视口不超过 1180 像素时读数轨折叠为顶部横带，不超过 980 像素时输入和输出改为纵向排列。

## 输入写法

逐行解析，三种写法可以混着粘贴；IP 处既可以是 IPv4，也可以是域名（大小写均可）：

```text
1.2.3.4
5.6.7.8:443
9.10.11.12:8080#香港
1.2.3.4:443#日本
example.com:443#美国
*.cdn.example.com
```

- 域名按 RFC-1123 校验（字母/数字/连字符/点，单段 ≤63、总长 ≤253），允许单标签（`localhost`）与前导通配符（`*.example.com`）。
- 纯数字点串（`1.2.3`、`999.1.1.1`）按**残缺 IP** 报错，不会被当成域名放行；IPv4 每段也不允许前导零（例如 `001.2.3.4`）。
- 端口需为 1–65535 的整数；冒号后为空（`1.2.3.4:`）、不是数字（`1.2.3.4:https`）或超出范围（`1.2.3.4:99999`）都会报错。
- 条目之间用**换行或英文逗号**分隔，两者可混用（`1.1.1.1,example.com:80` 与逐行写法等价）；连续逗号、首尾逗号会被忽略。
- 全角逗号 `，` 不作分隔符，会按非法条目报出。
- 空行自动跳过，不计入统计。
- 行首 `#` 是**地区分段标题**：它设定后续条目的默认地区，本身不算一条记录。
  行内 `#地区` 优先于分段标题。于是这种常见的分流清单可以直接粘贴：

```text
# 香港
1.2.3.4
5.6.7.8:443
# 日本
9.10.11.12
```

- 以 `ip-routes:` 开头的 `#` 行是本工具生成的文件头注释，重新导入时会被忽略。
- 无法识别的条目（如 `1.2.3`、`example..com`、`1.2.3.4:99999`）会列在解析统计下方，显示行号和原因，不影响其它条目。

## 数据整理（去重 / 排序）

两者都在解析之后、生成规则之前生效，顺序是 **解析 → 去重 → 排序**。

**去重**（默认关闭）

| 模式 | 判重依据 |
| --- | --- |
| 关闭 | 原样输出 |
| 按 host | 只看 host，忽略端口与地区；域名大小写不敏感（`EXAMPLE.COM` 与 `example.com` 视为同一条） |
| 按 host + 端口 | 看 host 与端口，**忽略地区/备注**；`1.1.1.1#香港` 与 `1.1.1.1#日本` 算重复，`1.1.1.1:443` 则另算一条 |
| 按完整记录 | host + 端口 + 地区 全都相同才算重复 |

保留**首次出现**的那一条。控件下方会提示「已去重 N 条，实际输出 M 条（原始 K 条）」。

**排序**（默认保持原顺序）

| 模式 | 规则 |
| --- | --- |
| 保持原顺序 | 按输入顺序 |
| host 升序 | IP 按**数值**比较（`9.0.0.1` 在 `10.0.0.1` 之前），域名按小写字母序；混排时 IP 在前 |
| host 降序 | 上述的逆序 |
| 按地区，再按 host | 先按地区名，同地区内按 host 升序；无地区的排在最前 |

文件头注释里的「共 N 条」是**去重后**的实际输出条数；统计条仍显示原始条数。

## 导出格式

| 格式 | 扁平列表 | 按地区分组 |
| --- | --- | --- |
| txt | 每行一条，行语法可选 `IP` / `IP:PORT` / `IP:PORT#地区` / 逗号结尾换行 / 单行逗号分隔 / `TYPE,IP` / `TYPE,IP,ACTION` | 每组前加 `# 地区` 标题，可再导入 |
| json | `[{ "host": "example.com", "port": 443, "region": "香港", "kind": "domain" }]` | `{ "香港": [...] }` |
| yaml | `- host: 1.2.3.4` 加 `  kind: ip` 序列 | `香港:` 下挂 `- host: ...` |
| js | `export default [...]` / `module.exports = [...]` / `const ipRoutes = [...]` | 同上，值为分组对象 |

每条记录统一用 `host` 字段，并带 `kind`（`ip` / `domain`），便于分流时把 IP 规则与域名规则分开。
缺失的字段会被省略（没有端口就不输出 `port`，没有地区就不输出 `region`）。
分组视图里无地区的条目归入 `未分组`，重新导入时会还原为「无地区」。

预览区上方显示当前文件名，可「复制」或「下载」。文件名随输出目标与视图变化：纯列表是 `ip-routes-flat.txt`、`ip-routes-grouped.json`，Clash 与 v2ray 是 `ip-rules-clash-flat.yaml`、`ip-rules-v2ray-flat.json`。

「高级选项」里的「含文件头注释」控制是否输出首行 `# ip-routes: …`；JSON 不支持注释，选 JSON 时该开关隐藏。

## 输出目标（路由规则）

界面上的「输出目标」决定产物形态，默认是纯列表（上面那一节）。另两个目标会把条目**按类型分流**：

| 目标 | IP 条目 | 域名条目 | 策略字段 |
| --- | --- | --- | --- |
| Clash | `IP-CIDR,203.0.113.10/32,DIRECT` | `DOMAIN,example.com,DIRECT` | POLICY（可改 DIRECT / REJECT / 策略组） |
| v2ray | 进 `ip` 数组 | 进 `domain` 数组，带 `full:` / `domain:` / `keyword:` 前缀 | outboundTag |

**Clash** 每行是 `TYPE,ARGUMENT,POLICY(,no-resolve)`：

```text
IP-CIDR,203.0.113.10/32,DIRECT
DOMAIN,example.com,DIRECT
DOMAIN-SUFFIX,cdn.example.com,DIRECT
IP-CIDR,198.51.100.7/32,DIRECT,no-resolve
```

- 「域名匹配」可选 `DOMAIN`（精确）/ `DOMAIN-SUFFIX`（子域）/ `DOMAIN-KEYWORD`（关键字）。
- `*.example.com` 一律按 `DOMAIN-SUFFIX` 输出并去掉 `*.` 前缀。
- 「no-resolve」给 IP 规则追加第 4 列，跳过 DNS 解析。
- 文件格式选 JSON、YAML 或 JS 时，规则包在 `rules` 块里，可直接粘进 Clash 配置。

**v2ray / Xray** 输出 `RuleObject`（`type: field` + `domain`/`ip` + `outboundTag`）：

```json
{
  "routing": {
    "rules": [
      { "type": "field", "domain": ["full:example.com", "domain:cdn.example.com"], "outboundTag": "DIRECT" },
      { "type": "field", "ip": ["203.0.113.10", "198.51.100.7"], "outboundTag": "DIRECT" }
    ]
  }
}
```

- 域名前缀随「域名匹配」变化：精确 → `full:`，后缀 → `domain:`，关键字 → `keyword:`。
- 只有域名或只有 IP 时，只会输出对应的那一条规则。
- 结构化输出（json / yaml / js）不分地区——地区应由不同的 `outboundTag` 表达；txt 仍可用 `# 地区` 注释分段。

两个目标都**只输出 host**（端口与地区不进入规则行）。界面按目标和文件格式显示可用选项。v2ray 的 TXT 文件只列出 IP 和域名匹配项，选择 JSON、YAML 或 JS 后可设置出站标签。

## 访问密码（服务端校验）

线上站点由 `src/worker.js` 统一鉴权，**密码和会话签名密钥不进入任何前端文件**。密码配置任选一种；此外，必须单独设置会话密钥：

| 方式 | 怎么配 | 特点 |
| --- | --- | --- |
| 加密变量（线上推荐） | `npx wrangler secret put APP_PASSWORD` | 加密存储，不进仓库、面板不回显 |
| 明文变量 | `wrangler.jsonc` 的 `vars.APP_PASSWORD`，或 Dashboard → Settings → Variables | 最方便，但值会进仓库、面板可见 |
| 哈希变量（可安全提交） | `npm run hash -- "你的密码"` 生成，填进 `vars.APP_PASSWORD_HASH` | 只提交 PBKDF2-SHA256 哈希，泄露也拿不到原密码 |

- 同时配置时**以 `APP_PASSWORD_HASH` 为准**，明文会被忽略。
- 会话签名使用独立的 `SESSION_SECRET`；公开的密码哈希不能用来伪造会话。
- 运行 `npm run session-secret` 生成随机会话密钥。生产环境通过 `npx wrangler secret put SESSION_SECRET` 保存；本地开发将其填入 `.dev.vars`。不要把真实密钥提交到仓库。
- 支持两种哈希格式：`pbkdf2:<迭代数>:<salt base64url>:<hash base64url>`（`npm run hash` 默认 10 万次迭代，Worker 接受 1000–1000000）与 `sha256:<64 位十六进制>`。
- 修改当前生效的密码配置或更换 `SESSION_SECRET`，旧会话立即失效；忘记会话密钥时重新生成并替换即可，用户需要重新登录。
- 未配置密码（明文或哈希）或未配置 `SESSION_SECRET` 时**失败关闭**（整站 500 并提示怎么配）。

其余行为：

- 未登录访问其余路径 → 302 到 `/login`；公开的只有登录页、它的样式表与界面字体 `/fonts/noto-sans-sc-ui.woff2`，以及 `/favicon.svg`、`/favicon.ico`、`/robots.txt`。
- 提交正确密码 → 发放 `HttpOnly; SameSite=Lax; Max-Age=7d` 的会话 Cookie（https 下额外带 `Secure`），值是「过期时间 + HMAC-SHA256 签名」，无状态、无需 KV。
- 篡改过期时间、伪造签名、用旧密码签发的会话一律无效；**改密码会让所有旧会话立即失效**。
- 顶栏「锁定」按钮指向 `/__logout`，清 Cookie 回到登录页；本地直接打开（`file://`）时没有服务端会话，该按钮不显示，顶栏改为显示「本地模式」。

比较长度相同的密码输入时，按固定长度逐字节比较，不会因某个字符不匹配而提前结束；输入长度不同时会提前返回。

> 注意：这是**线上**的保护。把 `public/` 目录拷到自己电脑上双击 `index.html` 是绕过 Worker 的本地使用，不受门禁约束。

## 部署到 Cloudflare Workers

部署形态是 **Worker + 静态资源**：`src/worker.js` 作为入口（`run_worker_first` 保证它先于静态资源执行），
`public/` 通过 `env.ASSETS` 绑定发布。鉴权必须在 Worker 里做，所以只能用 wrangler 部署，
在 Dashboard 里单独上传 `public/` 不会带上这层保护。

部署和本地开发都要先安装依赖：

```bash
npm install
```

部署上线：

```bash
npx wrangler login                        # 首次
npx wrangler secret put APP_PASSWORD      # 设置访问密码（必做）
npm run session-secret                    # 生成随机会话签名密钥
npx wrangler secret put SESSION_SECRET    # 粘贴上一步输出（必做）
npm run deploy                            # 发布到 https://ip-router-convert.<你的子域>.workers.dev
```

### 本地开发

```bash
cp .dev.vars.example .dev.vars   # 填入 APP_PASSWORD 与 SESSION_SECRET
npm run session-secret           # 生成 SESSION_SECRET 并填入 .dev.vars
npm run dev                      # http://localhost:8787
```

## 目录结构

```text
public/
  index.html    界面
  login.html    登录页
  style.css     转换器和登录页共用的响应式布局与浅色、深色主题
  app.js        交互逻辑
  core.js       解析 + 序列化核心（window.IPRouter；Node ESM/CommonJS 均可导入）
  favicon.svg   站点图标
src/
  worker.js     鉴权 Worker（密码校验、会话 Cookie、静态资源放行）
test/
  core.test.mjs     核心单元测试（node:test）
  ui.smoke.test.mjs 界面冒烟测试（jsdom）
  worker.test.mjs   鉴权 Worker 测试
scripts/
  hash-password.mjs 生成 APP_PASSWORD_HASH（npm run hash -- "密码"）
  generate-session-secret.mjs 生成 SESSION_SECRET（npm run session-secret）
.dev.vars.example 本地开发用的环境变量样例
wrangler.jsonc  Worker + 静态资源配置
```

核心 API（`window.IPRouter`）：

```js
IPRouter.parse(text)
// -> { entries: [{ host, port, region, kind, line, raw }],
//      errors:  [{ line, raw, code, message }],
//      stats:   { total, valid, invalid, withPort, withRegion, withIp, withDomain, regions } }

IPRouter.serialize(result, {
  target, format, view, syntax, jsStyle, typeToken,
  domainMatch, policy, noResolve, header
})
// target:     "plain" | "clash" | "v2ray"        (默认 plain)
// format:     "txt" | "json" | "yaml" | "js"
// view:       "flat" | "grouped"
// syntax:     "ip" | "ip_port" | "ip_port_region"
//           | "comma_line" | "comma_inline" | "typed" | "typed_action"   (仅 target=plain)
// typeToken:  "auto" | "DOMAIN" | "IP"           (仅 plain 的 typed 布局)
// domainMatch:"exact" | "suffix" | "keyword"     (clash / v2ray)
// policy:     策略词 / outboundTag / ACTION，默认 "DIRECT" (clash / v2ray / plain 的 typed_action)
// noResolve:  布尔，Clash IP 规则追加 no-resolve  (仅 clash)
// jsStyle:    "esm" | "cjs" | "var"              (仅 js)
// header:     布尔，是否输出文件头注释，默认 true（JSON 始终没有）
// action:     policy 的别名，两者给一个即可

IPRouter.dedupe(entries, mode)      // mode: "off" | "host" | "host_port" | "full" -> { entries, removed }
IPRouter.sortEntries(entries, mode) // mode: "off" | "host_asc" | "host_desc" | "region" -> entries
IPRouter.DEDUPE / IPRouter.SORT     // 上述模式的常量
```
