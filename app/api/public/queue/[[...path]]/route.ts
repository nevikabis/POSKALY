import { portRoutes } from "@/lib/port-shims/contract-routes";
import module from "@/lib/queue/routes";

/** BT port wave 5: the queue's public side (take a number, follow a ticket, leave), no session. */
export const { GET, POST, PUT, PATCH, DELETE } = portRoutes([module]);
