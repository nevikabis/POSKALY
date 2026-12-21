import { portRoutes } from "@/lib/port-shims/contract-routes";
import module from "@/lib/cross-sell/routes";

/** BT port wave 4: posmic's cross-sell API (lib/cross-sell/routes.ts), served by contract (lib/port-shims/contract-routes.ts). */
export const { GET, POST, PUT, PATCH, DELETE } = portRoutes([module], { feature: "crosssell" });
