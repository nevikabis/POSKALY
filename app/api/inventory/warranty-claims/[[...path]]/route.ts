import { portRoutes } from "@/lib/port-shims/contract-routes";
import module from "@/lib/warranty/routes";

/** BT port wave 4: posmic's warranty claims API (lib/warranty/routes.ts), served by contract (lib/port-shims/contract-routes.ts). */
export const { GET, POST, PUT, PATCH, DELETE } = portRoutes([module], { feature: "warranty" });
