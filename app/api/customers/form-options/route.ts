import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { scopeOf } from "@/lib/access/scope";
import { customerFormOptions } from "@/lib/customers/customer-groups";

/**
 * GET /api/customers/form-options — the groups and branches the customer form
 * and the list's filters offer: every branch by name (one list for the
 * business), the ones the viewer may add a customer at, and the one a new
 * customer of theirs is recorded at when they pick none.
 */
export const GET = withApi({ auth: "user", permission: "customers.view" }, async ({ session }) =>
  successResponse(await customerFormOptions(scopeOf(session.user))),
);
