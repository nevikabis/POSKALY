"use client";

import { BedDouble } from "@/components/icons/i/bed-double";
import { Bell } from "@/components/icons/i/bell";
import { Boxes } from "@/components/icons/i/boxes";
import { Briefcase } from "@/components/icons/i/briefcase";
import { Building2 } from "@/components/icons/i/building-2";
import { ChefHat } from "@/components/icons/i/chef-hat";
import { FileText } from "@/components/icons/i/file-text";
import { Gift } from "@/components/icons/i/gift";
import { Hash } from "@/components/icons/i/hash";
import { HardDrive } from "@/components/icons/i/hard-drive";
import { Landmark } from "@/components/icons/i/landmark";
import { ScrollText } from "@/components/icons/i/scroll-text";
import { Mail } from "@/components/icons/i/mail";
import { Megaphone } from "@/components/icons/i/megaphone";
import { MessageSquareText } from "@/components/icons/i/message-square-text";
import { MonitorSmartphone } from "@/components/icons/i/monitor-smartphone";
import { Palette } from "@/components/icons/i/palette";
import { Percent } from "@/components/icons/i/percent";
import { ReceiptText } from "@/components/icons/i/receipt-text";
import { Shield } from "@/components/icons/i/shield";
import { ShoppingCart } from "@/components/icons/i/shopping-cart";
import { TabletSmartphone } from "@/components/icons/i/tablet-smartphone";
import { Star } from "@/components/icons/i/star";
import { Store } from "@/components/icons/i/store";
import { Utensils } from "@/components/icons/i/utensils";
import { Wallet } from "@/components/icons/i/wallet";
import { Wrench } from "@/components/icons/i/wrench";
import type { LucideIcon } from "@/components/icons/types";
import type { CredentialMetaMap } from "@/lib/settings/credential-fields";
import {
  isStorageConfigured,
  type StorageReadinessField,
} from "@/lib/storage/storage-readiness";

/**
 * The settings sections: the sidebar's settings menu, the pages under
 * `/settings/<path>`, and the dot beside each entry (unsaved, needs attention).
 *
 * A session adding a section adds it here with a `page.tsx` under
 * `app/[locale]/(app)/settings/<path>/` (tests/settings-nav.test.ts checks the
 * page exists), the permission `settings.<section>`, and its labels under
 * `settings.<id>.title`. Sections of one group must stay contiguous: the
 * sidebar derives its group headers from transitions in this list.
 */

export type SettingsSectionId =
  | "general"
  | "appearance"
  | "branches"
  | "registers"
  | "kiosks"
  | "pos"
  | "restaurant"
  | "tenders"
  | "receipt"
  | "invoices"
  | "numbering"
  | "email"
  | "sms"
  | "security"
  | "storage"
  | "maintenance"
  | "tax"
  | "inventory"
  | "loyalty"
  | "giftCards"
  | "accounting"
  | "notifications"
  | "quotations"
  | "hr"
  | "marketing"
  | "restaurant"
  // Posmic D-846: a hotel's own rules (Hotel → Settings), reached from the Settings menu as a restaurant's are.
  | "hotel"
  // Posmic D-854, D-855: a restaurant's catering rules (Catering → Settings), or its Owner's switch while catering is off.
  | "catering";

export type SettingsGroupId =
  | "business"
  | "organisation"
  | "selling"
  | "communication"
  | "security"
  | "advanced";

export type SettingsSection = {
  id: SettingsSectionId;
  /** The URL segment under `/settings/`. */
  path: string;
  group: SettingsGroupId;
  /** The permission key that opens the page; the menu hides an entry the account lacks. */
  permission: string;
  labelKey: string;
  defaultLabel: string;
  /** Outline: the settings menu is the secondary sidebar, and only the main menu's top-level icons are solid (owner, 30 Nov, after Posmic POS-067). */
  icon: LucideIcon;
  /** BT port: shown only while this part of the menu is on (lib/navigation/nav.ts `NavFeature`). */
  feature?: "restaurant" | `bt:${string}`;
};

export const SETTINGS_GROUPS: Record<
  SettingsGroupId,
  { labelKey: string; defaultLabel: string }
> = {
  business: { labelKey: "admin.settings.groups.business", defaultLabel: "Business" },
  organisation: { labelKey: "admin.settings.groups.organisation", defaultLabel: "Branches & registers" },
  selling: { labelKey: "admin.settings.groups.selling", defaultLabel: "Selling" },
  communication: { labelKey: "admin.settings.groups.communication", defaultLabel: "Communication" },
  security: { labelKey: "admin.settings.groups.security", defaultLabel: "Security" },
  advanced: { labelKey: "admin.settings.groups.advanced", defaultLabel: "Advanced" },
};

