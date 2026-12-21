import { portRoutes } from "@/lib/port-shims/contract-routes";
import module from "@/lib/memberships/routes";

/** BT port wave 6: posmic's memberships API (lib/memberships/routes.ts), served by contract; Settings → POS "Memberships and packages". */
export const { GET, POST, PUT, PATCH, DELETE } = portRoutes([module], { feature: "memberships" });
