import { callOrderRpc, type SupabaseServerConfig } from "./order-checkout-server.ts";

// Opt-in, keyless staging trigger. The federated principal needs only jobs.run
// on this one preprint job. No request-supplied job, arguments or overrides.
export async function wakePreprint(request: Request, config: SupabaseServerConfig, id: string, token: string) {
  try {
    return await dispatch(request, config, id, token);
  } catch {
    console.warn("PREPRINT_WAKE_TRANSPORT_FAILED");
    return false;
  }
}

async function dispatch(request: Request, config: SupabaseServerConfig, id: string, token: string) {
  const audience = process.env.AMUHON_PREPRINT_WIF_AUDIENCE;
  const assertion = request.headers.get("x-vercel-oidc-token");
  if (process.env.VERCEL !== "1" || process.env.VERCEL_ENV !== "preview" ||
      config.url.origin !== "https://ahxnmkuvdpzctcwcyadl.supabase.co" ||
      !assertion || !audience || !/^\/\/iam\.googleapis\.com\/projects\/\d+\/locations\/global\/workloadIdentityPools\/[\w-]+\/providers\/[\w-]+$/.test(audience)) return false;
  const lease = await callOrderRpc(config,"request_amuhon_preprint_wake",{p_order_id:id,p_token:token});
  if (!lease.ok) console.warn("PREPRINT_WAKE_RPC_FAILED");
  if (!lease.ok || !Object.is(lease.data,true)) return false;
  const init = { method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(6500) } as const;
  const sts = await fetch("https://sts.googleapis.com/v1/token", {
    ...init, headers: {"Content-Type":"application/json"},
    body: JSON.stringify({audience, grantType:"urn:ietf:params:oauth:grant-type:token-exchange",
      requestedTokenType:"urn:ietf:params:oauth:token-type:access_token",
      subjectTokenType:"urn:ietf:params:oauth:token-type:jwt", subjectToken:assertion,
      scope:"https://www.googleapis.com/auth/cloud-platform"}),
  });
  if (!sts.ok) {
    console.warn("PREPRINT_WAKE_STS_FAILED", sts.status);
    return false;
  }
  const data = await sts.json();
  if (typeof data?.access_token !== "string" || !data.access_token) {
    console.warn("PREPRINT_WAKE_TOKEN_MISSING");
    return false;
  }
  const run = await fetch("https://run.googleapis.com/v2/projects/amuhon-staging/locations/asia-northeast1/jobs/amuhon-preprint:run", {
    ...init, headers: {Authorization:"Bearer " + data.access_token,"Content-Type":"application/json"}, body:"{}",
  });
  if (!run.ok) console.warn("PREPRINT_WAKE_RUN_FAILED", run.status);
  await run.body?.cancel();
  return run.ok;
}
