/**
 * A session's audience: which client it was signed in from, and so where it
 * may be used. Today there is one client, the web, so every session is a web
 * session; the field stays on the row (`client`, set once when the session is
 * minted in `databaseHooks.session.create.before`, never writable after) so a
 * later app client can be told apart without a migration — a cookie lifted
 * off an app must never walk into the back office.
 *
 * Better Auth's own endpoints under /api/auth accept every audience: they are
 * the account holder's own actions, on whichever device they signed in.
 */

export const SESSION_CLIENTS = ["web"] as const;
export type SessionClient = (typeof SESSION_CLIENTS)[number];

/** Who a session read accepts: one audience, or several. */
export type SessionExpectation = SessionClient | readonly SessionClient[];

/** The audience of a stored session; missing or unknown means web. */
export function sessionClientOf(value: unknown): SessionClient {
  return typeof value === "string" &&
    (SESSION_CLIENTS as readonly string[]).includes(value)
    ? (value as SessionClient)
    : "web";
}

/** Whether a session of `client` may be used where `expect` is asked for. */
export function isExpectedClient(
  client: SessionClient,
  expect: SessionExpectation,
): boolean {
  return typeof expect === "string" ? client === expect : expect.includes(client);
}

/**
 * The audience of a session being signed in. One client today, so the answer
 * is the web whatever the request's `Origin`; the seam a second client plugs
 * into (its origin → its name).
 */
export function resolveSessionClient(
  _origin: string | null | undefined,
): SessionClient {
  return "web";
}
