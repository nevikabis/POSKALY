import { portRoutes } from "@/lib/port-shims/contract-routes";
import module from "@/lib/queue/routes";

/** BT port wave 5: posmic's queue API (lib/queue/routes.ts), served by contract (lib/port-shims/contract-routes.ts). */
export const { GET, POST, PUT, PATCH, DELETE } = portRoutes([module]);
