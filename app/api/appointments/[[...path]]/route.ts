import { portRoutes } from "@/lib/port-shims/contract-routes";
import module from "@/lib/appointments/routes";

/** BT port wave 5: posmic's appointments API (lib/appointments/routes.ts), served by contract (lib/port-shims/contract-routes.ts). */
export const { GET, POST, PUT, PATCH, DELETE } = portRoutes([module]);
