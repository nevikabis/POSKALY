import { portRoutes } from "@/lib/port-shims/contract-routes";
import module from "@/lib/electronics/till-routes";

/** BT port wave 4: posmic's till devices API (lib/electronics/till-routes.ts), served by contract (lib/port-shims/contract-routes.ts). */
export const { GET, POST, PUT, PATCH, DELETE } = portRoutes([module], { feature: ["model", "spec", "crosssell"] });
