import { portRoutes } from "@/lib/port-shims/contract-routes";
import module from "@/lib/electronics/routes";

/** BT port wave 4: posmic's till pick of units (lib/electronics/routes.ts), served by contract (lib/port-shims/contract-routes.ts). */
export const { GET, POST, PUT, PATCH, DELETE } = portRoutes([module], { feature: ["serial", "electronics.devices"] });
