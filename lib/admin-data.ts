import { fulfillmentEnvironment } from "./stripe-mode.ts";
import "server-only";

import { createClient } from "@supabase/supabase-js";
import { createSignedAdminAssetDownload as createSignedAdminAssetDownloadWithSource, type AdminAssetKind } from "./admin-asset-download.ts";
import {
  createSupabaseServiceFetch,
  getSupabaseServiceCredential,
} from "./supabase-service-credential.ts";

const ORDER_FILES_BUCKET = "amuhon-order-files";

function getSupabaseOrigin(): string | null {
  const rawUrl = process.env.SUPABASE_URL;
  if (!rawUrl) return null;
  try {
    const url = new URL(rawUrl);
    const allowedProtocol = url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost");
    if (!allowedProtocol || url.username || url.password || url.search || url.hash ||
        url.pathname !== "/" || url.origin !== rawUrl.replace(/\/$/, "")) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function createAdminServiceClient() {
  const origin = getSupabaseOrigin();
  const serviceCredential = getSupabaseServiceCredential();
  if (!origin || !serviceCredential) return null;
  try {
    return createClient(origin, serviceCredential.apiKey, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
      global: { fetch: createSupabaseServiceFetch(serviceCredential) },
    });
  } catch {
    return null;
  }
}

export async function createSignedAdminAssetDownload(
  supabase: NonNullable<ReturnType<typeof createAdminServiceClient>>,
  orderId: string,
  asset: AdminAssetKind,
) {
  const origin = getSupabaseOrigin();
  const binding = fulfillmentEnvironment();
  if (!origin || !binding) return null;
  const bucket = supabase.storage.from(ORDER_FILES_BUCKET);
  return createSignedAdminAssetDownloadWithSource({
    getBucket: async () => {
      const { data, error } = await supabase.storage.getBucket(ORDER_FILES_BUCKET);
      return { data, error };
    },
    getFinalizedAsset: async (id, kind) => {
      const { data, error } = await supabase.rpc("get_amuhon_admin_order_asset", {
        p_order_id: id,
        p_asset_kind: kind, ...binding,
      });
      return { data, error };
    },
    getObjectInfo: async (path) => {
      const { data, error } = await bucket.info(path);
      return { data, error };
    },
    createSignedUrl: async (path, expiresIn, downloadName) => {
      const { data, error } = await bucket.createSignedUrl(path, expiresIn, { download: downloadName });
      return { data, error };
    },
  }, origin, orderId, asset);
}
