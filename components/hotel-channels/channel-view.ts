/**
 * BT Wave 3 Lane H4 (D-788): a hotel's travel agents and channel managers as the back office reads them
 * (packages/contracts/src/routes/hotel-channels.ts). Money arrives as decimal strings (`num` reads them).
 */

export const CHANNEL_SECTIONS = ["agents", "channels", "reviews", "reconciliation"] as const;
export type ChannelSection = (typeof CHANNEL_SECTIONS)[number];

export interface ChannelCan {
  agents: boolean;
  channels: boolean;
}

export interface ChannelBranch {
  id: string;
  name: string;
}

export const AGENT_KINDS = ["agent", "company", "ota"] as const;
export const COMMISSION_BASES = ["percent", "per_night", "none"] as const;
export const PAY_METHODS = ["cash", "bank", "card", "bkash", "nagad"] as const;

export interface Agent {
  id: string;
  kind: (typeof AGENT_KINDS)[number];
  name: string;
  customerId: string | null;
  customerName: string | null;
  commissionBasis: (typeof COMMISSION_BASES)[number];
  commissionPercent: string;
  commissionPerNight: string;
  paymentTermsDays: number;
  phone: string | null;
  email: string | null;
  note: string | null;
  status: "active" | "archived";
}

export interface AgentStatement {
  agent: Agent;
  totals: { bookings: number; roomNights: number; revenue: string; accrued: string; paid: string; due: string; credit: string; overdue: string };
  openingDue: string;
  lines: Array<{ id: string; kind: "accrual" | "payment"; at: string; reservationNumber: string | null; arrival: string | null; departure: string | null; nights: number; revenue: string; amount: string; dueDay: string | null; method: string | null; reference: string | null }>;
  upcoming: Array<{ reservationId: string; number: string; arrival: string; departure: string; status: string; roomTotal: string }>;
}

export interface ChannelMapping {
  id: string;
  kind: "room_type" | "rate_plan";
  roomTypeId: string;
  roomTypeName: string | null;
  ratePlanId: string | null;
  ratePlanName: string | null;
  channelCode: string;
}

export interface Channel {
  id: string;
  provider: string;
  providerLabel: string | null;
  name: string;
  propertyId: string;
  locationId: string;
  agentId: string | null;
  enabled: boolean;
  apiKeyLast4: string | null;
  webhookSecretLast4: string | null;
  webhookPath: string | null;
  lastWebhookAt: string | null;
  lastPushAt: string | null;
  lastPushError: string | null;
  version: number;
  mappings: ChannelMapping[];
  backlog?: { waiting: number; failing: number; lastError: string | null };
}

export interface ChannelReview {
  id: string;
  channelId: string;
  channelName: string;
  externalId: string;
  action: "new" | "modify" | "cancel";
  reason: string;
  status: "open" | "resolved" | "dismissed";
  reservationId: string | null;
  reservationNumber: string | null;
  message: { arrival: string; departure: string; guest: string; rooms: number; total: string; version: string };
  note: string | null;
  createdAt: string;
}

export type ReconcileProblem = "dates" | "amount" | "status" | "payout_missing" | "payout_amount" | "prepaid_missing";

export interface ReconcileReport {
  matched: number;
  mismatched: number;
  rows: Array<{
    channelBookingId: string;
    channelName: string;
    externalId: string;
    reservationNumber: string | null;
    channel: { arrival: string; departure: string; total: string; status: "active" | "cancelled"; prepaid: boolean; commission: string };
    ours: { arrival: string; departure: string; roomTotal: string; status: string } | null;
    otaPrepaid: string;
    payoutsGross: string;
    problems: ReconcileProblem[];
  }>;
  unmatchedPayouts: Array<{ id: string; externalId: string | null; grossAmount: string; commission: string; receivedOn: string; reference: string | null }>;
  totals: { channelTotal: string; ourTotal: string; otaPrepaid: string; payoutsGross: string; commission: string };
}

/** The commission terms as a basis and its number (pure). */
export function termsOf(agent: Pick<Agent, "commissionBasis" | "commissionPercent" | "commissionPerNight">): { basis: Agent["commissionBasis"]; value: number } {
  if (agent.commissionBasis === "percent") return { basis: "percent", value: Number(agent.commissionPercent) };
  if (agent.commissionBasis === "per_night") return { basis: "per_night", value: Number(agent.commissionPerNight) };
  return { basis: "none", value: 0 };
}
