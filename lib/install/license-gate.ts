import "server-only";

import { ServiceUnavailableError, ValidationError } from "@/lib/api/errors";
import {
  LICENSE_CHECK_ENABLED,
  activateLicense,
  licenseDomainForRequest,
} from "@/lib/install/license";

/**
 * The wizard's license check as a route guard: passes only when the license
 * server accepts the purchase code for this store's domain.
 * Anything short of that stops the install — a refused code as a 400 the
 * buyer can correct, an unreachable license server as a 503 to retry.
 * While `LICENSE_CHECK_ENABLED` is off, nothing is asked and nothing stops.
 */
export async function assertLicense(
  request: Request,
  purchaseCode: string,
): Promise<void> {
  if (!LICENSE_CHECK_ENABLED) return;
  const check = await activateLicense(
    purchaseCode,
    licenseDomainForRequest(request),
  );
  if (check.ok) return;
  if (check.reason === "refused") throw new ValidationError(check.message);
  throw new ServiceUnavailableError(
    check.message,
    undefined,
    "LICENSE_UNAVAILABLE",
  );
}
