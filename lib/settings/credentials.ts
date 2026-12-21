/**
 * Two-Source Credential Resolution
 *
 * Integration credentials (SMTP, SMS, storage) can be supplied from two
 * sources: the Settings page (persisted in the DB) and the `.env` file. This
 * module owns the single, consistent merge rule:
 *
 *   DB value wins; the matching env var is the per-field fallback.
 *
 * An empty / whitespace-only value counts as "unset" and falls through to env.
 * The DB value is returned verbatim when present (never trimmed/mutated) so
 * stored secrets are not altered.
 */

import type {
  SettingsData as ISettings,
  ISmsSettings,
  IStorageSettings,
  IR2StorageCredentials,
  IS3StorageCredentials,
  IMinioStorageCredentials,
  IDigitalOceanStorageCredentials,
} from "@/lib/settings/settings-types";

/**
 * Env var names, declared once so the resolvers and `getCredentialEnvSources`
 * stay in sync.
 */
const ENV = {
  smtpHost: ["SMTP_HOST"],
  smtpPort: ["SMTP_PORT"],
  smtpUser: ["SMTP_USER"],
  smtpPass: ["SMTP_PASS"],
  smtpFrom: ["SMTP_FROM"],

  twilioAccountSid: ["TWILIO_ACCOUNT_SID"],
  twilioAuthToken: ["TWILIO_AUTH_TOKEN"],
  twilioMessagingServiceSid: ["TWILIO_MESSAGING_SERVICE_SID"],
  twilioFromNumber: ["TWILIO_FROM_NUMBER"],

  storageAccessKeyId: ["STORAGE_ACCESS_KEY_ID"],
  storageSecretAccessKey: ["STORAGE_SECRET_ACCESS_KEY"],
  storageAccountId: ["STORAGE_ACCOUNT_ID"],
  storageEndpoint: ["STORAGE_ENDPOINT"],
  storageRegion: ["STORAGE_REGION"],
  storageBucket: ["STORAGE_BUCKET"],
  storagePrivateBucket: ["STORAGE_PRIVATE_BUCKET"],
  storagePublicUrl: ["STORAGE_PUBLIC_URL"],
} as const;

function envValue(keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const v = process.env[key];
    if (typeof v === "string" && v.trim() !== "") return v;
  }
  return undefined;
}

/** DB value wins (returned verbatim); first non-empty env var is the fallback. */
function pick(
  dbValue: string | undefined | null,
  envKeys: readonly string[],
): string | undefined {
  if (typeof dbValue === "string" && dbValue.trim() !== "") return dbValue;
  return envValue(envKeys);
}

/** True when at least one of the given env vars holds a non-empty value. */
function envSet(keys: readonly string[]): boolean {
  return envValue(keys) !== undefined;
}

/**
 * Build a non-reversible "preview" of a saved secret for the settings UI so an
 * operator can confirm the right value is stored without exposing it. Keeps the
 * first 3 and last 2 characters around a fixed-width `xxxx` mask — fixed so the
 * hint reveals nothing about the secret's length.
 *
 * Short values are fully masked (no revealing characters) to avoid leaking a
 * meaningful fraction of a small secret: anything with 5 or fewer characters
 * becomes the bare mask. Returns `undefined` for empty/whitespace-only input.
 *
 * Examples:
 *   "TDpigBOOhs+zAI8cwH2FI82jJGyD8xev" -> "TDpxxxxev"
 *   "abcd"                             -> "xxxx"
 */
export function maskSecretHint(value: string | undefined | null): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return undefined;

  const VISIBLE_START = 3;
  const VISIBLE_END = 2;
  const MASK = "xxxx";
  if (trimmed.length <= VISIBLE_START + VISIBLE_END) {
    return MASK;
  }
  const start = trimmed.slice(0, VISIBLE_START);
  const end = trimmed.slice(-VISIBLE_END);
  return `${start}${MASK}${end}`;
}

// ============================================
// SMTP / Email
// ============================================

export interface ResolvedSmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  requireTLS: boolean;
  auth: { user: string; pass: string };
  tls: { minVersion: "TLSv1.2" };
}

/**
 * Resolve SMTP transport config from DB settings with per-field env fallback.
 * Returns null when no usable user/password can be resolved.
 *
 * Usable when the DB has SMTP enabled, OR env SMTP credentials are present
 * (so an env-only deployment works without touching the Settings page).
 */
