import { adjustLoyaltyPoints } from "../loyalty/loyalty";
import { quantizeToCurrency } from "../intl/money";
import { issueStoreCredit } from "../store-credit/store-credit";

/**
 * CG3 W3-T6 (G13.4; SV29): the birthday automation can give a reward as well as a message: nothing (today), points, or store
 * credit that expires after some days. The reward is granted once a year per customer (the automation's own dedupe key names
 * the year), whether or not the message goes out, and the message names it (`{reward}`: "200 points", "Br 100.00 in store
 * credit"). Bounds: points 1 to 100,000; credit above 0 up to 1,000,000; expiry 1 to 3,650 days.
 */

export type BirthdayReward = { kind: "message" } | { kind: "points"; points: number } | { kind: "credit"; amount: number; expiresAfterDays: number | null };

export const BIRTHDAY_REWARD_BOUNDS = { points: { min: 1, max: 100_000 }, credit: { min: 0.01, max: 1_000_000 }, days: { min: 1, max: 3650 } } as const;

/** The reward as the automation's options hold it; anything unreadable is "message only". */
export function birthdayRewardOf(raw: unknown): BirthdayReward {
  const stored = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const reward = stored.reward && typeof stored.reward === "object" ? (stored.reward as Record<string, unknown>) : {};
  if (reward.kind === "points" && Number.isInteger(reward.points) && (reward.points as number) >= BIRTHDAY_REWARD_BOUNDS.points.min && (reward.points as number) <= BIRTHDAY_REWARD_BOUNDS.points.max) {
    return { kind: "points", points: reward.points as number };
  }
  if (reward.kind === "credit" && typeof reward.amount === "number" && reward.amount >= BIRTHDAY_REWARD_BOUNDS.credit.min && reward.amount <= BIRTHDAY_REWARD_BOUNDS.credit.max) {
    const days = Number.isInteger(reward.expiresAfterDays) && (reward.expiresAfterDays as number) >= BIRTHDAY_REWARD_BOUNDS.days.min && (reward.expiresAfterDays as number) <= BIRTHDAY_REWARD_BOUNDS.days.max ? (reward.expiresAfterDays as number) : null;
    return { kind: "credit", amount: reward.amount, expiresAfterDays: days };
  }
  return { kind: "message" };
}

/** What the message says is waiting ("200 points", "Br 100.00 in store credit"); empty for a message-only automation. */
export function birthdayRewardText(reward: BirthdayReward, options: { currency: string; locale?: string }): string {
  if (reward.kind === "points") return `${reward.points.toLocaleString(options.locale)} points`;
  if (reward.kind === "credit") {
    const amount = quantizeToCurrency(reward.amount, options.currency);
    return `${new Intl.NumberFormat(options.locale, { style: "currency", currency: options.currency }).format(amount)} in store credit`;
  }
  return "";
}

/** The key that keeps a customer's reward single for the year. */
export const birthdayRewardKey = (customerId: string, year: string) => `auto:birthday-reward:${customerId}:${year}`;

/** Gives one customer this year's reward, idempotent on its key. Returns whether the reward was new. */
export async function grantBirthdayReward(customerId: string, reward: BirthdayReward, options: { year: string; now?: Date; currency: string }): Promise<boolean> {
  if (reward.kind === "message") return false;
  const key = birthdayRewardKey(customerId, options.year);
  const now = options.now ?? new Date();
  const actor = { id: "system", name: "Birthday automation" };
  if (reward.kind === "points") {
    const { created } = await adjustLoyaltyPoints({ customerId, points: reward.points, reason: "Birthday reward", actor, idempotencyKey: key, now });
    return created;
  }
  const expiresAt = reward.expiresAfterDays ? new Date(now.getTime() + reward.expiresAfterDays * 86_400_000) : null;
  const started = Date.now();
  const row = await issueStoreCredit({ customerId, amount: reward.amount, currency: options.currency, expiresAt, source: "goodwill", note: "Birthday reward", actor, idempotencyKey: key, now });
  // A replay answers the lot it made before: new only when the lot was made during this call.
  return new Date((row as unknown as { createdAt: string | Date }).createdAt).getTime() >= started - 1000;
}
