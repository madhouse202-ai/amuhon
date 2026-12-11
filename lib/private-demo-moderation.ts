import "server-only";

import { createClient } from "@supabase/supabase-js";

import { isPrivateStagingDemoEnabled, PRIVATE_STAGING_SUPABASE_ORIGIN } from "./private-staging-demo.ts";
import { createSupabaseServiceFetch, getSupabaseServiceCredential } from "./supabase-service-credential.ts";
import type { PrivateDemoProfile } from "./private-demo-order.ts";
import { resolveAozoraRightsCatalog } from "./aozora-edition.ts";
import { getPrivateDemoCandidateCatalog, isPrivateDemoWorkBlocked } from "./private-demo-catalog.ts";
import type { PrivateDemoScopeDecision, PrivateDemoScopeState } from "./private-demo-catalog.ts";

const TABLE = "amuhon_private_demo_scope_decision_log";

function serviceClient() {
  if (!isPrivateStagingDemoEnabled()) throw new Error("private_demo_moderation_disabled");
  const credential = getSupabaseServiceCredential();
  const exactStagingUrl = (value: string | undefined) => {
    try {
      const url = new URL(value ?? "");
      return url.origin === PRIVATE_STAGING_SUPABASE_ORIGIN && url.pathname === "/" && !url.search && !url.hash;
    } catch {
      return false;
    }
  };
  if (!credential || !exactStagingUrl(process.env.SUPABASE_URL) || !exactStagingUrl(process.env.NEXT_PUBLIC_SUPABASE_URL)) {
    throw new Error("private_demo_moderation_config_unavailable");
  }
  return createClient(PRIVATE_STAGING_SUPABASE_ORIGIN, credential.apiKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    global: { fetch: createSupabaseServiceFetch(credential) },
  });
}

function parseDecision(value: unknown): PrivateDemoScopeDecision | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if ((row.scope_type !== "author" && row.scope_type !== "work") || typeof row.subject_id !== "string" ||
      (row.decision !== "ng" && row.decision !== "restore") || typeof row.reason !== "string" ||
      typeof row.actor_id !== "string" || !Number.isSafeInteger(Number(row.event_id)) || typeof row.created_at !== "string") return null;
  return {
    scopeType: row.scope_type,
    subjectId: row.subject_id,
    decision: row.decision,
    reason: row.reason,
    actorId: row.actor_id,
    eventId: Number(row.event_id),
    createdAt: row.created_at,
  };
}

export async function getPrivateDemoScopeState(): Promise<PrivateDemoScopeState & { history: PrivateDemoScopeDecision[] }> {
  const db = serviceClient();
  const [currentResult, historyResult] = await Promise.all([
    db.rpc("get_private_demo_scope_current_decisions"),
    db.from(TABLE).select("scope_type, subject_id, decision, reason, actor_id, event_id, created_at")
      .order("event_id", { ascending: false }).limit(100),
  ]);
  if (currentResult.error || historyResult.error || !Array.isArray(currentResult.data) || !Array.isArray(historyResult.data)) {
    throw new Error("private_demo_moderation_read_failed");
  }
  const current = currentResult.data.map(parseDecision);
  const history = historyResult.data.map(parseDecision);
  if (current.some((item) => item === null) || history.some((item) => item === null)) {
    throw new Error("private_demo_moderation_response_invalid");
  }
  const decisions = current as PrivateDemoScopeDecision[];
  return {
    revision: decisions.reduce((maximum, decision) => Math.max(maximum, decision.eventId), 0),
    blockedAuthorIds: decisions.filter((item) => item.scopeType === "author" && item.decision === "ng").map((item) => item.subjectId),
    blockedWorkIds: decisions.filter((item) => item.scopeType === "work" && item.decision === "ng").map((item) => item.subjectId),
    currentDecisions: decisions,
    history: history as PrivateDemoScopeDecision[],
  };
}

export async function recordPrivateDemoScopeDecision(input: {
  scopeType: "author" | "work";
  subjectId: string;
  decision: "ng" | "restore";
  reason: string;
  actorId: string;
}): Promise<void> {
  const { error } = await serviceClient().rpc("record_private_demo_scope_decision", {
    p_scope_type: input.scopeType,
    p_subject_id: input.subjectId,
    p_decision: input.decision,
    p_reason: input.reason,
    p_actor_id: input.actorId,
  });
  if (error) throw new Error("private_demo_moderation_write_failed");
}

export async function assertPrivateDemoProfileNotBlocked(profile: PrivateDemoProfile): Promise<void> {
  try {
    const [catalog, state] = await Promise.all([resolveAozoraRightsCatalog(), getPrivateDemoScopeState()]);
    const candidates = new Map(getPrivateDemoCandidateCatalog(catalog.works, catalog.sha256).map((work) => [work.id, work]));
    for (const expected of profile.works) {
      const work = candidates.get(expected.catalogId);
      if (!work) throw new Error("private_demo_candidate_not_allowed");
      if (isPrivateDemoWorkBlocked(work, state)) throw new Error("private_demo_candidate_ng");
    }
  } catch (error) {
    if (error instanceof Error && ["private_demo_candidate_ng", "private_demo_candidate_not_allowed"].includes(error.message)) throw error;
    throw new Error("private_demo_scope_unavailable");
  }
}
