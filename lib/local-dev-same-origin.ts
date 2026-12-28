const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const LOOPBACK_HOST_HEADER = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/iu;

/** Permit requests only from the same HTTP loopback origin in local development. */
export function isDevelopmentLoopbackSameOriginRequest(
  request: Request,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (env.NODE_ENV !== "development") return false;

  try {
    const requestUrl = new URL(request.url);
    const hostHeader = request.headers.get("host")?.toLowerCase();
    const originHeader = request.headers.get("origin");
    const fetchSite = request.headers.get("sec-fetch-site");

    if (requestUrl.protocol !== "http:" ||
        !LOOPBACK_HOSTS.has(requestUrl.hostname.toLowerCase()) ||
        requestUrl.username || requestUrl.password ||
        !hostHeader || !LOOPBACK_HOST_HEADER.test(hostHeader)) {
      return false;
    }

    if (!consistentLocalForwarding(request.headers, hostHeader, requestUrl.port)) return false;

    // Next.js may normalize request.url to localhost while the browser uses
    // 127.0.0.1 (or vice versa). Accept that alias only on the same local port.
    const hostUrl = new URL(`${requestUrl.protocol}//${hostHeader}`);
    if (hostUrl.protocol !== requestUrl.protocol ||
        !LOOPBACK_HOSTS.has(hostUrl.hostname.toLowerCase()) ||
        hostUrl.port !== requestUrl.port ||
        !originHeader || originHeader !== hostUrl.origin ||
        (fetchSite !== null && fetchSite !== "same-origin")) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

export function consistentLocalForwarding(headers: Headers, host: string, port: string): boolean {
  return !headers.has("forwarded") &&
    (headers.get("x-forwarded-host")?.toLowerCase() ?? host) === host &&
    (headers.get("x-forwarded-proto") ?? "http") === "http" &&
    (headers.get("x-forwarded-port") ?? port) === port;
}