export function resolveSmtpConfig(
  settings?: Pick<ISettings, "email"> | null,
): ResolvedSmtpConfig | null {
  const email = settings?.email;
  const dbEnabledSmtp = Boolean(email?.enabled);
  const envHasCreds = envSet(ENV.smtpUser) && envSet(ENV.smtpPass);

  if (!dbEnabledSmtp && !envHasCreds) return null;

  // Switched off in Settings, the server sends with its own login alone: the
  // values saved on the page must not win field by field while the page
  // hides them, or an old saved password breaks the .env login.
  const smtp = dbEnabledSmtp ? email?.smtp : undefined;
  const host = pick(smtp?.host, ENV.smtpHost) || "smtp.gmail.com";
  const portStr =
    pick(smtp?.port ? String(smtp.port) : undefined, ENV.smtpPort) || "587";
  const port = parseInt(portStr, 10) || 587;
  const user = pick(smtp?.user, ENV.smtpUser);
  const pass = pick(smtp?.password, ENV.smtpPass);

  if (!user || !pass) return null;

  return {
    host,
    port,
    secure: port === 465,
    requireTLS: port === 587,
    auth: { user, pass },
    tls: { minVersion: "TLSv1.2" },
  };
}

export function resolveSmtpFromEmail(
  settings?: Pick<ISettings, "email"> | null,
): string | undefined {
  // Off in Settings: the .env login sends, so the .env sender goes with it.
  const fromEmail = settings?.email?.enabled ? settings.email.fromEmail : undefined;
  return pick(fromEmail, ENV.smtpFrom);
}

// ============================================
// SMS (Twilio)
// ============================================

export interface ResolvedTwilioConfig {
  accountSid: string;
  authToken: string;
  /** Preferred sender: Twilio picks the number from the service's pool. */
  messagingServiceSid?: string;
  /** A Twilio number in E.164, or an alphanumeric sender ID. */
  fromNumber?: string;
}

/**
 * The Twilio credentials as stored, whether or not SMS is switched on — the
 * delivery-receipt webhook still has to verify signatures for messages sent
 * before SMS was turned off.
 */
export function resolveTwilioCredentials(
  sms?: Pick<ISmsSettings, "twilio"> | null,
): Partial<ResolvedTwilioConfig> {
  return {
    accountSid: pick(sms?.twilio?.accountSid, ENV.twilioAccountSid)?.trim(),
    authToken: pick(sms?.twilio?.authToken, ENV.twilioAuthToken),
    messagingServiceSid: pick(
      sms?.twilio?.messagingServiceSid,
      ENV.twilioMessagingServiceSid,
    )?.trim(),
    fromNumber: pick(sms?.twilio?.fromNumber, ENV.twilioFromNumber)?.trim(),
  };
}

/**
 * Everything a send needs, or null when SMS cannot go out.
 *
 * Unlike SMTP, `.env` alone never switches SMS on: a text is billed per
 * message, so it goes out only once SMS has been turned on in Settings. The
 * environment only supplies credentials.
 */
export function resolveTwilioConfig(
  settings?: Pick<ISettings, "sms"> | null,
): ResolvedTwilioConfig | null {
  if (!settings?.sms?.enabled) return null;
  const { accountSid, authToken, messagingServiceSid, fromNumber } =
    resolveTwilioCredentials(settings.sms);
  if (!accountSid || !authToken) return null;
  if (!messagingServiceSid && !fromNumber) return null;
  return { accountSid, authToken, messagingServiceSid, fromNumber };
}

// ============================================
// SMS (any HTTP gateway) — G8
// ============================================

export interface ResolvedHttpSmsConfig {
  url: string;
  method: "POST" | "GET";
  encoding: "json" | "form";
  authHeaderName?: string;
  authHeaderValue?: string;
  bodyTemplate: string;
  from?: string;
  messageIdPath?: string;
}

/** The gateway as configured in Settings → SMS (no `.env` fallback), or null without a URL. */
export function resolveHttpSmsConfig(
  settings?: Pick<ISettings, "sms"> | null,
): ResolvedHttpSmsConfig | null {
  const http = settings?.sms?.http;
  const url = http?.url?.trim();
  if (!url) return null;
  const method = http?.method === "GET" ? "GET" : "POST";
  const bodyTemplate = http?.bodyTemplate?.trim() || "";
  if (method === "POST" && !bodyTemplate) return null;
  const headerName = http?.authHeaderName?.trim();
  return {
    url,
    method,
    encoding: http?.encoding === "form" ? "form" : "json",
    ...(headerName ? { authHeaderName: headerName } : {}),
    // Gym & Club fixes (G27): the key also fills `{{api_key}}` (a gateway such as BulkSMSBD takes it in the body, not a header).
    ...(http?.authHeaderValue ? { authHeaderValue: http.authHeaderValue } : {}),
    bodyTemplate,
    ...(http?.from?.trim() ? { from: http.from.trim() } : {}),
    ...(http?.messageIdPath?.trim() ? { messageIdPath: http.messageIdPath.trim() } : {}),
  };
}