export const SETTINGS_SECTIONS: SettingsSection[] = [
  {
    id: "general",
    path: "general",
    group: "business",
    permission: "settings.general",
    labelKey: "admin.settings.general.title",
    defaultLabel: "General",
    icon: Store,
  },
  {
    id: "appearance",
    path: "appearance",
    group: "business",
    permission: "settings.general",
    labelKey: "admin.settings.appearance.title",
    defaultLabel: "Branding",
    icon: Palette,
  },
  // Tax (M1): rates, groups and the business's tax defaults. Sits in the
  // business group, which must stay contiguous.
  {
    id: "tax",
    path: "tax",
    group: "business",
    permission: "settings.tax",
    labelKey: "settings.tax.title",
    defaultLabel: "Tax",
    icon: Percent,
  },
  // Inventory (I1): the stock ledger's policies.
  {
    id: "inventory",
    path: "inventory",
    group: "business",
    permission: "settings.inventory",
    labelKey: "inventory.settings.title",
    defaultLabel: "Inventory",
    icon: Boxes,
  },
  // Accounting (G1): which accounts a branch's cash and the bank post to.
  {
    id: "accounting",
    path: "accounting",
    group: "business",
    permission: "settings.accounting",
    labelKey: "accounting.settings.title",
    defaultLabel: "Accounting",
    icon: Landmark,
  },
  // HRM (docs/HRM_PLAN.md §4.15): the HR switch and the rules HR runs by.
  {
    id: "hr",
    path: "hr",
    group: "business",
    permission: "settings.hr",
    labelKey: "admin.settings.hr.general.title",
    defaultLabel: "HR",
    icon: Briefcase,
  },
  // M2: where the business sells, and how the till behaves.
  {
    id: "branches",
    path: "branches",
    group: "organisation",
    permission: "settings.branches",
    labelKey: "admin.settings.branches.title",
    defaultLabel: "Branches",
    icon: Building2,
  },
  {
    id: "registers",
    path: "registers",
    group: "organisation",
    permission: "settings.registers",
    labelKey: "admin.settings.registers.title",
    defaultLabel: "Registers",
    icon: MonitorSmartphone,
  },
  {
    id: "kiosks",
    path: "kiosks",
    group: "organisation",
    permission: "settings.registers",
    labelKey: "kiosks.title",
    defaultLabel: "Kiosks",
    icon: TabletSmartphone,
  },
  {
    id: "pos",
    path: "pos",
    group: "selling",
    permission: "settings.pos",
    labelKey: "admin.settings.pos.title",
    defaultLabel: "Point of sale",
    icon: ShoppingCart,
  },
  // Restaurant (docs/port-v1.1/ui-spec.md section 6): the switch and the rules the till and the kitchen read.
  {
    id: "restaurant",
    path: "restaurant",
    group: "selling",
    permission: "settings.restaurant",
    labelKey: "restaurant.settings.title",
    defaultLabel: "Restaurant",
    icon: Utensils,
    // A restaurant-type shop's alone (restaurant, cafe, quick service, catering).
    feature: "bt:restaurant",
  },
  // Posmic D-846: a hotel's own rules (check-in and check-out, holds, billing, night audit) live at Hotel → Settings; this entry
  // opens them, for a hotel (`bt:hotel.pms`) and whoever sets the hotel up.
  {
    id: "hotel",
    path: "hotel",
    group: "selling",
    permission: "hotel.setup",
    labelKey: "nav.hotel",
    defaultLabel: "Hotel",
    icon: BedDouble,
    feature: "bt:hotel.pms",
  },
  // Posmic D-854, D-855: catering's rules live at Catering → Settings; this entry opens them while catering is on, and holds
  // the Owner's switch while a restaurant has it off (`bt:cateringSettings` is hidden for every other case).
  {
    id: "catering",
    path: "catering",
    group: "selling",
    permission: "catering.manage",
    labelKey: "nav.catering",
    defaultLabel: "Catering",
    icon: ChefHat,
    feature: "bt:cateringSettings",
  },
  {
    id: "tenders",
    path: "tenders",
    group: "selling",
    permission: "settings.tenders",
    labelKey: "admin.settings.tenders.title",
    defaultLabel: "Payments",
    icon: Wallet,
  },
  {
    id: "receipt",
    path: "receipt",
    group: "selling",
    permission: "settings.receipt",
    labelKey: "admin.settings.receipt.title",
    defaultLabel: "Receipt",
    icon: ReceiptText,
  },
  // The receipt and sale invoice designs (docs/INVOICE_TEMPLATE_BUILDER.md D-P08).
  {
    id: "invoices",
    path: "invoices",
    group: "selling",
    permission: "settings.receipt",
    labelKey: "admin.settings.invoices.title",
    defaultLabel: "Invoice templates",
    icon: FileText,
  },
  // L1: the loyalty programme (with store credit's expiry) and gift cards.
  {
    id: "loyalty",
    path: "loyalty",
    group: "selling",
    permission: "settings.loyalty",
    labelKey: "admin.settings.loyalty.title",
    defaultLabel: "Loyalty",
    icon: Star,
  },
  {
    id: "giftCards",
    path: "gift-cards",
    group: "selling",
    permission: "settings.gift_cards",
    labelKey: "admin.settings.giftCards.title",
    defaultLabel: "Gift cards",
    icon: Gift,
  },
  // docs/QUOTATION_PLAN.md P15: the one switch, and what a new quotation starts with.
  {
    id: "quotations",
    path: "quotations",
    group: "selling",
    permission: "settings.quotations",
    labelKey: "settings.quotations.title",
    defaultLabel: "Quotations",
    icon: ScrollText,
  },
  {
    id: "numbering",
    path: "numbering",
    group: "selling",
    permission: "settings.numbering",
    labelKey: "admin.settings.numbering.title",
    defaultLabel: "Numbering",
    icon: Hash,
  },
  {
    id: "email",
    path: "email",
    group: "communication",
    permission: "settings.email",
    labelKey: "admin.settings.email.title",
    defaultLabel: "Email",
    icon: Mail,
  },
  {
    id: "sms",
    path: "sms",
    group: "communication",
    permission: "settings.sms",
    labelKey: "admin.settings.sms.title",
    defaultLabel: "SMS",
    icon: MessageSquareText,
  },
  // N1: which events reach whom, by in-app, email and text.
  {
    id: "notifications",
    path: "notifications",
    group: "communication",
    permission: "settings.notifications",
    labelKey: "notifications.settings.title",
    defaultLabel: "Notifications",
    icon: Bell,
  },
  // CRM §4.9: the limits every offer obeys, and the Coupons switch. The marketing managers' (P21).
  {
    id: "marketing",
    path: "marketing",
    group: "communication",
    permission: "marketing.manage",
    labelKey: "marketing.settings.title",
    defaultLabel: "Marketing",
    icon: Megaphone,
  },
  {
    id: "security",
    path: "security",
    group: "security",
    permission: "settings.security",
    labelKey: "admin.settings.security.title",
    defaultLabel: "Security & sign-in",
    icon: Shield,
  },
  {
    id: "storage",
    path: "storage",
    group: "advanced",
    permission: "settings.storage",
    labelKey: "admin.settings.storage.title",
    defaultLabel: "Storage",
    icon: HardDrive,
  },
  {
    id: "maintenance",
    path: "maintenance",
    group: "advanced",
    permission: "settings.maintenance",
    labelKey: "admin.settings.maintenance.title",
    defaultLabel: "Maintenance",
    icon: Wrench,
  },
];

