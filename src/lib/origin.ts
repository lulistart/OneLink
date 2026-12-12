const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

function normalizedOrigin(value: string, allowPath = false): URL | null {
  try {
    const url = new URL(value);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return null;
    if (!allowPath && (url.pathname !== "/" || url.search || url.hash)) return null;
    return url;
  } catch {
    return null;
  }
}

function publicRequestOrigin(request: Request): URL | null {
  let requestUrl: URL;
  try { requestUrl = new URL(request.url); }
  catch { return null; }

  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",", 1)[0]?.trim().toLowerCase();
  const protocol = forwardedProto || requestUrl.protocol.slice(0, -1);
  const host = request.headers.get("host")?.trim() || requestUrl.host;
  if ((protocol !== "http" && protocol !== "https") || !host || /[\s,@/?#\\]/.test(host)) return null;
  return normalizedOrigin(`${protocol}://${host}`);
}

function isLocalAlias(left: string, right: string) {
  const host = (value: string) => value.toLowerCase().replace(/^\[|\]$/g, "");
  return LOCAL_HOSTS.has(host(left)) && LOCAL_HOSTS.has(host(right));
}

function sameSchemeAndPort(left: URL, right: URL) {
  return left.protocol === right.protocol && left.port === right.port;
}

function sameDomainOrWwwAlias(left: string, right: string) {
  const a = left.toLowerCase();
  const b = right.toLowerCase();
  return a === b || a === `www.${b}` || b === `www.${a}`;
}

/** Validate the browser source against the public request origin behind the trusted reverse proxy. */
export function isAllowedRequestOrigin(request: Request, configuredUrl: string, isProduction: boolean) {
  const originValue = request.headers.get("origin") || request.headers.get("referer") || "";
  const origin = normalizedOrigin(originValue, !request.headers.has("origin"));
  const expected = normalizedOrigin(configuredUrl, true);
  const target = publicRequestOrigin(request);
  if (!origin || !expected || !target || !sameSchemeAndPort(origin, target)) return false;

  const sameRequestHost = origin.hostname.toLowerCase() === target.hostname.toLowerCase();
  const sameConfiguredHost = origin.hostname.toLowerCase() === expected.hostname.toLowerCase();
  const configuredAlias = sameDomainOrWwwAlias(origin.hostname, expected.hostname);

  if (sameRequestHost && (sameConfiguredHost || configuredAlias)) return true;
  if (!isProduction && isLocalAlias(origin.hostname, expected.hostname)
    && sameSchemeAndPort(origin, expected)) return true;
  return false;
}
