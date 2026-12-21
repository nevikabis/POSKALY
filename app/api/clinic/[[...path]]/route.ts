import { portRoutes } from "@/lib/port-shims/contract-routes";
import module from "@/lib/clinic/routes";

/** BT port wave 5: posmic's clinic API (lib/clinic/routes.ts), served by contract (lib/port-shims/contract-routes.ts). */
export const { GET, POST, PUT, PATCH, DELETE } = portRoutes([module]);
