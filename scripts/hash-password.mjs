const password = process.argv.slice(2).join(" ");
if (!password) {
  console.error('用法: npm run hash -- "你的密码"');
  process.exit(1);
}

const ITERATIONS = 100000;
const salt = crypto.getRandomValues(new Uint8Array(16));
const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
const bits = await crypto.subtle.deriveBits(
  { name: "PBKDF2", salt: salt, iterations: ITERATIONS, hash: "SHA-256" },
  key,
  256
);
const b64 = (bytes) => Buffer.from(bytes).toString("base64url");

// 把这一行整段填进 wrangler.jsonc 的 vars.APP_PASSWORD_HASH（或 Cloudflare 面板的变量）
console.log("pbkdf2:" + ITERATIONS + ":" + b64(salt) + ":" + b64(new Uint8Array(bits)));
