import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.js";

const PASSWORD = "s3cret-pass";
const SESSION_SECRET = "test-session-secret-".repeat(3);
const BASE = "https://example.com";

function makeEnv(password) {
  return {
    APP_PASSWORD: password === undefined ? PASSWORD : password,
    SESSION_SECRET,
    ASSETS: {
      async fetch(request) {
        return new Response("asset:" + new URL(request.url).pathname, { status: 200 });
      },
    },
  };
}

const get = (path, headers) => new Request(BASE + path, { headers: headers || {} });

async function postAuth(password, env) {
  return worker.fetch(
    new Request(BASE + "/__auth", {
      method: "POST",
      body: new URLSearchParams({ password: password }),
      headers: { "content-type": "application/x-www-form-urlencoded" },
    }),
    env || makeEnv()
  );
}

function sessionCookie(res) {
  return (res.headers.get("set-cookie") || "").split(";")[0];
}

async function signFor(sessionSecret, passwordVersion, exp) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(sessionSecret + "|" + passwordVersion),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode("ip-routes-session-v1|" + exp)
  );
  let binary = "";
  for (const b of new Uint8Array(sig)) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function envWith(overrides) {
  return Object.assign(
    {
      SESSION_SECRET,
      ASSETS: {
        async fetch(request) {
          return new Response("asset:" + new URL(request.url).pathname, { status: 200 });
        },
      },
    },
    overrides
  );
}

async function sha256Spec(password) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(password));
  return "sha256:" + Buffer.from(new Uint8Array(digest)).toString("hex");
}

async function pbkdf2Spec(password, iterations) {
  const rounds = iterations || 1000;
  const salt = new Uint8Array(16).fill(7);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: salt, iterations: rounds, hash: "SHA-256" },
    key,
    256
  );
  return "pbkdf2:" + rounds + ":" + Buffer.from(salt).toString("base64url") + ":" + Buffer.from(new Uint8Array(bits)).toString("base64url");
}

test("未配置 APP_PASSWORD 时失败关闭（500）", async () => {
  const res = await worker.fetch(get("/"), { SESSION_SECRET, ASSETS: makeEnv().ASSETS });
  assert.equal(res.status, 500);
  assert.match(res.headers.get("content-type"), /text\/html/);
  assert.match(await res.text(), /APP_PASSWORD/);
});

test("未配置 SESSION_SECRET 时失败关闭（500）", async () => {
  const env = makeEnv();
  delete env.SESSION_SECRET;
  const res = await worker.fetch(get("/"), env);
  assert.equal(res.status, 500);
  assert.match(await res.text(), /SESSION_SECRET/);
});

test("未登录访问受保护路径一律 302 到 /login", async () => {
  const env = makeEnv();
  for (const path of ["/", "/index.html", "/app.js", "/core.js", "/fonts/OFL.txt", "/?x=1"]) {
    const res = await worker.fetch(get(path), env);
    assert.equal(res.status, 302, path);
    assert.equal(res.headers.get("location"), "/login", path);
    assert.equal(res.headers.get("cache-control"), "no-store", path);
  }
});

test("登录页、样式表与界面字体无需登录即可访问", async () => {
  const env = makeEnv();
  const login = await worker.fetch(get("/login"), env);
  assert.equal(login.status, 200);
  assert.equal(await login.text(), "asset:/login.html");

  const css = await worker.fetch(get("/style.css"), env);
  assert.equal(css.status, 200);
  assert.equal(await css.text(), "asset:/style.css");

  const font = await worker.fetch(get("/fonts/noto-sans-sc-ui.woff2"), env);
  assert.equal(font.status, 200);
  assert.equal(await font.text(), "asset:/fonts/noto-sans-sc-ui.woff2");
});

test("错误密码 303 回登录页并带错误标记，且不发 cookie", async () => {
  const res = await postAuth("wrong");
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/login?e=1");
  assert.equal(res.headers.get("set-cookie"), null);
});

