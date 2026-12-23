/**
 * 鉴权 Worker：静态资源在 ASSETS 里，本脚本是唯一的入口。
 * 密码与会话签名密钥只存在服务端环境变量，不会进入任何前端文件。
 * 校验通过后发放 HttpOnly Cookie，值为「过期时间 + HMAC 签名」，无状态、无需存储。
 */

const COOKIE_NAME = "ip_routes_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
const SESSION_PAYLOAD = "ip-routes-session-v1";

// 登录页自身需要的公开资源，其余一律要求已登录
const PUBLIC_PATHS = new Set([
  "/login",
  "/login.html",
  "/style.css",
  "/fonts/noto-sans-sc-ui.woff2",
  "/login.css",
  "/favicon.svg",
  "/favicon.ico",
  "/robots.txt",
]);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const secret = env || {};
    const password = secret.APP_PASSWORD || "";
    const hashSpec = secret.APP_PASSWORD_HASH || "";
    const sessionSecret = secret.SESSION_SECRET || "";

    // 未配置密码时失败关闭：宁可全站不可用，也不能裸奔
    if ((!password && !hashSpec) || !sessionSecret) return missingSecret();

    if (url.pathname === "/__auth") {
      if (request.method !== "POST") return redirect("/login", 303);
      const submitted = await readPassword(request);
      if (!(await verifyPassword(submitted, password, hashSpec))) return redirect("/login?e=1", 303);

      const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;
      const token = await sign(sessionKey(sessionSecret, password, hashSpec), exp);
      const cookie = [
        COOKIE_NAME + "=" + exp + "." + token,
        "Path=/",
        "HttpOnly",
        "SameSite=Lax",
        "Max-Age=" + SESSION_TTL_SECONDS,
      ];
      if (url.protocol === "https:") cookie.push("Secure");
      return redirect("/", 303, { "set-cookie": cookie.join("; ") });
    }

    if (url.pathname === "/__logout") {
      const cookie = [COOKIE_NAME + "=", "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
      if (url.protocol === "https:") cookie.push("Secure");
      return redirect("/login", 303, { "set-cookie": cookie.join("; ") });
    }

    if (url.pathname === "/login" || url.pathname === "/login.html") {
      return serveAsset(env, request, url, "/login.html");
    }

    if (PUBLIC_PATHS.has(url.pathname)) return env.ASSETS.fetch(request);

    if (await isAuthenticated(request, sessionKey(sessionSecret, password, hashSpec))) return env.ASSETS.fetch(request);

    return redirect("/login", 302);
  },
};

function serveAsset(env, request, url, pathname) {
  const target = new URL(pathname, url);
  return env.ASSETS.fetch(new Request(target.toString(), { method: "GET", headers: request.headers }));
}

function redirect(location, status, extraHeaders) {
  const headers = { location: location, "cache-control": "no-store" };
  if (extraHeaders) Object.assign(headers, extraHeaders);
  return new Response(null, { status: status || 302, headers: headers });
}

// 会话签名用的密钥：换了任何一种密码配置，旧会话都应立即失效
function sessionKey(sessionSecret, password, hashSpec) {
  const passwordVersion = hashSpec ? "hash:" + hashSpec : "plain:" + password;
  return sessionSecret + "|" + passwordVersion;
}

// 支持三种配置：APP_PASSWORD（明文，Secret 或 vars）与 APP_PASSWORD_HASH（哈希，可安全提交）
// 哈希优先：一旦配置了 APP_PASSWORD_HASH，明文配置即被忽略
async function verifyPassword(submitted, password, hashSpec) {
  if (hashSpec) return verifyHash(submitted, hashSpec);
  return timingSafeEqual(submitted, password);
}

