import { lookup as systemLookup, type LookupAddress } from "node:dns";
import { connect, isIP, type LookupFunction, type Socket } from "node:net";
import { ApiError } from "../api/errors";
import { isPrivateNetworkHost } from "../app-url";

/**
 * posify-cloud (S6.1): hosts the server may connect to on a tenant's say-so.
 *
 * In Posify a shop owner configured their own SMTP server, bucket or SMS
 * gateway, so a private address was their own business. On the platform a
 * URL typed into Settings is a stranger's: fetched, mailed or probed from
 * inside our network it reaches the cloud metadata endpoint, the database or
 * the pooler. Every such host is checked twice: the literal when it is saved,
 * and the name's addresses when the server connects.
 *
 * R3.7 (L9, D-129): the second check is the connection's own lookup. A name
 * is resolved once, its addresses are checked, and the socket connects to
 * those addresses and no others (`publicLookup`, in an HTTP agent, a socket
 * or nodemailer's `getSocket`). Checking first and letting the client resolve
 * again left a gap: a DNS answer that changed in between (rebinding, a TTL of
 * zero) took the connection inside, and a client with its own resolver
 * (nodemailer's) could get a different answer altogether. TLS still verifies,
 * and SNI and Host still carry, the name itself: only the address is pinned.
 * A name that does not resolve fails the connection with the resolver's own
 * error (it was let through before, to be resolved again by the client).
 */

/** Dotted-quad text as four numbers, or null. */
function v4Parts(host: string): [number, number, number, number] | null {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return null;
  const parts = host.split(".").map(Number) as [number, number, number, number];
  return parts.every((part) => part >= 0 && part <= 255) ? parts : null;
}

/** An IPv4 address embedded in a v6 one (`::ffff:a9fe:a9fe`, `::ffff:169.254.169.254`, `64:ff9b::7f00:1`), or null. */
function embeddedV4(host: string): string | null {
  const mapped = /^(?:::ffff:|64:ff9b::|::)([0-9a-f:.]+)$/i.exec(host);
  if (!mapped) return null;
  const rest = mapped[1]!;
  if (v4Parts(rest)) return rest;
  const groups = rest.split(":").filter(Boolean);
  if (groups.length === 0 || groups.length > 2 || !groups.every((group) => /^[0-9a-f]{1,4}$/i.test(group))) return null;
  const [high, low] = groups.length === 2 ? groups : ["0", groups[0]!];
  const value = (parseInt(high!, 16) << 16) | parseInt(low!, 16);
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join(".");
}

/** Private, loopback, link-local, multicast, reserved or unspecified, for v4 and the v6 forms that embed them. */
export function isPrivateAddress(hostname: string): boolean {
  const host = hostname.trim().replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) return true;
  if (isPrivateNetworkHost(host)) return true;
  if (host === "0.0.0.0" || host === "::" || host.endsWith(".internal") || host.endsWith(".local") || host.endsWith(".localdomain")) return true;
  const v4 = v4Parts(host);
  if (v4) {
    const [a, b] = v4;
    // 0/8 "this network", 100.64/10 carrier NAT, 192.0.0/24 IETF, 198.18/15 benchmarks, 224/4 multicast, 240/4 reserved and broadcast.
    return a === 0 || (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (isIP(host) === 6) {
    const embedded = embeddedV4(host);
    if (embedded) return isPrivateAddress(embedded);
    // fc00::/7 unique local, fe80::/10 link-local, ff00::/8 multicast, ::1 loopback (caught above).
    return /^(fc|fd|fe[89ab]|ff)/.test(host);
  }
  return false;
}

/** Why a host literal may not be used, or null: not a host, or not on the public internet. */
export function publicHostProblem(hostname: string): string | null {
  const host = hostname.trim().replace(/^\[|\]$/g, "");
  if (!host) return "A host is required.";
  if (isIP(host) === 0 && !/^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)*$/i.test(host)) return "Not a valid host name.";
  if (isPrivateAddress(host)) return "The address must be on the public internet.";
  return null;
}

/** Why an absolute URL may not be fetched, or null. `protocols` defaults to https only. */
export function publicUrlProblem(raw: string, options: { protocols?: readonly string[] } = {}): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return "Not a valid URL.";
  }
  const protocols = options.protocols ?? ["https:"];
  if (!protocols.includes(url.protocol)) return `The address must start with ${protocols.map((protocol) => `${protocol}//`).join(" or ")}.`;
  if (url.username || url.password) return "The address may not carry a user name or password.";
  return publicHostProblem(url.hostname);
}

let privateHostsAllowed = false;

/** Test seam: suites that stand up a bucket or a mail server on loopback. Never set outside tests. */
export function allowPrivateHostsForTests(allow: boolean): void {
  privateHostsAllowed = allow;
}

/**
 * A URL a tenant named, by its literal (`publicUrlProblem`): 400
 * VALIDATION_ERROR naming `what`. No lookup: a name's addresses are checked
 * when the server connects to it (`publicLookup`).
 */
export function assertPublicUrlLiteral(raw: string, what = "The address", options: { protocols?: readonly string[] } = {}): void {
  if (privateHostsAllowed) return;
  const problem = publicUrlProblem(raw, options);
  if (problem) throw new ApiError(`${what}: ${problem}`, 400, "VALIDATION_ERROR");
}

