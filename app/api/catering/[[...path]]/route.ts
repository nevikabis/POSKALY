import { portRoutes } from "@/lib/port-shims/contract-routes";
import catering from "@/lib/catering/routes/catering";
import cateringMoney from "@/lib/catering/routes/catering-money";
import cateringProduction from "@/lib/catering/routes/catering-production";
import cateringLogistics from "@/lib/catering/routes/catering-logistics";

/** Catering port (posmic D-805–D-808): the catering, catering-money, catering-production and catering-logistics API modules (lib/catering/routes), served by contract; a catering shop's alone. */
export const { GET, POST, PUT, PATCH, DELETE } = portRoutes([catering, cateringMoney, cateringProduction, cateringLogistics], { feature: "catering.events" });
