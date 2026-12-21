import * as z from "zod";
import { component } from "./components";
import { defineRoute } from "./route";
import { IdSchema, InstantSchema, listPage, listQuery } from "./common";

/**
 * Devices and pairing (blueprint §3.2, S4.1). The back office creates a
 * device and shows a one-time code; the terminal trades it for a long-lived
 * device token (`Authorization: Device pdt.<handle>.<secret>`), rotates it
 * when told to, and is wiped when revoked.
 */

/** CG-36 (D-467): `order_board`, the customers' order board at one branch (made and paired from Restaurant → Kitchen display). BT Wave 2 G2 (D-782): `gym_gate`, a gym's door reader (Customers → Gate and attendance). */
export const DEVICE_KINDS = ["pos_terminal", "kds", "display", "kiosk", "printer", "browser_till", "order_board", "gym_gate"] as const;

export const DeviceSchema = component(
  "Device",
  z.object({
    id: IdSchema,
    kind: z.enum(DEVICE_KINDS),
    status: z.enum(["pending", "paired", "revoked"]),
    name: z.string(),
    locationId: IdSchema.nullable(),
    registerId: IdSchema.nullable(),
    tokenVersion: z.number().int(),
    pairedAt: InstantSchema.nullable(),
    lastSeenAt: InstantSchema.nullable(),
    revokedAt: InstantSchema.nullable(),
    appVersion: z.string().nullable(),
    pairingExpiresAt: InstantSchema.nullable().describe("While pending: when the code stops working."),
    createdAt: InstantSchema,
  }),
  "A paired terminal, screen, printer or browser till.",
);

export const PairingSchema = component(
  "DevicePairing",
  z.object({
    code: z.string().length(8).describe("Shown once; typed on the terminal with the business handle."),
    expiresAt: InstantSchema,
    qr: z.string().describe("The QR payload: `posify://pair?handle=<handle>&code=<code>`."),
  }),
  "A single-use pairing code, good for 10 minutes and 5 wrong attempts.",
);

export const devicesListContract = defineRoute({
  id: "devices.list",
  method: "GET",
  path: "/api/v1/devices",
  auth: ["member"],
  permission: "settings.registers",
  tags: ["devices"],
  summary: "Devices, newest first",
  description: "The business's devices the member's branch and register scope reaches (BK-6): one at a branch for whoever works there, one at a register for whoever works that register too, one at no branch for whoever works at every branch.",
  querystring: listQuery({ status: z.enum(["pending", "paired", "revoked"]).optional(), locationId: IdSchema.optional() }),
  response: listPage(DeviceSchema),
});

export const devicesCreateContract = defineRoute({
  id: "devices.create",
  method: "POST",
  path: "/api/v1/devices",
  auth: ["member"],
  permission: "settings.registers",
  idempotency: "optional",
  rateLimit: { action: "devices:create", preset: "moderate" },
  tags: ["devices"],
  summary: "Create a device and its pairing code",
  description:
    "The device starts `pending`. The code (and QR) is shown once and expires in 10 minutes; five wrong attempts burn it. Renew with `POST /devices/:id/pairing`. 201; a replay of the Idempotency-Key 200. " +
    "BK-6: a branch or register outside the member's scope is 404; a device at no branch, from someone limited to some branches, 403.",
  status: [201, 200],
  body: z.object({
    kind: z.enum(DEVICE_KINDS).default("pos_terminal"),
    name: z.string().trim().min(1).max(80),
    locationId: IdSchema.nullable().optional(),
    registerId: IdSchema.nullable().optional().describe("Required for a pos_terminal or browser_till."),
  }),
  response: z.object({ device: DeviceSchema, pairing: PairingSchema }),
});

export const devicesRenewPairingContract = defineRoute({
  id: "devices.renewPairing",
  method: "POST",
  path: "/api/v1/devices/:id/pairing",
  auth: ["member"],
  permission: "settings.registers",
  rateLimit: { action: "devices:pairing", preset: "moderate" },
  tags: ["devices"],
  summary: "A fresh pairing code for a pending or revoked device",
  description: "A device outside the member's branch scope is 404 (BK-6).",
  params: z.object({ id: IdSchema }),
  response: z.object({ device: DeviceSchema, pairing: PairingSchema }),
});

