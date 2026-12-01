import { adminAuthFailureResponse, requireAdmin } from "../../../../../../../lib/admin-auth.ts";
import { createAdminAssetDownloadHandler } from "../../../../../../../lib/admin-asset-download.ts";
import { createAdminServiceClient, createSignedAdminAssetDownload } from "../../../../../../../lib/admin-data.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 45;

export const GET = createAdminAssetDownloadHandler({
  requireAdmin,
  authFailureResponse: adminAuthFailureResponse,
  createServiceClient: createAdminServiceClient,
  createSignedDownload: createSignedAdminAssetDownload,
  recordUrlIssued: ({ adminUserId, orderId, asset }) => {
    // This event records URL issuance only. Never log the signed URL or its token.
    console.info("admin_asset_signed_url_issued", JSON.stringify({ adminUserId, orderId, asset }));
  },
});
