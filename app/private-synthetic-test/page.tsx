import { notFound } from "next/navigation";

import { isPrivateSyntheticOrderFlowEnabled } from "@/lib/private-synthetic-order-flow";
import PrivateSyntheticTestClient from "./client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default function PrivateSyntheticTestPage() {
  if (!isPrivateSyntheticOrderFlowEnabled()) notFound();
  return <PrivateSyntheticTestClient />;
}
