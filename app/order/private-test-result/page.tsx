import PrivateStagingOrderResult from "./result";

export default async function PrivateStagingOrderResultPage({ searchParams }: {
  searchParams: Promise<{ order_id?: string | string[]; session_id?: string | string[]; cancelled?: string | string[] }>;
}) {
  const params = await searchParams;
  return <PrivateStagingOrderResult
    orderId={typeof params.order_id === "string" ? params.order_id : undefined}
    sessionId={typeof params.session_id === "string" ? params.session_id : undefined}
    cancelled={params.cancelled === "1"}
  />;
}
