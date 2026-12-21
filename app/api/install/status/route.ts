import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { getActivePasswordPolicy } from "@/lib/auth/auth";
import {
  DEFAULT_PASSWORD_POLICY,
  describePasswordPolicy,
} from "@/lib/auth/password-policy";
import {
  getInstallPreflight,
  hasStorageEnvCredentials,
  isInstalled,
} from "@/lib/install/status";
import { databaseProblemOf } from "@/lib/install/database-problem";
import { isInstallTokenValid } from "@/lib/install/install-token";
import { INSTALL_TOKEN_HEADER, isNeverSetUp } from "@/lib/install/payload";

/**
 * Wizard bootstrap: install state + environment preflight. Public by
 * necessity (nobody exists yet); once installed it answers only
 * `{ installed: true }` so a live store leaks nothing about its setup.
 */
export const GET = withApi(
  {
    // No `auth`, not even optional: reading a session builds the auth
    // instance, which refuses to build in production on a missing or weak
    // BETTER_AUTH_SECRET — exactly what this endpoint exists to report. With
    // it, that buyer got a 500 and the wizard blamed MongoDB instead.
    rateLimit: { action: "install:status", preset: "lenient" },
  },
  async ({ request }) => {
    let installed: boolean;
    try {
      installed = await isInstalled();
    } catch (error) {
      const databaseProblem = databaseProblemOf(error);
      // A server that is down could be hiding a live store, so nothing about
      // the setup is said: only why the database refused, which is all the
      // wizard can act on. A database never set up holds no business, so
      // the full check carries on.
      if (!isNeverSetUp(databaseProblem)) {
        return successResponse({ installed: false, databaseProblem });
      }
      installed = false;
    }
    if (installed) {
      return successResponse({ installed: true });
    }
    // Asked with the token the owner typed: lets the wizard say "wrong token"
    // on its first step rather than after the last one.
    const offeredToken = request.headers.get(INSTALL_TOKEN_HEADER);
    // Same trap: the policy lives on the auth instance. A store with no
    // admin yet runs the default rules anyway, and a weak secret blocks the
    // wizard before any password is typed.
    const policy = await getActivePasswordPolicy().catch(
      () => DEFAULT_PASSWORD_POLICY,
    );
    return successResponse({
      installed: false,
      preflight: await getInstallPreflight(),
      passwordHint: describePasswordPolicy(policy),
      // G5: the same rules as data, for the owner step's checklist.
      passwordPolicy: policy,
      storageFromEnv: hasStorageEnvCredentials(),
      ...(offeredToken !== null
        ? { tokenAccepted: isInstallTokenValid(offeredToken) }
        : {}),
    });
  },
);
