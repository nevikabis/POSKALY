import { portRoutes } from "@/lib/port-shims/contract-routes";
import module from "@/lib/asset-maintenance/routes";

/** BT port wave 6: posmic's asset maintenance API (lib/asset-maintenance/routes.ts), served by contract; Settings → Inventory "Asset maintenance". */
export const { GET, POST, PUT, PATCH, DELETE } = portRoutes([module], { feature: "maintenance" });
