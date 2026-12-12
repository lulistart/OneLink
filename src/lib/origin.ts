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

/** Validate the browser source against the configured public site origin. */
export function isAllowedRequestOrigin(request: Request, configuredUrl: string, isProduction: boolean) {
  const originValue = request.headers.get("origin") || request.headers.get("referer") || "";
  const origin = normalizedOrigin(originValue, !request.headers.has("origin"));
  const expected = normalizedOrigin(configuredUrl, true);
  // APP_URL is the public origin. Comparing against a proxy-reconstructed
  // protocol can reject legitimate HTTPS form posts when the proxy reports
  // its internal HTTP connection as X-Forwarded-Proto.
  if (!origin || !expected || !sameSchemeAndPort(origin, expected)) return false;

  const sameConfiguredHost = origin.hostname.toLowerCase() === expected.hostname.toLowerCase();
  const configuredAlias = sameDomainOrWwwAlias(origin.hostname, expected.hostname);

  if (sameConfiguredHost || configuredAlias) return true;
  if (!isProduction && isLocalAlias(origin.hostname, expected.hostname)
    && sameSchemeAndPort(origin, expected)) return true;
  return false;
}
