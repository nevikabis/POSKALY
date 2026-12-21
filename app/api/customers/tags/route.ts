import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { listCustomerTags } from "@/lib/customers/customers";

/** GET /api/customers/tags — the tags in use, most used first, for the list's filter. */
export const GET = withApi({ auth: "user", permission: "customers.view" }, async () =>
  successResponse({ tags: await listCustomerTags() }),
);