test("空密码与非 POST 都回到登录页", async () => {
  assert.equal((await postAuth("")).headers.get("location"), "/login?e=1");
  const res = await worker.fetch(get("/__auth"), makeEnv());
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/login");
});

test("正确密码发放 HttpOnly 会话 cookie 并跳回首页", async () => {
  const res = await postAuth(PASSWORD);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/");
  const raw = res.headers.get("set-cookie");
  assert.match(raw, /ip_routes_session=\d+\.[A-Za-z0-9_-]+/);
  assert.match(raw, /HttpOnly/);
  assert.match(raw, /SameSite=Lax/);
  assert.match(raw, /Path=\//);
  assert.match(raw, /Max-Age=604800/);
  assert.match(raw, /Secure/, "https 下应带 Secure");
});

test("本地 http 开发时不带 Secure，避免浏览器拒收", async () => {
  const env = makeEnv();
  const res = await worker.fetch(
    new Request("http://localhost:8787/__auth", {
      method: "POST",
      body: new URLSearchParams({ password: PASSWORD }),
      headers: { "content-type": "application/x-www-form-urlencoded" },
    }),
    env
  );
  assert.equal(res.status, 303);
  assert.doesNotMatch(res.headers.get("set-cookie"), /Secure/);
});

test("持有有效 cookie 可以拿到受保护资源", async () => {
  const env = makeEnv();
  const cookie = sessionCookie(await postAuth(PASSWORD, env));
  const res = await worker.fetch(get("/", { cookie: cookie }), env);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "asset:/");
});

test("篡改过期时间、伪造签名、换密码签发的 cookie 全部无效", async () => {
  const env = makeEnv();
  const good = sessionCookie(await postAuth(PASSWORD, env));
  const [exp, sig] = good.split("=")[1].split(".");

  const tampered = "ip_routes_session=" + (Number(exp) + 999) + "." + sig;
  assert.equal((await worker.fetch(get("/", { cookie: tampered }), env)).status, 302);

  const forged = "ip_routes_session=" + exp + "." + "AAAA";
  assert.equal((await worker.fetch(get("/", { cookie: forged }), env)).status, 302);

  const expiredExp = Math.floor(Date.now() / 1000) - 10;
  const expired = "ip_routes_session=" + expiredExp + "." + (await signFor(SESSION_SECRET, "plain:" + PASSWORD, expiredExp));
  assert.equal((await worker.fetch(get("/", { cookie: expired }), env)).status, 302);

  const otherKey = "ip_routes_session=" + exp + "." + (await signFor(SESSION_SECRET, "plain:other-password", Number(exp)));
  assert.equal((await worker.fetch(get("/", { cookie: otherKey }), env)).status, 302);

  assert.equal((await worker.fetch(get("/", { cookie: "garbage" }), env)).status, 302);
  assert.equal((await worker.fetch(get("/", { cookie: "ip_routes_session=nodot" }), env)).status, 302);
});

test("退出登录清除 cookie", async () => {
  const res = await worker.fetch(get("/__logout"), makeEnv());
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/login");
  assert.match(res.headers.get("set-cookie"), /Max-Age=0/);
  assert.match(res.headers.get("set-cookie"), /HttpOnly/);
});

test("改密码后旧会话立即失效", async () => {
  const oldCookie = sessionCookie(await postAuth(PASSWORD));
  const res = await worker.fetch(get("/", { cookie: oldCookie }), makeEnv("new-password"));
  assert.equal(res.status, 302);
});

test("更换 SESSION_SECRET 后旧会话立即失效", async () => {
  const env = makeEnv();
  const oldCookie = sessionCookie(await postAuth(PASSWORD, env));
  const rotated = Object.assign({}, env, { SESSION_SECRET: "rotated-session-secret-".repeat(3) });
  assert.equal((await worker.fetch(get("/", { cookie: oldCookie }), rotated)).status, 302);
});