async function verifyHash(submitted, spec) {
  const raw = String(spec).trim();
  const lower = raw.toLowerCase();
  const bytes = new TextEncoder().encode(submitted);

  if (lower.startsWith("sha256:")) {
    const expected = lower.slice(7).trim();
    if (!/^[0-9a-f]{64}$/.test(expected)) return false;
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return timingSafeEqual(toHex(new Uint8Array(digest)), expected);
  }

  if (lower.startsWith("pbkdf2:")) {
    const parts = raw.split(":");
    if (parts.length !== 4) return false;
    const iterations = Number(parts[1]);
    if (!Number.isInteger(iterations) || iterations < 1000 || iterations > 1000000) return false;
    let salt;
    try {
      salt = fromBase64Url(parts[2]);
    } catch (err) {
      return false;
    }
    if (!salt.length) return false;
    const key = await crypto.subtle.importKey("raw", bytes, "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt: salt, iterations: iterations, hash: "SHA-256" },
      key,
      256
    );
    return timingSafeEqual(toBase64Url(new Uint8Array(bits)), parts[3]);
  }

  return false;
}

function toHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

function fromBase64Url(value) {
  const normalized = String(value).replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function toBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function readPassword(request) {
  try {
    const form = await request.formData();
    const value = form.get("password");
    return typeof value === "string" ? value : "";
  } catch (err) {
    return "";
  }
}

function getCookie(header, name) {
  if (!header) return null;
  const parts = header.split(";");
  for (let i = 0; i < parts.length; i++) {
    const eq = parts[i].indexOf("=");
    if (eq < 0) continue;
    if (parts[i].slice(0, eq).trim() === name) return parts[i].slice(eq + 1).trim();
  }
  return null;
}

async function sign(password, exp) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const data = new TextEncoder().encode(SESSION_PAYLOAD + "|" + exp);
  const signature = await crypto.subtle.sign("HMAC", key, data);
  return base64url(new Uint8Array(signature));
}

async function isAuthenticated(request, password) {
  const raw = getCookie(request.headers.get("cookie"), COOKIE_NAME);
  if (!raw) return false;
  const dot = raw.indexOf(".");
  if (dot <= 0) return false;
  const exp = Number(raw.slice(0, dot));
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  const expected = await sign(password, exp);
  return timingSafeEqual(raw.slice(dot + 1), expected);
}

// 定长比较，避免逐字符短路带来的时间差
function timingSafeEqual(a, b) {
  const left = new TextEncoder().encode(String(a));
  const right = new TextEncoder().encode(String(b));
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

function base64url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function missingSecret() {
  const html =
    '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    "<title>未配置密码</title><style>" +
    "body{margin:0;min-height:100vh;display:grid;place-items:center;background:#000;color:#ededed;" +
    'font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Arial,"Noto Sans SC",sans-serif;padding:24px}' +
    ".card{max-width:520px;border:1px solid #262626;border-radius:8px;padding:24px}" +
    "h1{font-size:16px;margin:0 0 12px}code{background:#111;border:1px solid #262626;border-radius:4px;padding:1px 5px}" +
    "p{margin:8px 0;color:#a1a1a1}</style></head><body><div class=\"card\">" +
    "<h1>尚未配置访问密码</h1>" +
    "<p>这个站点由鉴权 Worker 保护，但没有配置有效的密码（<code>APP_PASSWORD</code> 或 <code>APP_PASSWORD_HASH</code>）和独立的 <code>SESSION_SECRET</code>，因此已失败关闭（全站不可访问）。</p>" +
    "<p>配置任意一种密码，再单独配置会话密钥：</p>" +
    "<p>① 环境变量（加密）：<code>npx wrangler secret put APP_PASSWORD</code><br>" +
    "② 环境变量（明文，写在 wrangler.jsonc 的 vars 里）：<code>APP_PASSWORD</code><br>" +
    "③ 环境变量（哈希，可安全提交）：<code>APP_PASSWORD_HASH</code>，用 <code>npm run hash -- \"你的密码\"</code> 生成</p>" +
    "<p>本地开发把它们写进 <code>.dev.vars</code>；可用 <code>npm run session-secret</code> 生成随机会话密钥。</p>" +
    "</div></body></html>";
  return new Response(html, {
    status: 500,
    headers: { "content-type": "text/html;charset=utf-8", "cache-control": "no-store" },
  });
}
