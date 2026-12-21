import { contractRouteHandler } from "@/lib/restaurant/api/router";

/** BT port wave 2: posmic's routes (lib/port-api), run on Posify's withApi by the contract router. */
const handler = contractRouteHandler(() => import("@/lib/port-api/modules"), "/api/v1/suppliers/:id/items");

export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
