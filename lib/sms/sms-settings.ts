import { isSupportedCountry } from "libphonenumber-js";
import { ValidationError } from "@/lib/api/errors";
import { isPlainObject } from "@/lib/utils";
import { SMS_PROVIDERS } from "@/lib/settings/settings-types";
import { fillTemplate, gatewayUrlProblem, jsonStringContent } from "@/lib/sms/providers/http-gateway";
import {
  isMessagingServiceSid,
  isTwilioAccountSid,
  isValidSmsSender,
  normalizeSmsSender,
} from "@/lib/sms/sms-format";

const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
/** Headers the gateway's key must not be put in: they would break or redirect the request. */
const RESERVED_HEADERS = new Set(["host", "content-length", "content-type", "transfer-encoding", "connection", "cookie"]);

/**
 * G8: the generic gateway's fields. The key (`authHeaderValue`) follows the
 * credential markers: "" keeps the stored one, null clears it.
 */
function validateHttpGateway(value: unknown) {
  if (!isPlainObject(value)) throw new ValidationError("The SMS gateway settings are invalid");
  const http = value;
  const text = (field: string, max: number) => {
    const raw = http[field];
    if (raw === undefined || raw === null) return;
    if (typeof raw !== "string" || raw.length > max) throw new ValidationError(`The gateway's ${field} is invalid`);
    http[field] = raw.trim();
  };
  text("url", 2000);
  text("authHeaderName", 64);
  text("from", 32);
  text("messageIdPath", 200);
  if (http.bodyTemplate !== undefined && http.bodyTemplate !== null) {
    if (typeof http.bodyTemplate !== "string" || http.bodyTemplate.length > 2000) {
      throw new ValidationError("The gateway's message template is too long");
    }
  }
  if (http.method !== undefined && http.method !== "POST" && http.method !== "GET") {
    throw new ValidationError("The gateway's method must be POST or GET");
  }
  if (http.encoding !== undefined && http.encoding !== "json" && http.encoding !== "form") {
    throw new ValidationError("The gateway's body must be JSON or a form");
  }
  if (typeof http.url === "string" && http.url) {
    const problem = gatewayUrlProblem(http.url);
    if (problem) throw new ValidationError(problem);
  }
  if (typeof http.authHeaderName === "string" && http.authHeaderName) {
    if (!HEADER_NAME.test(http.authHeaderName) || RESERVED_HEADERS.has(http.authHeaderName.toLowerCase())) {
      throw new ValidationError("The gateway's header name is not one a key can go in");
    }
  }
  if (typeof http.authHeaderValue === "string" && http.authHeaderValue !== "") {
    if (/[\r\n]/.test(http.authHeaderValue) || http.authHeaderValue.length > 1000) {
      throw new ValidationError("The gateway's key is invalid");
    }
  }
  // JSON bodies must still be JSON once the placeholders are filled in.
  if (http.encoding !== "form" && http.method !== "GET" && typeof http.bodyTemplate === "string" && http.bodyTemplate.trim()) {
    try {
      JSON.parse(fillTemplate(http.bodyTemplate, { to: "+10000000000", body: "x", from: "x" }, jsonStringContent));
    } catch {
      throw new ValidationError("The gateway's message template is not valid JSON. Put each {{placeholder}} inside quotes.");
    }
  }
}

/** ISO 3166-1 alpha-2, as the phone parser reads it. */
function isKnownCountryCode(value: unknown): value is string {
  return typeof value === "string" && /^[A-Z]{2}$/.test(value) && isSupportedCountry(value);
}

/**
 * Shape checks for the SMS section. Whether the result can actually send
 * (credentials from here or `.env`, and a sender) is checked after the merge,
 * where the stored secrets are visible.
 *
 * `accountSid` and `authToken` are credentials: "" means keep the stored value
 * and null means clear it, so those two markers pass through untouched.
 */
export function validateSmsSettings(data: Record<string, unknown>) {
  if (data.enabled !== undefined && typeof data.enabled !== "boolean") {
    throw new ValidationError("SMS enabled must be true or false");
  }
  if (data.includeLinks !== undefined && typeof data.includeLinks !== "boolean") {
    throw new ValidationError("Include links must be true or false");
  }
  if (
    data.logRetentionDays !== undefined &&
    ![7, 30, 90].includes(Number(data.logRetentionDays))
  ) {
    throw new ValidationError("SMS log retention must be 7, 30 or 90 days");
  }
  if (data.logRetentionDays !== undefined) {
    data.logRetentionDays = Number(data.logRetentionDays);
  }

  if (data.defaultCountry !== undefined && data.defaultCountry !== null) {
    const code =
      typeof data.defaultCountry === "string"
        ? data.defaultCountry.trim().toUpperCase()
        : "";
    if (code && !isKnownCountryCode(code)) {
      throw new ValidationError("Default SMS country is not a known country");
    }
    data.defaultCountry = code;
  }

  if (data.provider !== undefined && !SMS_PROVIDERS.includes(data.provider as never)) {
    throw new ValidationError("Choose Twilio or another provider (HTTP)");
  }
  if (data.authDailyCap !== undefined) {
    const cap = Number(data.authDailyCap);
    if (!Number.isInteger(cap) || cap < 0 || cap > 10000) {
      throw new ValidationError("The daily limit for codes by text must be a whole number from 0 to 10000");
    }
    data.authDailyCap = cap;
  }
  if (data.http !== undefined) validateHttpGateway(data.http);

  if (data.twilio === undefined) return;
  if (!isPlainObject(data.twilio)) {
    throw new ValidationError("Twilio settings are invalid");
  }
  const twilio = data.twilio;

  if (typeof twilio.accountSid === "string" && twilio.accountSid.trim()) {
    const accountSid = twilio.accountSid.trim();
    if (!isTwilioAccountSid(accountSid)) {
      throw new ValidationError(
        "The Twilio Account SID starts with AC followed by 32 characters",
      );
    }
    twilio.accountSid = accountSid;
  }
  if (typeof twilio.authToken === "string" && twilio.authToken !== "") {
    const authToken = twilio.authToken.trim();
    if (!authToken || /\s/.test(authToken) || authToken.length > 128) {
      throw new ValidationError("The Twilio Auth Token is invalid");
    }
    twilio.authToken = authToken;
  }
  if (twilio.messagingServiceSid !== undefined && twilio.messagingServiceSid !== null) {
    const sid =
      typeof twilio.messagingServiceSid === "string"
        ? twilio.messagingServiceSid.trim()
        : "";
    if (sid && !isMessagingServiceSid(sid)) {
      throw new ValidationError(
        "The Messaging Service SID starts with MG followed by 32 characters",
      );
    }
    twilio.messagingServiceSid = sid;
  }
  if (twilio.fromNumber !== undefined && twilio.fromNumber !== null) {
    const from =
      typeof twilio.fromNumber === "string" ? normalizeSmsSender(twilio.fromNumber) : "";
    if (from && !isValidSmsSender(from)) {
      throw new ValidationError(
        "The sender must be a number with its country code (+15551234567) or a sender ID of up to 11 letters and digits",
      );
    }
    twilio.fromNumber = from;
  }
}
