import test from "node:test";
import assert from "node:assert/strict";
import { BusinessError } from "../src/lib/authz";
import { isAllowedRequestOrigin } from "../src/lib/origin";

process.env.LINK_ENCRYPTION_KEY = process.env.LINK_ENCRYPTION_KEY || "0".repeat(64);
process.env.LINK_FINGERPRINT_KEY = process.env.LINK_FINGERPRINT_KEY || "1".repeat(64);
process.env.LDC_PID = process.env.LDC_PID || "test-pid";
process.env.LDC_KEY = process.env.LDC_KEY || "test-key";

test("来源校验：以 APP_URL 为准，不受代理内部协议头影响", () => {
  const request = new Request("http://127.0.0.1:3108/api/action", {
    method: "POST",
    headers: { origin: "https://1key.kz.ci", host: "1key.kz.ci", "x-forwarded-proto": "http" }
  });
  assert.equal(isAllowedRequestOrigin(request, "https://1key.kz.ci", true), true);
});

test("来源校验：兼容默认 HTTPS 端口和 www 别名", () => {
  const request = new Request("http://127.0.0.1:3108/api/action", {
    method: "POST",
    headers: { origin: "https://www.1key.kz.ci:443", host: "www.1key.kz.ci", "x-forwarded-proto": "https" }
  });
  assert.equal(isAllowedRequestOrigin(request, "https://1key.kz.ci", true), true);
});

test("来源校验：拒绝跨站来源、缺少来源和无效来源", () => {
  const headers = { host: "1key.kz.ci", "x-forwarded-proto": "https" };
  assert.equal(isAllowedRequestOrigin(new Request("http://127.0.0.1:3108/api/action", {
    method: "POST", headers: { ...headers, origin: "https://evil.example" }
  }), "https://1key.kz.ci", true), false);
  assert.equal(isAllowedRequestOrigin(new Request("http://127.0.0.1:3108/api/action", {
    method: "POST", headers: { ...headers, origin: "http://1key.kz.ci" }
  }), "https://1key.kz.ci", true), false);
  assert.equal(isAllowedRequestOrigin(new Request("http://127.0.0.1:3108/api/action", {
    method: "POST", headers
  }), "https://1key.kz.ci", true), false);
  assert.equal(isAllowedRequestOrigin(new Request("http://127.0.0.1:3108/api/action", {
    method: "POST", headers: { ...headers, origin: "null" }
  }), "https://1key.kz.ci", true), false);
  assert.equal(isAllowedRequestOrigin(new Request("http://127.0.0.1:3108/api/action", {
    method: "POST", headers: { ...headers, referer: "https://1key.kz.ci/orders" }
  }), "https://1key.kz.ci", true), true);
});

test("来源校验：开发环境允许本机 localhost 与 127.0.0.1 别名", () => {
  const request = new Request("http://localhost:3108/api/action", {
    method: "POST",
    headers: { origin: "http://127.0.0.1:3108", host: "localhost:3108" }
  });
  assert.equal(isAllowedRequestOrigin(request, "http://localhost:3108", false), true);
});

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

