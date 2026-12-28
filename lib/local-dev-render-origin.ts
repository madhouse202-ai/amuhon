import { consistentLocalForwarding } from "./local-dev-same-origin.ts";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type LocalDevelopmentOriginResult =
  | { origin: string; failureCode: null }
  | { origin: null; failureCode: "LOCAL_REQUEST_URL_REJECTED" | "LOCAL_ORIGIN_HEADER_REJECTED" | "LOCAL_ORIGIN_MISMATCH" | "LOCAL_HOST_HEADER_MISMATCH" | "LOCAL_ROUTE_PATH_REJECTED" };

/** Accept only a same-origin HTTP request addressed to this exact development route on loopback. */
export function inspectLocalDevelopmentOrigin(
  request: Pick<Request, "url" | "headers">,
  expectedPath: string,
): LocalDevelopmentOriginResult {
  let requestUrl: URL;
  try {
    requestUrl = new URL(request.url);
  } catch {
    return { origin: null, failureCode: "LOCAL_REQUEST_URL_REJECTED" };
  }

  const hostname = requestUrl.hostname.toLowerCase();
  if (requestUrl.protocol !== "http:" || !LOOPBACK_HOSTS.has(hostname) || !requestUrl.port ||
      requestUrl.username || requestUrl.password || requestUrl.search || requestUrl.hash) {
    return { origin: null, failureCode: "LOCAL_REQUEST_URL_REJECTED" };
  }
  if (requestUrl.pathname !== expectedPath) return { origin: null, failureCode: "LOCAL_ROUTE_PATH_REJECTED" };

  let originUrl: URL;
  try {
    const originHeader = request.headers.get("origin");
    if (!originHeader) return { origin: null, failureCode: "LOCAL_ORIGIN_HEADER_REJECTED" };
    originUrl = new URL(originHeader);
  } catch {
    return { origin: null, failureCode: "LOCAL_ORIGIN_HEADER_REJECTED" };
  }
  const originHostname = originUrl.hostname.toLowerCase();
  if (originUrl.protocol !== "http:" || !LOOPBACK_HOSTS.has(originHostname) || !originUrl.port ||
      originUrl.username || originUrl.password || originUrl.pathname !== "/" || originUrl.search || originUrl.hash) {
    return { origin: null, failureCode: "LOCAL_ORIGIN_HEADER_REJECTED" };
  }
  const hostHeader = request.headers.get("host")?.toLowerCase();
  let hostUrl: URL;
  try {
    if (!hostHeader) return { origin: null, failureCode: "LOCAL_HOST_HEADER_MISMATCH" };
    hostUrl = new URL(`http://${hostHeader}`);
  } catch {
    return { origin: null, failureCode: "LOCAL_HOST_HEADER_MISMATCH" };
  }
  if (!consistentLocalForwarding(request.headers, hostHeader, requestUrl.port) || hostUrl.protocol !== "http:" || !LOOPBACK_HOSTS.has(hostUrl.hostname.toLowerCase()) || !hostUrl.port ||
      hostUrl.username || hostUrl.password || hostUrl.pathname !== "/" || hostUrl.search || hostUrl.hash ||
      hostUrl.port !== requestUrl.port) {
    return { origin: null, failureCode: "LOCAL_HOST_HEADER_MISMATCH" };
  }
  // Next's development server may normalize the request URL hostname while
  // preserving the incoming Host header. Bind browser Origin to that actual
  // loopback Host and port instead of the framework-normalized URL hostname.
  if (originUrl.protocol !== requestUrl.protocol || originUrl.host.toLowerCase() !== hostUrl.host.toLowerCase()) {
    return { origin: null, failureCode: "LOCAL_ORIGIN_MISMATCH" };
  }
  return { origin: originUrl.origin, failureCode: null };
}

export function getLocalDevelopmentOrigin(
  request: Pick<Request, "url" | "headers">,
  expectedPath: string,
): string | null {
  const result = inspectLocalDevelopmentOrigin(request, expectedPath);
  return result.failureCode === null ? result.origin : null;
}
