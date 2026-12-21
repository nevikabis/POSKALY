import { portRoutes } from "@/lib/port-shims/contract-routes";
import module from "@/lib/tags/routes";

/** BT port wave 6: posmic's tags API (lib/tags/routes.ts), served by contract; Settings → Inventory "Tags". */
export const { GET, POST, PUT, PATCH, DELETE } = portRoutes([module], { feature: "tags" });
