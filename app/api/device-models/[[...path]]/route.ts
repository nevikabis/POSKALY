import { portRoutes } from "@/lib/port-shims/contract-routes";
import module from "@/lib/device-models/routes";

/** BT port wave 4: posmic's device models API (lib/device-models/routes.ts), served by contract (lib/port-shims/contract-routes.ts). */
export const { GET, POST, PUT, PATCH, DELETE } = portRoutes([module], { feature: "model" });
