// Keep the old HttpOnly proof scoped to /api/orders/<id>. Share the normal creation path.
export { POST } from "../../route.ts";
export const runtime = "nodejs";
export const maxDuration = 120;
