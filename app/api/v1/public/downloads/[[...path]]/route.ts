import { publicContractRouteHandler } from "@/lib/restaurant/api/router";

/** BT port wave 3: posmic's public routes (the B2B portal, the digital download link): no sign-in, only those contracts. */
const handler = publicContractRouteHandler(
  () => import("@/lib/port-api/wave3-modules"),
  (id) => id.startsWith("b2bPortal.") || id.startsWith("digital.public."),
);

export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
