import { isUuid } from "./admin-authorization.ts";
import { createHash } from "node:crypto";
import { MAX_PRINT_BYTES, readPrintBytes, type PrintDownload } from "./print-asset-bytes.ts";

export const ADMIN_ASSET_BUCKET = "amuhon-order-files";
export const ADMIN_ASSET_SIGNED_URL_TTL_SECONDS = 60;
export const ADMIN_ASSET_MAX_BYTES = MAX_PRINT_BYTES;

export async function verifyStoredPrint(download: PrintDownload) {
  const hash=createHash("sha256");
  await readPrintBytes(download,chunk=>hash.update(chunk));
  if(hash.digest("hex")!==download.identity.sha256) throw Error("PRINT_HASH");
  return download.identity;
}

export type AdminAssetKind = "body_pdf" | "cover_png";

type AdminAssetSource = {
  getBucket: () => Promise<unknown>;
  getFinalizedAsset: (orderId: string, asset: AdminAssetKind) => Promise<unknown>;
  getObjectInfo: (path: string) => Promise<unknown>;
  createSignedUrl: (path: string, expiresIn: number, downloadName: string) => Promise<unknown>;
};

type RecordValue = Record<string, unknown>;

function isRecord(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isExpectedOrderAssetPath(orderId: string, path: string, fileName: string): boolean {
  const parts = path.split("/");
  return (parts.length === 2 && parts[0] === orderId && parts[1] === fileName) ||
    (parts.length === 3 && parts[0] === orderId && isUuid(parts[1]) && parts[2] === fileName);
}

function unwrapData(value: unknown): unknown {
  if (!isRecord(value) || value.error) return null;
  return value.data;
}

function configuredOrigin(rawOrigin: string): URL | null {
  try {
    const origin = new URL(rawOrigin);
    const protocolAllowed = origin.protocol === "https:" ||
      (origin.protocol === "http:" && (origin.hostname === "localhost" || origin.hostname === "127.0.0.1"));
    if (!protocolAllowed || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash ||
        origin.origin !== rawOrigin.replace(/\/$/, "")) return null;
    return origin;
  } catch {
    return null;
  }
}

function validateSignedUrl(value: unknown, origin: URL, path: string, downloadName: string): string {
  if (!isRecord(value) || !isRecord(value.data) || typeof value.data.signedUrl !== "string") {
    throw new Error("SIGNED_URL_INVALID");
  }
  const signed = new URL(value.data.signedUrl);
  const expectedPath = `/storage/v1/object/sign/${ADMIN_ASSET_BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`;
  const queryKeys = [...signed.searchParams.keys()].sort();
  if (signed.origin !== origin.origin || signed.username || signed.password || signed.hash ||
      signed.pathname !== expectedPath ||
      signed.searchParams.getAll("token").length !== 1 || !signed.searchParams.get("token") ||
      signed.searchParams.getAll("download").length !== 1 || signed.searchParams.get("download") !== downloadName ||
      queryKeys.length !== 2 || queryKeys[0] !== "download" || queryKeys[1] !== "token") {
    throw new Error("SIGNED_URL_INVALID");
  }
  return signed.toString();
}

/**
 * Resolves a finalized private asset and issues a short-lived download URL.
 * The caller must provide service-role-backed operations; this function never
 * downloads or buffers the PDF/PNG bytes.
 */
export async function createSignedAdminAssetDownload(
  source: AdminAssetSource,
  supabaseOrigin: string,
  orderId: string,
  asset: AdminAssetKind,
): Promise<PrintDownload | null> {
  if (!isUuid(orderId) || (asset !== "body_pdf" && asset !== "cover_png")) return null;
  const origin = configuredOrigin(supabaseOrigin);
  if (!origin) return null;
  const bucket = unwrapData(await source.getBucket());
  if (!isRecord(bucket) || bucket.id !== ADMIN_ASSET_BUCKET || bucket.public !== false) return null;

  const fileName = asset === "body_pdf" ? "body.pdf" : "cover.png";
  const contentType = asset === "body_pdf" ? "application/pdf" : "image/png";
  const finalized = unwrapData(await source.getFinalizedAsset(orderId, asset));
  if (!isRecord(finalized) || typeof finalized.storagePath !== "string" ||
      !isExpectedOrderAssetPath(orderId, finalized.storagePath, fileName) ||
      finalized.contentType !== contentType || typeof finalized.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(finalized.sha256)) return null;

  const storageInfo = unwrapData(await source.getObjectInfo(finalized.storagePath));
  if (!isRecord(storageInfo) || storageInfo.bucketId !== ADMIN_ASSET_BUCKET ||
      storageInfo.name !== finalized.storagePath || storageInfo.contentType !== contentType ||
      typeof storageInfo.size !== "number" || !Number.isSafeInteger(storageInfo.size) ||
      storageInfo.size < 1 || storageInfo.size > ADMIN_ASSET_MAX_BYTES || storageInfo.size!==finalized.size) return null;

  const signedResponse = await source.createSignedUrl(
    finalized.storagePath,
    ADMIN_ASSET_SIGNED_URL_TTL_SECONDS,
    fileName,
  );
  if (isRecord(signedResponse) && signedResponse.error) throw new Error("SIGNED_URL_ISSUE_FAILED");
  const identity={storagePath:finalized.storagePath,contentType,size:storageInfo.size,sha256:finalized.sha256};
  return { signedUrl: validateSignedUrl(signedResponse, origin, finalized.storagePath, fileName), fileName, identity };
}

export type AdminAssetDownloadAuth =
  | { allowed: true; userId: string }
  | { allowed: false; status: 401 | 403 | 503; reason: string };

export function createAdminAssetDownloadHandler<TClient>(dependencies: {
  requireAdmin: () => Promise<AdminAssetDownloadAuth>;
  authFailureResponse: (auth: Extract<AdminAssetDownloadAuth, { allowed: false }>) => Response;
  createServiceClient: () => TClient | null;
  createSignedDownload: (client: TClient, orderId: string, asset: AdminAssetKind) => Promise<PrintDownload | null>;
  recordUrlIssued: (event: { adminUserId: string; orderId: string; asset: AdminAssetKind }) => void;
}) {
  return async (_request: Request, context: { params: Promise<{ id: string; asset: string }> }): Promise<Response> => {
    let auth: AdminAssetDownloadAuth;
    try {
      auth = await dependencies.requireAdmin();
    } catch {
      return Response.json({ error: "管理機能を利用できません。" }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
    if (!auth.allowed) return dependencies.authFailureResponse(auth);

    let params: { id: string; asset: string };
    try {
      params = await context.params;
    } catch {
      return Response.json({ error: "ファイルが見つかりません。" }, { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    const { id, asset } = params;
    if (!isUuid(id) || (asset !== "body_pdf" && asset !== "cover_png")) {
      return Response.json({ error: "ファイルが見つかりません。" }, { status: 404, headers: { "Cache-Control": "no-store" } });
    }

    const client = dependencies.createServiceClient();
    if (!client) return Response.json({ error: "ファイルサービスを利用できません。" }, { status: 503, headers: { "Cache-Control": "no-store" } });
    try {
      const download = await dependencies.createSignedDownload(client, id, asset);
      if (!download) {
        return Response.json({ error: "確定済みの印刷データを取得できませんでした。" }, { status: 409, headers: { "Cache-Control": "no-store" } });
      }
      await verifyStoredPrint(download);
      // A hold or a new finalized revision can arrive during the storage read.
      // Reauthorize and issue a fresh TTL only for the exact verified manifest.
      const current=await dependencies.createSignedDownload(client,id,asset);
      if (!current || current.identity.storagePath!==download.identity.storagePath ||
          current.identity.contentType!==download.identity.contentType ||
          current.identity.size!==download.identity.size || current.identity.sha256!==download.identity.sha256) {
        return Response.json({error:"印刷データまたは手配状況が変更されました。"},{status:409,headers:{"Cache-Control":"no-store"}});
      }
      dependencies.recordUrlIssued({ adminUserId: auth.userId, orderId: id, asset });
      return Response.json(current, {
        headers: {
          "Cache-Control": "private, no-store, max-age=0",
          Pragma: "no-cache",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
        },
      });
    } catch {
      return Response.json({ error: "ファイルを安全に取得できませんでした。" }, { status: 502, headers: { "Cache-Control": "no-store" } });
    }
  };
}
