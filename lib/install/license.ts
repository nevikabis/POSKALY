import { appBaseUrl, isPrivateNetworkHost } from "@/lib/app-url";
import { POSIFY_ENVATO_ITEM_ID } from "@/lib/install/envato-item";

/**
 * Proof the app was bought: a new business is only set up with an Envato
 * purchase code that the license server accepts for this domain.
 *
 * The check cannot run here. Envato answers "is this code real?" only to the
 * item's author, with a token that reads every sale they have made — so the
 * author's server asks Envato, and this asks the author's server
 * (`LICENSE_SERVER_URL`). That server also remembers which domain took each
 * code: one license, one live installation. A developer's own machine
 * (localhost, a private address) verifies the purchase without taking the
 * code, and `scripts/dev/license-stand-in.mjs` stands in for the server.
 *
 * One license server serves several CodeCanyon items, so every request names
 * this product's Envato item id (`item`): the server checks the code was a
 * purchase of that item and binds it per item — one code, one domain, for
 * each product.
 *
 * Free of `server-only` and of anything that needs a request, so a script
 * can import it.
 */

const LICENSE_TIMEOUT_MS = 15_000;

/**
 * The purchase-code check is switched off for now: the wizard does not ask for
 * a code and the install does not call the license server. Set this to `true`
 * to bring the whole check back — the field, the first-step verification and
 * the gate on the finish step.
 */
export const LICENSE_CHECK_ENABLED = false;

export const PURCHASE_CODE_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The license server's verdicts on a code, as opposed to a failure to reach one. */
const REFUSAL_CODES = new Set([
  "invalid_code",
  "invalid_domain",
  "not_found",
  "wrong_item",
  "domain_taken",
  "unknown_item",
]);

const ITEM_ID_PATTERN = /^\d{1,12}$/;

export type LicenseCheck =
  | { ok: true }
  | {
      ok: false;
      /**
       * `refused`: the code is wrong for this installation, and asking again
       * will not change that. `unreachable`: no verdict was reached — the
       * install still stops, but the fix is a retry, not another code.
       */
      reason: "refused" | "unreachable";
      message: string;
    };

const UNREACHABLE_MESSAGE =
  "The purchase code could not be checked: the license server did not answer. Make sure this server can reach the internet, then try again.";

const NOT_CONFIGURED_MESSAGE =
  "LICENSE_SERVER_URL is not set in .env, so the purchase code cannot be checked. Point it at the license server (while developing: `pnpm dev:license` and http://127.0.0.1:4100/api/license/activate), then restart.";

const ITEM_NOT_CONFIGURED_MESSAGE =
  "ENVATO_ITEM_ID is not set in .env (or is not a number), so the license server cannot be told which product this is. Set it to this product's Envato item id (as shipped in .env.example), then restart.";

const unknownItemMessage = (item: string) =>
  `The license server does not sell Envato item ${item}, so it cannot accept a purchase code for this installation. Check that ENVATO_ITEM_ID in .env is the value shipped in .env.example; if it is, contact the author's support.`;

/** Where purchase codes are checked; unset means the install cannot finish. */
export function licenseServerUrl(): string | null {
  return process.env.LICENSE_SERVER_URL?.trim() || null;
}

/** The Envato item a purchase code must belong to; null when none is known. */
export function envatoItemId(): string | null {
  const item = POSIFY_ENVATO_ITEM_ID ?? process.env.ENVATO_ITEM_ID?.trim() ?? "";
  return ITEM_ID_PATTERN.test(item) ? item : null;
}

/**
 * The configured domain — `BETTER_AUTH_URL`, else `NEXT_PUBLIC_APP_URL` —
 * which is all a command line has to go on.
 */
export function licenseDomainFromEnv(): string {
  try {
    return new URL(process.env.BETTER_AUTH_URL?.trim() || appBaseUrl()).hostname;
  } catch {
    return "";
  }
}

/**
 * The domain the wizard takes the license for: the configured one, so the
 * wizard and the command line name the same installation.
 *
 * Unless `.env` still names a developer's machine. The app URL is only a
 * warning in the wizard, so a business can be installed on its real domain
 * with the `.env.example` localhost still in place and corrected afterwards —
 * and going by `.env` alone, that installation would never have taken its
 * license. Then the address the request arrived on is the business's.
 */
export function licenseDomainForRequest(request: Request): string {
  const configured = licenseDomainFromEnv();
  if (configured && !isPrivateNetworkHost(configured)) return configured;
  const hostnameOf = (value: string | null | undefined) => {
    try {
      return value ? new URL(`http://${value.trim()}`).hostname : "";
    } catch {
      return "";
    }
  };
  const candidates = [hostnameOf(request.headers.get("x-forwarded-host")?.split(",")[0]), hostnameOf(request.headers.get("host"))].filter(Boolean);
  // A public name wins over a private one, whichever header carries it: a request to a live
  // domain that also says `X-Forwarded-Host: localhost` must not check its code without taking
  // it (RV-REL-A #13). Only a request that names no public host at all is a developer's.
  return candidates.find((name) => !isPrivateNetworkHost(name)) ?? candidates[0] ?? configured;
}

/**
 * Ask the license server to accept `purchaseCode` for `domain`. Asking twice
 * for the same domain is harmless, so the wizard checks on its first step and
 * the finish step checks again.
 */
export async function activateLicense(
  purchaseCode: string,
  domain: string,
): Promise<LicenseCheck> {
  const code = purchaseCode.trim();
  if (!PURCHASE_CODE_PATTERN.test(code)) {
    return {
      ok: false,
      reason: "refused",
      message:
        "That is not an Envato purchase code — it has the form xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx. Find it on CodeCanyon under Downloads → License certificate & purchase code.",
    };
  }

  const serverUrl = licenseServerUrl();
  if (!serverUrl) {
    return { ok: false, reason: "unreachable", message: NOT_CONFIGURED_MESSAGE };
  }
  const item = envatoItemId();
  if (!item) {
    return { ok: false, reason: "unreachable", message: ITEM_NOT_CONFIGURED_MESSAGE };
  }

  let response: Response;
  try {
    response = await fetch(serverUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ purchaseCode: code, domain, item }),
      cache: "no-store",
      signal: AbortSignal.timeout(LICENSE_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, reason: "unreachable", message: UNREACHABLE_MESSAGE };
  }

  const body = (await response.json().catch(() => null)) as {
    ok?: unknown;
    code?: unknown;
    message?: unknown;
  } | null;
  if (response.ok && body?.ok === true) return { ok: true };

  // The server's own words for this one would name its item list, not the
  // setting that is wrong here.
  if (body?.code === "unknown_item") {
    return { ok: false, reason: "refused", message: unknownItemMessage(item) };
  }

  const message =
    typeof body?.message === "string" && body.message.trim() !== "" ? body.message : null;
  if (message && typeof body?.code === "string" && REFUSAL_CODES.has(body.code)) {
    return { ok: false, reason: "refused", message };
  }
  // Anything else — a proxy's error page, a throttle, the license server's
  // own outage — is not a verdict. It blocks the install all the same.
  return { ok: false, reason: "unreachable", message: message ?? UNREACHABLE_MESSAGE };
}
