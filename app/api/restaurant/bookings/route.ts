import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { createBooking, listBookingsPage } from "@/lib/restaurant/bookings";
import { restaurantBookingsCreateContract as CREATE, restaurantBookingsListContract as LIST, TimeCursorKey } from "@/lib/restaurant/contracts";
import { decodeCursor, encodeCursor, floorWorkerOf, gateOf } from "@/lib/restaurant/restaurant-route";

/** GET /api/restaurant/bookings?locationId=&from=&to=&status=&tableId= — a branch's bookings in a time range, by time. */
export const GET = withApi(gateOf(LIST), async ({ request, session }) => {
  const query = validateQuery(request, LIST.query);
  const actor = await floorWorkerOf(request, session);
  const page = await listBookingsPage(actor, {
    locationId: query.locationId,
    from: query.from,
    to: query.to,
    statuses: query.status ? [query.status] : null,
    tableId: query.tableId ?? null,
    limit: query.limit,
    after: decodeCursor(query.cursor, TimeCursorKey),
  });
  return successResponse({ items: page.bookings, nextCursor: page.next ? encodeCursor(page.next) : null });
});

/** POST /api/restaurant/bookings — a table booked; a table booked then answers 409 (details.overlap) unless allowOverlap. */
export const POST = withApi(gateOf(CREATE), async ({ request, session }) => {
  const body = await validateBody(request, CREATE.body);
  return createdResponse(await createBooking(await floorWorkerOf(request, session), body));
});
