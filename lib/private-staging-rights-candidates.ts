import "server-only";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServiceCredential, createSupabaseServiceFetch } from "./supabase-service-credential.ts";
import { isPrivateStagingDemoEnabled, PRIVATE_STAGING_SUPABASE_ORIGIN } from "./private-staging-demo.ts";
import { isPrivateStagingOrderFlowWithinOwnerOnlyWindow } from "./private-staging-order-flow-contract.ts";
import type { PrivateStagingRightsCandidate } from "./private-demo-catalog.ts";

const RPC_NAME = "get_amuhon_private_staging_a_rights_candidates_v1";
const ALL_CANDIDATES_CACHE_MS = 5_000;
let stagingClient: SupabaseClient | null = null;
let allCandidatesCache: { expiresAt: number; rows: PrivateStagingRightsCandidate[] } | null = null;

function getStagingClient(): SupabaseClient {
  if (!isPrivateStagingDemoEnabled() || !isPrivateStagingOrderFlowWithinOwnerOnlyWindow(process.env)) {
    throw new Error("private_staging_rights_scope_disabled");
  }
  if (stagingClient) return stagingClient;
  const credential = getSupabaseServiceCredential();
  if (!credential) throw new Error("private_staging_rights_scope_unavailable");
  stagingClient = createClient(PRIVATE_STAGING_SUPABASE_ORIGIN, credential.apiKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { fetch: createSupabaseServiceFetch(credential) },
  });
  return stagingClient;
}

function parseCandidateRows(value: unknown): PrivateStagingRightsCandidate[] {
  if (!Array.isArray(value)) throw new Error("private_staging_rights_scope_invalid");
  const seen = new Set<string>();
  const rows: PrivateStagingRightsCandidate[] = [];
  for (const item of value) {
    if (!Array.isArray(item) || item.length !== 2 || typeof item[0] !== "string" || typeof item[1] !== "string" ||
        !/^\d{1,12}$/u.test(item[0]) || !/^[a-f0-9]{64}$/u.test(item[1]) || seen.has(item[0])) {
      throw new Error("private_staging_rights_scope_invalid");
    }
    seen.add(item[0]);
    rows.push({ workId: item[0], rightsFactsSha256: item[1] });
  }
  return rows;
}

/** Read the effective-A candidate scope from staging without creating approvals or events. */
export async function getPrivateStagingACandidateFacts(workIds?: readonly string[]): Promise<PrivateStagingRightsCandidate[]> {
  if (workIds === undefined && allCandidatesCache && allCandidatesCache.expiresAt > Date.now()) {
    return allCandidatesCache.rows;
  }
  if (workIds !== undefined && (workIds.length < 1 || workIds.length > 10 ||
      new Set(workIds).size !== workIds.length || workIds.some((id) => !/^\d{1,12}$/u.test(id)))) {
    throw new Error("private_staging_rights_scope_invalid");
  }

  const { data, error } = await getStagingClient().rpc(RPC_NAME, { p_work_ids: workIds ? [...workIds] : null });
  if (error) throw new Error("private_staging_rights_scope_unavailable");
  const rows = parseCandidateRows(data);
  if (workIds && rows.some((row) => !workIds.includes(row.workId))) {
    throw new Error("private_staging_rights_scope_invalid");
  }
  if (workIds === undefined) allCandidatesCache = { rows, expiresAt: Date.now() + ALL_CANDIDATES_CACHE_MS };
  return rows;
}
