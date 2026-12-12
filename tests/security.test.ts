import test from "node:test";
import assert from "node:assert/strict";
import { BusinessError } from "../src/lib/authz";

process.env.LINK_ENCRYPTION_KEY = process.env.LINK_ENCRYPTION_KEY || "0".repeat(64);
process.env.LINK_FINGERPRINT_KEY = process.env.LINK_FINGERPRINT_KEY || "1".repeat(64);
process.env.LDC_PID = process.env.LDC_PID || "test-pid";
process.env.LDC_KEY = process.env.LDC_KEY || "test-key";

test("链接校验：拒绝非 HTTPS、IP、内网、账号密码与超长链接", async () => {
  const { validateLink } = await import("../src/lib/security");
  const domains = ["example.com", "*.example.com"];
  assert.throws(() => validateLink("http://example.com/a", domains), /HTTPS/);
  assert.throws(() => validateLink("https://127.0.0.1/a", domains), /内网|IP/);
  assert.throws(() => validateLink("https://192.168.1.10/a", domains), /内网|IP/);
  assert.throws(() => validateLink("https://localhost/a", domains), /内网|本机|IP/);
  assert.throws(() => validateLink("https://user:pass@example.com/a", domains), /账号密码/);
  assert.throws(() => validateLink("https://evil-example.com/a", domains), error =>
    error instanceof BusinessError && error.status === 400 && /域名/.test(error.message));
  assert.throws(() => validateLink("https://example.com.evil.io/a", domains), /域名/);
  assert.throws(() => validateLink(`https://example.com/${"a".repeat(8200)}`, domains), /8192/);
  assert.throws(() => validateLink("https://example.com/a b", domains), /空格|无效字符/);
});

test("链接校验：保留签名参数顺序与片段，按子域边界放行", async () => {
  const { validateLink } = await import("../src/lib/security");
  const raw = "https://One.Example.com/link-demo?b=2&a=1&sig=Zz9%2Fx#frag";
  const result = validateLink(raw, ["*.example.com"]);
  assert.equal(result.raw, raw);
  assert.equal(result.host, "one.example.com");
  assert.match(result.fingerprint, /^[a-f0-9]{64}$/);
  const same = validateLink("https://one.example.com/link-demo?b=2&a=1&sig=Zz9%2Fx#frag", ["*.example.com"]);
  assert.equal(same.fingerprint, result.fingerprint);
  const different = validateLink("https://one.example.com/link-demo?a=1&b=2&sig=Zz9%2Fx#frag", ["*.example.com"]);
  assert.notEqual(different.fingerprint, result.fingerprint);
});

test("链接校验：按任务白名单放行 Gemini 主域名", async () => {
  const { validateLink } = await import("../src/lib/security");
  assert.equal(validateLink("https://gemini.google.com", ["gemini.google.com"]).host, "gemini.google.com");
});

test("域名设置：接受粘贴的 HTTPS 根链接并保存标准域名", async () => {
  const { normalizeDomainEntry, validateLink } = await import("../src/lib/security");
  const domain = normalizeDomainEntry("https://one.google.com/");
  assert.equal(domain, "one.google.com");
  assert.equal(validateLink("https://one.google.com/share/abc", [domain]).host, "one.google.com");
  assert.equal(normalizeDomainEntry("*.Example.com"), "*.example.com");
  assert.equal(normalizeDomainEntry("https://*.example.com/"), "*.example.com");
  assert.throws(() => normalizeDomainEntry("http://example.com/"), /仅支持 HTTPS/);
  assert.throws(() => normalizeDomainEntry("https://example.com/path"), /不要包含/);
  assert.throws(() => normalizeDomainEntry("https://192.168.1.10/"), /不支持本机/);
});

test("金额解析：最多两位小数，拒绝负数与零", async () => {
  const { cents, amount } = await import("../src/lib/security");
  assert.equal(cents("5"), 500);
  assert.equal(cents("0.07"), 7);
  assert.equal(cents("123.45"), 12345);
  assert.equal(amount(7), "0.07");
  assert.throws(() => cents("-1"));
  assert.throws(() => cents("0"));
  assert.throws(() => cents("1.234"));
  assert.throws(() => cents("abc"));
});

test("抽签算法：同一输入确定可复现，取前 K 且顺序稳定", async () => {
  const { drawWinners } = await import("../src/lib/security");
  const codes = ["A01", "A02", "A03", "A04", "A05"];
  const first = drawWinners("seed-1", "task-1", codes, 2);
  const again = drawWinners("seed-1", "task-1", codes, 2);
  assert.deepEqual(first, again);
  assert.equal(first.length, 2);
  assert.deepEqual(drawWinners("seed-1", "task-1", codes, 99).slice().sort(), codes.slice().sort());
  assert.notDeepEqual(drawWinners("seed-2", "task-1", codes, 2), first);
});

test("支付签名：仅接受 MD5 且忽略 sign/sign_type 与空值", async () => {
  const { sign, verifySignature } = await import("../src/lib/gateway");
  const params = { pid: "p1", out_trade_no: "OL1", money: "5.00", empty: "", sign_type: "MD5" };
  const value = sign(params, "secret");
  assert.match(value, /^[a-f0-9]{32}$/);
  assert.equal(verifySignature({ ...params, sign: value }, "secret"), true);
  assert.equal(verifySignature({ ...params, sign: value }, "other"), false);
  assert.equal(verifySignature({ ...params, sign: value, sign_type: "RSA" }, "secret"), false);
  assert.equal(verifySignature({ ...params, sign: value.toUpperCase() }, "secret"), true);
});

test("LDC 收银台：回调 URL 为本站 HTTP(S) 地址且不超过 100 字符", async () => {
  const previous = process.env.APP_URL;
  process.env.APP_URL = "https://onelink.example";
  try {
    const { checkoutFields } = await import("../src/lib/gateway");
    const result = checkoutFields("OL202612120001", 100, { pid: "p1", key: "secret" });
    assert.equal(new URL(result.fields.notify_url).origin, "https://onelink.example");
    assert.equal(new URL(result.fields.return_url).searchParams.get("payment"), "OL202612120001");
    assert.ok(result.fields.notify_url.length <= 100);
    assert.ok(result.fields.return_url.length <= 100);
    assert.throws(() => checkoutFields("x".repeat(100), 100, { pid: "p1", key: "secret" }), /100 个字符/);
  } finally {
    if (previous === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = previous;
  }
});