export const devicesPairContract = defineRoute({
  id: "devices.pair",
  method: "POST",
  path: "/api/v1/devices/pair",
  auth: ["anonymous"],
  exposure: "public",
  // R1.3 (R-22): no per-request limit here: the service counts wrong codes only, per code and per address.
  // R-16: a code, a name and a version; an anonymous body is small.
  bodyLimit: 4096,
  headers: [{ name: "X-Tenant-Handle", required: true, description: "The business the code was issued by (from the QR, or typed)." }],
  tags: ["devices"],
  summary: "Exchange a pairing code for a device token",
  description:
    "Send `X-Tenant-Handle` (from the QR or typed) with the code. One success per code. Only a wrong code is counted: against the business's pending codes (five burn them) and against the caller's address (five per 10 minutes, then 429 RATE_LIMIT_EXCEEDED); a successful pairing uses up nothing, so one network can pair any number of terminals. On a plan at its device limit the answer is 403 PLAN_LIMIT_REACHED and the code stays good. The token is shown once: store it in the Keystore.",
  body: z.object({
    code: z.string().trim().length(8),
    name: z.string().trim().max(80).optional().describe("The terminal's own name for itself (model, label)."),
    appVersion: z.string().trim().max(40).optional(),
  }),
  response: z.object({
    token: z.string().describe("`pdt.<handle>.<secret>`; sent as `Authorization: Device <token>`."),
    device: DeviceSchema,
    tenant: z.object({ handle: z.string(), name: z.string() }),
  }),
});

export const devicesRotateContract = defineRoute({
  id: "devices.rotate",
  method: "POST",
  path: "/api/v1/devices/rotate",
  auth: ["device", "operator"],
  rateLimit: { action: "devices:rotate", preset: "strict" },
  tags: ["devices"],
  summary: "Rotate the device token",
  description: "Due when the snapshot meta says `rotationDue` (the token is 30 days old). The old token keeps working for the overlap window (24 h) so a lost answer never locks the terminal out.",
  response: z.object({ token: z.string(), tokenVersion: z.number().int(), previousTokenExpiresAt: InstantSchema }),
});

export const devicesRevokeContract = defineRoute({
  id: "devices.revoke",
  method: "POST",
  path: "/api/v1/devices/:id/revoke",
  auth: ["member"],
  permission: "settings.registers",
  tags: ["devices"],
  summary: "Revoke a device",
  description: "Its token stops working at once (401 DEVICE_REVOKED with `details.wipe: true` on the next contact, so the terminal wipes its local data), its operator switches end, and `device.revoked` is emitted." +
    " BK-6: inside the member's branch scope (a device at a branch for whoever works there, at a register for whoever works that register too, at no branch for whoever works at every branch); any other device is 404.",
  params: z.object({ id: IdSchema }),
  response: z.object({ device: DeviceSchema }),
});

export const devicesMeContract = defineRoute({
  id: "devices.me",
  method: "GET",
  path: "/api/v1/devices/me",
  auth: ["device", "operator"],
  tags: ["devices"],
  summary: "This device, as the server knows it",
  response: z.object({ device: DeviceSchema, rotationDue: z.boolean(), operator: z.object({ staffId: IdSchema, expiresAt: InstantSchema }).nullable() }),
});

export const AppReleaseSchema = component(
  "AppRelease",
  z.object({
    app: z.string(),
    platform: z.string(),
    channel: z.string(),
    version: z.string(),
    build: z.number().int(),
    minSupportedVersion: z.string().nullable(),
    url: z.string().nullable(),
    sha256: z.string().nullable(),
    notes: z.string().nullable(),
    publishedAt: InstantSchema.nullable(),
  }),
  "A published client build.",
);

export const devicesUpdateContract = defineRoute({
  id: "devices.update",
  method: "GET",
  path: "/api/v1/devices/update",
  auth: ["device", "operator", "member"],
  tags: ["devices"],
  summary: "The latest APK (signed manifest)",
  description: "The newest published release for the app, platform and channel, with a detached signature over the manifest JSON (`alg`, `keyId`, `value`). `release` is null when nothing is published.",
  querystring: z.object({
    app: z.string().trim().min(1).max(20).default("pos"),
    platform: z.string().trim().min(1).max(20).default("android"),
    channel: z.string().trim().min(1).max(20).default("stable"),
  }),
  response: z.object({
    release: AppReleaseSchema.nullable(),
    manifest: z.string().describe("The release as canonical JSON, exactly what was signed."),
    signature: z.object({ alg: z.string(), keyId: z.string(), value: z.string().describe("base64url") }),
  }),
});
