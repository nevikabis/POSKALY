import { portRoutes } from "@/lib/port-shims/contract-routes";
import hotelBilling from "@/lib/hotel/routes/hotel-billing";
import hotelBooking from "@/lib/hotel/routes/hotel-booking";
import hotelDaily from "@/lib/hotel/routes/hotel-daily";
import hotel from "@/lib/hotel/routes/hotel";
import hotelOps from "@/lib/hotel/routes/hotel-ops";
import hotelChannels from "@/lib/hotel/routes/hotel-channels";

/** BT port wave 9: posmic's hotel, hotel-ops and hotel-channels API modules (lib/hotel/routes), served by contract; a hotel's alone. */
export const { GET, POST, PUT, PATCH, DELETE } = portRoutes([hotel, hotelOps, hotelChannels, hotelBilling, hotelBooking, hotelDaily], { feature: "hotel.pms" });