const SECTION_BY_PATH = new Map(
  SETTINGS_SECTIONS.map((section) => [section.path, section.id]),
);

/**
 * The settings section a page belongs to, or `null` outside settings. Takes
 * a locale-less path (`/settings/email`). A deeper path belongs to its first
 * segment, and the bare `/settings` redirects to General.
 */
export function settingsSectionFromPath(path: string): SettingsSectionId | null {
  const match = /^\/settings(?:\/([^/?#]+))?(?:[/?#]|$)/.exec(path);
  if (!match) return null;
  return SECTION_BY_PATH.get(match[1] ?? "") ?? "general";
}

/** Whether a section's page holds edits that are not saved yet. */
export function isSettingsSectionDirty(
  sectionId: SettingsSectionId,
  dirtySections: ReadonlySet<string>,
): boolean {
  return dirtySections.has(sectionId);
}

type SectionStatus = "ok" | "warning" | "disabled";

type StorageBlockForStatus = {
  bucketName?: string;
  endpoint?: string;
  accountId?: string | null;
  accessKeyId?: string | null;
  secretAccessKey?: string | null;
};

/** The settings block each provider keeps its credentials in. */
const STORAGE_BLOCK_OF = {
  cloudflare_r2: "r2",
  s3: "s3",
  minio: "minio",
  digitalocean: "digitalocean",
} as const;

type SettingsForStatus = {
  maintenance?: { enabled?: boolean };
  email?: {
    enabled?: boolean;
    smtp?: { user?: string; password?: string | null };
  };
  sms?: {
    enabled?: boolean;
    provider?: "twilio" | "http";
    http?: { url?: string; method?: "POST" | "GET"; bodyTemplate?: string };
    twilio?: { messagingServiceSid?: string; fromNumber?: string };
  };
  security?: { twoFactorEnabled?: boolean };
  storage?: {
    provider?: string;
    r2?: StorageBlockForStatus;
    s3?: StorageBlockForStatus;
    minio?: StorageBlockForStatus;
    digitalocean?: StorageBlockForStatus;
  };
  _meta?: {
    credentials?: CredentialMetaMap;
    envSources?: {
      storage?: Partial<Record<StorageReadinessField, boolean>>;
      sms?: {
        accountSid?: boolean;
        authToken?: boolean;
        messagingServiceSid?: boolean;
        fromNumber?: boolean;
      };
      email?: { user?: boolean; password?: boolean };
    };
  };
};

/**
 * Whether texts can go out, from what the browser can see: switched on, both
 * credentials stored or in `.env`, and a sender. The server's own check is
 * `resolveTwilioConfig`; this mirrors it for the sidebar.
 */
export function isSmsConfigured(settings: SettingsForStatus): boolean {
  const sms = settings.sms;
  if (!sms?.enabled) return false;
  // G8: another provider through its HTTP API — an address, and a body for a POST.
  if (sms.provider === "http") {
    const http = sms.http;
    return Boolean(http?.url?.trim()) && (http?.method === "GET" || Boolean(http?.bodyTemplate?.trim()));
  }
  const cred = (path: string) => Boolean(settings._meta?.credentials?.[path]?.set);
  const env = settings._meta?.envSources?.sms;
  const hasSid = cred("sms.twilio.accountSid") || Boolean(env?.accountSid);
  const hasToken = cred("sms.twilio.authToken") || Boolean(env?.authToken);
  const hasSender =
    Boolean(sms.twilio?.messagingServiceSid?.trim()) ||
    Boolean(sms.twilio?.fromNumber?.trim()) ||
    Boolean(env?.messagingServiceSid) ||
    Boolean(env?.fromNumber);
  return hasSid && hasToken && hasSender;
}

/**
 * Whether email goes out at all, as resolveSmtpConfig decides: the switch is
 * on, or the environment supplies a login.
 */
function isEmailSwitchedOn(settings: SettingsForStatus): boolean {
  const env = settings._meta?.envSources?.email;
  return Boolean(settings.email?.enabled) || Boolean(env?.user && env?.password);
}

/**
 * Whether email can go out, from what the browser can see: switched on (or a
 * login in `.env`), with a login and a password from the settings or the
 * environment. The host has a default, so it is not asked for. The server's
 * own check is `resolveSmtpConfig`.
 */
export function isEmailConfigured(settings: SettingsForStatus): boolean {
  if (!isEmailSwitchedOn(settings)) return false;
  const email = settings.email;
  const env = settings._meta?.envSources?.email;
  const user = Boolean(email?.smtp?.user?.trim()) || Boolean(env?.user);
  const password =
    hasSecret(settings, email?.smtp?.password, "email.smtp.password") ||
    Boolean(env?.password);
  return user && password;
}

/**
 * A secret the save would leave stored: typed into the form and not yet
 * saved, or already stored and not removed (a Remove sets the value to null
 * and drops the stored flag).
 */
function hasSecret(
  settings: SettingsForStatus,
  draft: string | null | undefined,
  path: string,
): boolean {
  if (typeof draft === "string" && draft.trim()) return true;
  return draft !== null && Boolean(settings._meta?.credentials?.[path]?.set);
}

export function getSectionStatus(
  sectionId: SettingsSectionId,
  settings: SettingsForStatus,
): SectionStatus {
  if (sectionId === "maintenance") {
    return settings.maintenance?.enabled ? "warning" : "ok";
  }
  if (sectionId === "email") {
    if (!isEmailSwitchedOn(settings)) return "disabled";
    return isEmailConfigured(settings) ? "ok" : "warning";
  }
  if (sectionId === "sms") {
    if (!settings.sms?.enabled) return "disabled";
    return isSmsConfigured(settings) ? "ok" : "warning";
  }
  if (sectionId === "storage") {
    const storage = settings.storage;
    if (!storage) return "ok";
    // The rule is the status route's (lib/storage/storage-readiness.ts); each
    // field is read with resolveStorageCredentials' precedence: the active
    // provider's block, then `.env`. The bucket and the access key alone are
    // not enough: a missing secret or R2 account reads "warning" here as it
    // reads "Not connected" on the page.
    const provider =
      storage.provider && storage.provider in STORAGE_BLOCK_OF
        ? (storage.provider as keyof typeof STORAGE_BLOCK_OF)
        : "cloudflare_r2";
    const own = storage[STORAGE_BLOCK_OF[provider]];
    const env = settings._meta?.envSources?.storage;
    const text = (value?: string | null) => Boolean(value?.trim());
    const has = (field: StorageReadinessField): boolean => {
      if (env?.[field]) return true;
      switch (field) {
        case "bucketName":
          return text(own?.bucketName);
        case "endpoint":
          return text(own?.endpoint);
        default:
          return hasSecret(settings, own?.[field], `storage.${STORAGE_BLOCK_OF[provider]}.${field}`);
      }
    };
    return isStorageConfigured(provider, has) ? "ok" : "warning";
  }
  return "ok";
}
