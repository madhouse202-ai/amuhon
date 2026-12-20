const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type AdminAuthorization =
  | { allowed: true; userId: string }
  | { allowed: false; reason: "admin_id_unconfigured" | "unauthenticated" | "forbidden" };

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function authorizeAdminSubject(configuredAdminId: string | undefined, subject: unknown, authenticated: boolean): AdminAuthorization {
  if (!configuredAdminId || configuredAdminId.trim() !== configuredAdminId || !isUuid(configuredAdminId)) {
    return { allowed: false, reason: "admin_id_unconfigured" };
  }
  if (!authenticated || !isUuid(subject)) return { allowed: false, reason: "unauthenticated" };
  if (subject.toLowerCase() !== configuredAdminId.toLowerCase()) return { allowed: false, reason: "forbidden" };
  return { allowed: true, userId: subject.toLowerCase() };
}

export function isValidAdminMutationOrigin(request: Request, configuredOrigin: string | undefined): boolean {
  if (!configuredOrigin) return false;
  try {
    const url = new URL(configuredOrigin);
    const expected = url.origin;
    const allowedProtocol = url.protocol === "https:" ||
      (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1"));
    return allowedProtocol && expected === configuredOrigin.replace(/\/$/, "") &&
      request.headers.get("origin") === expected &&
      request.headers.get("sec-fetch-site") !== "cross-site";
  } catch {
    return false;
  }
}

/** Accept an empty POST stream from Fetch adapters, while rejecting any payload bytes. */
export async function hasUnexpectedRequestBody(request: Request): Promise<boolean> {
  if (request.body === null) return false;
  const reader = request.body.getReader();
  try {
    const first = await reader.read();
    return !first.done || Boolean(first.value?.byteLength);
  } catch {
    return true;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export type AdminOrderAccessState = {
  status: string;
  assetsVerified: boolean;
  fulfillmentStatus: string;
  renderState?: string;
  rightsApproved?: boolean;
};

export function canDownloadAdminOrderAssets(order: AdminOrderAccessState): boolean {
  return order.status === "paid" && order.assetsVerified &&
    order.renderState === "succeeded" && order.rightsApproved === true;
}

export function canMarkOrderSubmitted(order: AdminOrderAccessState): boolean {
  return canDownloadAdminOrderAssets(order) && order.fulfillmentStatus === "not_submitted";
}
