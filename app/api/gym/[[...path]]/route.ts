import { portRoutes } from "@/lib/port-shims/contract-routes";
import gym from "@/lib/gym/routes";
import gymAccess from "@/lib/gym/access-routes";

/** BT port wave 6: posmic's gym and gym-access APIs (lib/gym/routes.ts, access-routes.ts), served by contract; the gym type's own. */
export const { GET, POST, PUT, PATCH, DELETE } = portRoutes([gym, gymAccess], { feature: ["gym.members", "gym.fitness", "gym.club", "gym.access"] });