export type ResolvedSmsSender =
  | { provider: "twilio"; config: ResolvedTwilioConfig }
  | { provider: "http"; config: ResolvedHttpSmsConfig };

/**
 * Everything a send needs, from the provider the business picked, or null
 * when SMS is off or that provider is not fully set up. A business that
 * never picked one is on Twilio, as every install was before there was a
 * choice.
 */
export function resolveSmsSender(
  settings?: Pick<ISettings, "sms"> | null,
): ResolvedSmsSender | null {
  if (!settings?.sms?.enabled) return null;
  if (settings.sms.provider === "http") {
    const config = resolveHttpSmsConfig(settings);
    return config ? { provider: "http", config } : null;
  }
  const config = resolveTwilioConfig(settings);
  return config ? { provider: "twilio", config } : null;
}

// ============================================
// Storage
// ============================================

export interface ResolvedStorageCredentials {
  accountId?: string;
  endpoint?: string;
  region?: string;
  bucketName?: string;
  privateBucketName?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  publicUrl?: string;
}

/** Which credential block belongs to which provider. */
export const STORAGE_CREDENTIAL_BLOCKS = {
  cloudflare_r2: "r2",
  s3: "s3",
  minio: "minio",
  digitalocean: "digitalocean",
} as const satisfies Record<IStorageSettings["provider"], string>;

/**
 * Flatten the active provider's credential block into the shape the storage
 * runtime expects: the provider's own block, then the `STORAGE_*` env vars.
 * The env fallback stays provider-agnostic on purpose: a `.env` only ever
 * describes one backend.
 *
 * `provider` is accepted separately because `getStorageConfig` normalizes an
 * unrecognized stored value to `cloudflare_r2`, and the block it reads must
 * match the provider it is about to construct.
 */
export function resolveStorageCredentials(
  storage?: Partial<IStorageSettings> | null,
  provider?: IStorageSettings["provider"],
): ResolvedStorageCredentials {
  const active = provider ?? storage?.provider ?? "cloudflare_r2";
  const block = storage?.[STORAGE_CREDENTIAL_BLOCKS[active] ?? "r2"] as
    | Partial<
        IR2StorageCredentials &
          IS3StorageCredentials &
          IMinioStorageCredentials &
          IDigitalOceanStorageCredentials
      >
    | undefined;

  return {
    accountId: pick(block?.accountId, ENV.storageAccountId),
    endpoint: pick(block?.endpoint, ENV.storageEndpoint),
    region: pick(block?.region, ENV.storageRegion),
    bucketName: pick(block?.bucketName, ENV.storageBucket),
    privateBucketName: pick(block?.privateBucketName, ENV.storagePrivateBucket),
    accessKeyId: pick(block?.accessKeyId, ENV.storageAccessKeyId),
    secretAccessKey: pick(block?.secretAccessKey, ENV.storageSecretAccessKey),
    publicUrl: pick(block?.publicUrl, ENV.storagePublicUrl),
  };
}

// ============================================
// Env-source detection (for the "Set via environment" indicator)
// ============================================

export interface CredentialEnvSources {
  email: { host: boolean; user: boolean; password: boolean };
  sms: {
    accountSid: boolean;
    authToken: boolean;
    messagingServiceSid: boolean;
    fromNumber: boolean;
  };
  storage: {
    accountId: boolean;
    endpoint: boolean;
    region: boolean;
    bucketName: boolean;
    privateBucketName: boolean;
    accessKeyId: boolean;
    secretAccessKey: boolean;
    publicUrl: boolean;
  };
}

/**
 * Reports, per credential field, whether a `.env` fallback value is present.
 * Drives the read-only "Set via environment" hint on the Settings page.
 */
export function getCredentialEnvSources(): CredentialEnvSources {
  return {
    email: {
      host: envSet(ENV.smtpHost),
      user: envSet(ENV.smtpUser),
      password: envSet(ENV.smtpPass),
    },
    sms: {
      accountSid: envSet(ENV.twilioAccountSid),
      authToken: envSet(ENV.twilioAuthToken),
      messagingServiceSid: envSet(ENV.twilioMessagingServiceSid),
      fromNumber: envSet(ENV.twilioFromNumber),
    },
    storage: {
      accountId: envSet(ENV.storageAccountId),
      endpoint: envSet(ENV.storageEndpoint),
      region: envSet(ENV.storageRegion),
      bucketName: envSet(ENV.storageBucket),
      privateBucketName: envSet(ENV.storagePrivateBucket),
      accessKeyId: envSet(ENV.storageAccessKeyId),
      secretAccessKey: envSet(ENV.storageSecretAccessKey),
      publicUrl: envSet(ENV.storagePublicUrl),
    },
  };
}