test("域名与路径规则：支持纯域名、子域通配与 HTTPS 路径前缀通配", async () => {
  const { normalizeDomainEntry, sampleLinkForRule, validateLink } = await import("../src/lib/security");
  const domain = normalizeDomainEntry("https://one.google.com/");
  assert.equal(domain, "one.google.com");
  assert.equal(validateLink("https://one.google.com/share/abc", [domain]).host, "one.google.com");
  assert.equal(normalizeDomainEntry("*.Example.com"), "*.example.com");
  assert.equal(normalizeDomainEntry("https://*.example.com/"), "*.example.com");
  assert.equal(normalizeDomainEntry("https://example.com/*"), "example.com");

  const sheer = normalizeDomainEntry("https://Services.SheerID.com/verify/*");
  assert.equal(sheer, "https://services.sheerid.com/verify/*");
  assert.equal(normalizeDomainEntry("services.sheerid.com/verify/*"), sheer);
  assert.equal(validateLink(sampleLinkForRule(sheer), [sheer]).host, "services.sheerid.com");
  assert.equal(
    validateLink("https://services.sheerid.com/verify/67c8c14f5f17a83b745e3f82/?verificationId=abc123", [sheer]).host,
    "services.sheerid.com"
  );
  assert.equal(
    validateLink("https://services.sheerid.com/verify/?verificationId=abc123", [sheer]).host,
    "services.sheerid.com"
  );

  // 拒绝不匹配路径、前缀混淆与路径穿越
  assert.throws(() => validateLink("https://services.sheerid.com/", [sheer]), /域名或路径/);
  assert.throws(() => validateLink("https://services.sheerid.com/verify", [sheer]), /域名或路径/);
  assert.throws(() => validateLink("https://services.sheerid.com/verify-evil/123", [sheer]), /域名或路径/);
  assert.throws(() => validateLink("https://services.sheerid.com/verify/../admin", [sheer]), /域名或路径/);
  assert.throws(() => validateLink("https://services.sheerid.com/verify/%2e%2e/admin", [sheer]), /域名或路径|跳转片段/);
  assert.throws(() => validateLink("https://services.sheerid.com/verify/a%2f..%2fadmin", [sheer]), /跳转片段/);
  assert.throws(() => validateLink("https://sub.services.sheerid.com/verify/123", [sheer]), /域名或路径/);

  // 支持子域通配 + 路径前缀通配
  const subRule = normalizeDomainEntry("https://*.sheerid.com/verify/*");
  assert.equal(subRule, "https://*.sheerid.com/verify/*");
  assert.equal(validateLink(sampleLinkForRule(subRule), [subRule]).host, "test.sheerid.com");

  // 拒绝非法规则
  assert.throws(() => normalizeDomainEntry("http://services.sheerid.com/verify/*"), /仅支持 HTTPS/);
  assert.throws(() => normalizeDomainEntry("https://services.sheerid.com/verify/*?a=1"), /不要包含/);
  assert.throws(() => normalizeDomainEntry("https://services.sheerid.com/verify/*#frag"), /不要包含/);
  assert.throws(() => normalizeDomainEntry("https://services.sheerid.com:8443/verify/*"), /不要包含/);
  assert.throws(() => normalizeDomainEntry("https://services.sheerid.com/verify/*/edit"), /路径末尾/);
  assert.throws(() => normalizeDomainEntry("https://services.sheerid.com/verify/../admin"), /路径规则格式无效/);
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

test("LDC 易支付兼容协议：收银台字段与 MD5 签名符合官方格式", async () => {
  const previous = process.env.APP_URL;
  process.env.APP_URL = "https://onelink.example";
  try {
    const { checkoutFields, verifySignature } = await import("../src/lib/gateway");
    const result = checkoutFields("OL202612120001", 100, { pid: "p1", key: "secret" });
    assert.equal(result.action, "https://credit.linux.do/epay/pay/submit.php");
    assert.deepEqual(Object.keys(result.fields).sort(), [
      "money", "name", "notify_url", "out_trade_no", "pid", "return_url", "sign", "sign_type", "type"
    ].sort());
    assert.equal(result.fields.pid, "p1");
    assert.equal(result.fields.type, "epay");
    assert.equal(result.fields.name, "OneLink 加急处理");
    assert.equal(result.fields.money, "1.00");
    assert.equal(result.fields.sign_type, "MD5");
    assert.equal(verifySignature(result.fields, "secret"), true);
  } finally {
    if (previous === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = previous;
  }
});

test("LDC checkout action：使用当前站点的相对路径", async () => {
  const { checkout } = await import("../src/lib/gateway");
  assert.equal(checkout("4d0ec655-ee3f-42b8-95ca-05ae7cd52123"), "/api/orders/4d0ec655-ee3f-42b8-95ca-05ae7cd52123/checkout");
});

test("加解密与权限辅助：校验 GCM IV/Tag 长度、金额返回 BusinessError 400、封禁管理员无权限", async () => {
  const { encrypt, decrypt, cents } = await import("../src/lib/security");
  const { BusinessError, isActiveOwner, isActiveStaff, isUuid } = await import("../src/lib/authz");
  const cipher = encrypt("https://example.com/secret?k=1");
  assert.equal(decrypt(cipher), "https://example.com/secret?k=1");
  const [iv, tag, body] = cipher.split(".");
  assert.throws(() => decrypt(`${iv}.${tag.slice(0, 8)}.${body}`), BusinessError);
  assert.throws(() => decrypt("invalid"), BusinessError);
  assert.throws(() => cents("-1"), (err: unknown) => err instanceof BusinessError && err.status === 400);

  const bannedOwner = {
    id: "00000000-0000-4000-8000-000000000001", linuxdo_id: "1", username: "a", name: "a",
    avatar: "", trust_level: 3, role: "OWNER" as const, banned: true
  };
  assert.equal(isActiveStaff(bannedOwner), false);
  assert.equal(isActiveOwner(bannedOwner), false);
  assert.equal(isActiveOwner({ ...bannedOwner, banned: false }), true);
  assert.equal(isUuid("4d0ec655-ee3f-42b8-95ca-05ae7cd52123"), true);
  assert.equal(isUuid("not-a-uuid"), false);
});