test("更换当前生效的密码哈希后旧会话立即失效", async () => {
  const first = envWith({ APP_PASSWORD_HASH: await pbkdf2Spec(PASSWORD) });
  const oldCookie = sessionCookie(await postAuth(PASSWORD, first));
  const rotated = envWith({ APP_PASSWORD_HASH: await pbkdf2Spec("new-password", 1001) });
  assert.equal((await worker.fetch(get("/", { cookie: oldCookie }), rotated)).status, 302);
});

test("APP_PASSWORD_HASH：sha256 形式可用，且无需 APP_PASSWORD", async () => {
  const env = envWith({ APP_PASSWORD_HASH: await sha256Spec(PASSWORD) });
  const ok = await postAuth(PASSWORD, env);
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get("location"), "/");
  const bad = await postAuth("wrong", env);
  assert.equal(bad.headers.get("location"), "/login?e=1");
});

test("公开密码哈希不能单独签发有效会话", async () => {
  const hashSpec = await sha256Spec(PASSWORD);
  const env = envWith({ APP_PASSWORD_HASH: hashSpec });
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const forged = "ip_routes_session=" + exp + "." + (await signFor(hashSpec, "hash:" + hashSpec, exp));
  assert.equal((await worker.fetch(get("/", { cookie: forged }), env)).status, 302);
});

test("APP_PASSWORD_HASH：pbkdf2 形式可用", async () => {
  const env = envWith({ APP_PASSWORD_HASH: await pbkdf2Spec(PASSWORD) });
  const ok = await postAuth(PASSWORD, env);
  assert.equal(ok.headers.get("location"), "/");
  assert.equal((await postAuth(PASSWORD + "x", env)).headers.get("location"), "/login?e=1");
  const cookie = sessionCookie(ok);
  assert.equal((await worker.fetch(get("/", { cookie: cookie }), env)).status, 200);
});

test("哈希优先：同时配置时明文被忽略", async () => {
  const env = envWith({ APP_PASSWORD: "plain-pass", APP_PASSWORD_HASH: await pbkdf2Spec("hash-pass") });
  assert.equal((await postAuth("plain-pass", env)).headers.get("location"), "/login?e=1");
  assert.equal((await postAuth("hash-pass", env)).headers.get("location"), "/");
});

test("切换密码配置方式后旧会话失效", async () => {
  const plainEnv = envWith({ APP_PASSWORD: PASSWORD });
  const oldCookie = sessionCookie(await postAuth(PASSWORD, plainEnv));
  assert.equal((await worker.fetch(get("/", { cookie: oldCookie }), plainEnv)).status, 200);

  const hashEnv = envWith({ APP_PASSWORD_HASH: await pbkdf2Spec(PASSWORD) });
  assert.equal((await worker.fetch(get("/", { cookie: oldCookie }), hashEnv)).status, 302);
});

test("畸形哈希配置一律拒绝且不抛异常", async () => {
  const bad = [
    "sha256:zzzz",
    "sha256:" + "a".repeat(63),
    "pbkdf2:1000:onlythree",
    "pbkdf2:10:AAAA:BBBB",
    "pbkdf2:9999999:AAAA:BBBB",
    "md5:whatever",
    "   ",
  ];
  for (const spec of bad) {
    const env = envWith({ APP_PASSWORD_HASH: spec });
    const res = await postAuth(PASSWORD, env);
    assert.equal(res.headers.get("location"), "/login?e=1", JSON.stringify(spec));
  }
});

test("空的哈希等于未配置，仍然失败关闭", async () => {
  const res = await postAuth(PASSWORD, envWith({ APP_PASSWORD_HASH: "" }));
  assert.equal(res.status, 500);
});

test("登录成功后重定向到首页，而不是回到登录页", async () => {
  const res = await postAuth(PASSWORD);
  assert.notEqual(res.headers.get("location"), "/login");
  assert.equal(res.headers.get("location"), "/");
});
