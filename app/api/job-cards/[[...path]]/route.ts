import { portRoutes } from "@/lib/port-shims/contract-routes";
import module from "@/lib/service-jobs/routes";

/** BT port wave 4: posmic's service jobs API (lib/service-jobs/routes.ts), served by contract (lib/port-shims/contract-routes.ts). */
export const { GET, POST, PUT, PATCH, DELETE } = portRoutes([module], { feature: "jobs" });
