import { portRoutes } from "@/lib/port-shims/contract-routes";
import module from "@/lib/laundry/routes";

/** BT port wave 6: posmic's laundry API (lib/laundry/routes.ts), served by contract; the laundry type's own. */
export const { GET, POST, PUT, PATCH, DELETE } = portRoutes([module], { feature: ["laundry.garments", "laundry.batches"] });
