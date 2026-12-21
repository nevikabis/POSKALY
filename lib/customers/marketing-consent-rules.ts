import type { ConsentChannel, ConsentSource, ConsentState } from "@/lib/marketing/marketing-values";

/**
 * The rules of a marketing consent change (docs/CRM_PLAN.md §4.2, P2, P3),
 * as one pure decision: lib/customers/marketing-consent.ts applies it under
 * a row lock, and the customer's form can ask it before saving. Client-safe.
 *
 * The rules of the sibling online-shop app (docs/CRM_PLAN.md P2), without its
 * double opt-in (`pending`) and erasure (`redacted`): posify has no online
 * shop.
 *
 * 1. The same state again changes nothing.
 * 2. `unsubscribed` means "agreed once, no longer": unsubscribing someone who
 *    never agreed leaves them `not_asked`.
 * 3. Subscribing someone who unsubscribed needs a note ("came in and agreed
 *    again", P3), unless they did it themselves from their unsubscribe link.
 * 4. `invalid` (a wrong number, a dead address) is set only by posify itself
 *    (`system`, `carrier_stop`), and lifted only with a new number or address.
 * 5. A new number or address (`addressChanged`) starts that channel again:
 *    its owner never agreed, so the caller writes `not_asked`, or
 *    `subscribed` when the same form ticked it.
 * 6. Back to `not_asked` only with a new number or address, or by posify itself.
 * 7. Nobody agrees on a channel they cannot be reached on: subscribing needs
 *    the phone number or the email address.
 * 8. The newest change wins: a change dated before the stored one (an
 *    offline till's late replay) is dropped.
 */

/** Longest note kept with a change. */
export const CONSENT_NOTE_MAX = 500;

/** Sources only posify itself writes. */
const SYSTEM_SOURCES: ReadonlySet<ConsentSource> = new Set(["system", "carrier_stop"]);

export interface ConsentChange {
  channel: ConsentChannel;
  to: ConsentState;
  source: ConsentSource;
  note?: string | null;
  /** The phone number or email address on this channel changed in the same save (rule 5). */
  addressChanged?: boolean;
  /** When the change was made (an offline till's own time); now when absent (rule 8). */
  at?: Date;
}

export interface ConsentCurrent {
  state: ConsentState;
  /** When it last changed; null: never. */
  at: Date | null;
  /** Whether the customer has a phone number (sms) or an email address (email). */
  hasAddress: boolean;
}

export type ConsentDecision =
  | { kind: "write"; from: ConsentState; to: ConsentState; note: string | null; at: Date }
  | { kind: "skip"; from: ConsentState; reason: "same" | "never_subscribed" | "stale" }
  | { kind: "refuse"; field: string; message: string };

/** What a consent change does to a channel standing at `current` (rules 1–8). */
export function decideConsentChange(current: ConsentCurrent, change: ConsentChange, now: Date = new Date()): ConsentDecision {
  const from = current.state;
  const at = change.at ?? now;
  const field = `${change.channel}Consent`;
  const system = SYSTEM_SOURCES.has(change.source);
  const note = typeof change.note === "string" && change.note.trim() ? change.note.trim().slice(0, CONSENT_NOTE_MAX) : null;

  if (current.at && at.getTime() < current.at.getTime()) return { kind: "skip", from, reason: "stale" };
  if (change.to === from) return { kind: "skip", from, reason: "same" };
  if (change.to === "unsubscribed" && from === "not_asked" && !change.addressChanged) {
    return { kind: "skip", from, reason: "never_subscribed" };
  }
  if (change.to === "invalid" && !system) {
    return { kind: "refuse", field, message: "Only posify marks a number or an address as not working" };
  }
  if (from === "invalid" && !change.addressChanged && !system) {
    return { kind: "refuse", field, message: "Change the number or the address first: the one on file does not work" };
  }
  if (change.to === "not_asked" && !change.addressChanged && !system) {
    return { kind: "refuse", field, message: "Consent goes back to not asked only with a new number or address" };
  }
  if (change.to === "subscribed") {
    if (!current.hasAddress) {
      return {
        kind: "refuse",
        field,
        message: change.channel === "sms" ? "Add a phone number before agreeing to offers by SMS" : "Add an email address before agreeing to offers by email",
      };
    }
    if (from === "unsubscribed" && !change.addressChanged && change.source !== "unsubscribe_link" && !note) {
      return { kind: "refuse", field: "note", message: "Say why they agree again: they had asked for no more offers" };
    }
  }
  return { kind: "write", from, to: change.to, note, at };
}
