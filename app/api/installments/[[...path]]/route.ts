import { portRoutes } from "@/lib/port-shims/contract-routes";
import module from "@/lib/installments/routes";

/** BT port wave 4: posmic's installments API (lib/installments/routes.ts), served by contract (lib/port-shims/contract-routes.ts). */
export const { GET, POST, PUT, PATCH, DELETE } = portRoutes([module], { feature: "installments" });