/** One answer of the resolver for a name: every address it gives. */
export type HostResolver = (hostname: string) => Promise<LookupAddress[]>;

const systemResolver: HostResolver = (hostname) =>
  new Promise((resolve, reject) => {
    systemLookup(hostname, { all: true, order: "verbatim" }, (error, addresses) => (error ? reject(error) : resolve(addresses)));
  });

let resolver: HostResolver = systemResolver;

/** Test seam: the resolver behind every check and connection here (one that changes its answer, L9); null puts the system's back. */
export function setHostResolverForTests(next: HostResolver | null): void {
  resolver = next ?? systemResolver;
}

function refusal(what: string, reason: string): ApiError {
  return new ApiError(`${what} ${reason}`, 400, "VALIDATION_ERROR");
}

function notFound(hostname: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: "ENOTFOUND", hostname, syscall: "getaddrinfo" });
}

const bare = (hostname: string) => hostname.trim().replace(/^\[|\]$/g, "");

/**
 * The addresses to connect to for `hostname`, from ONE answer of the
 * resolver, each on the public internet. A literal is checked as it is; a
 * name is refused when any address it resolves to is inside our network.
 * Throws 400 VALIDATION_ERROR naming `what`; a name that does not resolve
 * rejects with ENOTFOUND. The caller connects to exactly these addresses
 * (`publicLookup` does).
 */
export async function resolvePublicHost(hostname: string, what = "The address"): Promise<LookupAddress[]> {
  const host = bare(hostname);
  if (!host) throw refusal(what, "is missing.");
  const family = isIP(host);
  if (family) {
    if (!privateHostsAllowed && isPrivateAddress(host)) throw refusal(what, "must be on the public internet.");
    return [{ address: host, family }];
  }
  if (!privateHostsAllowed && publicHostProblem(host)) throw refusal(what, "must be a public host name.");
  const addresses = await resolver(host);
  if (addresses.length === 0) throw notFound(host);
  if (!privateHostsAllowed && addresses.some((entry) => isPrivateAddress(entry.address))) throw refusal(what, "must be on the public internet.");
  return addresses;
}

/**
 * A `lookup` for a socket or an HTTP agent: the name is resolved once by
 * {@link resolvePublicHost} and the connection goes to the addresses that
 * were checked. A literal host never reaches a lookup; check it before
 * connecting (`connectPublicSocket` and `publicRequest` do).
 */
export function publicLookup(what = "The address"): LookupFunction {
  return (hostname, options, callback) => {
    resolvePublicHost(hostname, what).then(
      (addresses) => {
        const family = options.family === "IPv4" ? 4 : options.family === "IPv6" ? 6 : options.family;
        const usable = family === 4 || family === 6 ? addresses.filter((entry) => entry.family === family) : addresses;
        if (usable.length === 0) return callback(notFound(hostname), []);
        if (options.all) return callback(null, usable);
        return callback(null, usable[0]!.address, usable[0]!.family);
      },
      (error: NodeJS.ErrnoException) => callback(error, []),
    );
  };
}

/** Options for `http.Agent`/`https.Agent` (and the AWS SDK's request handler) whose sockets connect only where `publicLookup` checked. */
export function publicAgentOptions(what = "The address"): { lookup: LookupFunction } {
  return { lookup: publicLookup(what) };
}

/** A TCP connection to a host a tenant named, at an address that was checked; rejects with the refusal, the resolver's error or a timeout. */
export function connectPublicSocket(target: { host: string; port: number; what?: string; timeoutMs?: number }): Promise<Socket> {
  const what = target.what ?? "The address";
  const host = bare(target.host);
  return new Promise((resolve, reject) => {
    if (!host) return reject(refusal(what, "is missing."));
    if (isIP(host) && !privateHostsAllowed && isPrivateAddress(host)) return reject(refusal(what, "must be on the public internet."));
    const socket = connect({ host, port: target.port, lookup: publicLookup(what) });
    const timer = setTimeout(
      () => socket.destroy(Object.assign(new Error(`Connection to ${host}:${target.port} timed out`), { code: "ETIMEDOUT" })),
      target.timeoutMs ?? 30_000,
    );
    const failed = (error: Error) => {
      clearTimeout(timer);
      reject(error);
    };
    socket.once("error", failed);
    socket.once("connect", () => {
      clearTimeout(timer);
      socket.removeListener("error", failed);
      resolve(socket);
    });
  });
}

/**
 * nodemailer's `getSocket` for a business's own SMTP server: the TCP
 * connection is made here, to the address its name resolved to when
 * checked, and nodemailer speaks SMTP over it (TLS, implicit or STARTTLS,
 * verifies the host's name as before). nodemailer's own resolver, with its
 * five-minute cache, never runs for such a server.
 */
export function publicSmtpSocket(what = "The SMTP host") {
  return (
    options: { host?: string; port?: number | string; secure?: boolean; connectionTimeout?: number },
    callback: (error: Error | null, socket?: { connection: Socket }) => void,
  ): void => {
    const port = Number(options.port) || (options.secure ? 465 : 587);
    connectPublicSocket({ host: String(options.host ?? ""), port, what, timeoutMs: options.connectionTimeout ?? 120_000 }).then(
      (connection) => callback(null, { connection }),
      (error: Error) => callback(error),
    );
  };
}
