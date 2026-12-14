import { privateDemoOrigin } from "@/lib/private-demo-order";
import { isPrivateSyntheticOrderFlowEnabled, listPrivateSyntheticCapturedMail } from "@/lib/private-synthetic-order-flow";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isPrivateSyntheticOrderFlowEnabled() || !privateDemoOrigin(request, false)) {
    return Response.json({ error: "この受信箱は本人限定のローカル試験用です。" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  try {
    return Response.json({ messages: await listPrivateSyntheticCapturedMail() }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "試験メールを取得できません。" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
