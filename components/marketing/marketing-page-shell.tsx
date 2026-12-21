import { BadgePercent } from "@/components/icons/i/badge-percent";
import { Filter } from "@/components/icons/i/filter";
import { ListTodo } from "@/components/icons/i/list-todo";
import { MessageSquareText } from "@/components/icons/i/message-square-text";
import { Send } from "@/components/icons/i/send";
import { Settings } from "@/components/icons/i/settings";
import { TicketPercent } from "@/components/icons/i/ticket-percent";
import type { LucideIcon } from "@/components/icons/types";
import { getTranslations } from "next-intl/server";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";

/**
 * The CRM pages before their tabs fill them (docs/CRM_PLAN.md §6.3, W0): the
 * page's title and what it will hold. Segments (W1-E), Templates (W1-D),
 * Campaigns (W2-C) and Coupons (W2-B) each replaced their shell; CRM 2's
 * Promotions (X2-A) and Customers → Follow-ups (X2-D) will replace theirs.
 */

export type MarketingShellPage = "campaigns" | "templates" | "coupons" | "segments" | "promotions" | "followUps";

const ICONS: Record<MarketingShellPage, LucideIcon> = {
  campaigns: Send,
  templates: MessageSquareText,
  coupons: TicketPercent,
  segments: Filter,
  promotions: BadgePercent,
  followUps: ListTodo,
};

const FALLBACK: Record<MarketingShellPage, { title: string; description: string }> = {
  campaigns: { title: "Campaigns", description: "Messages and offers sent to your customers, and what came of them, will be listed here." },
  templates: { title: "Message templates", description: "The words of the messages posify sends, and of your offers, will be kept here." },
  coupons: { title: "Coupons", description: "The discount codes your customers can use at the till will be listed here." },
  segments: { title: "Segments", description: "Lists of customers picked by rules, which keep themselves up to date, will be listed here." },
  promotions: {
    title: "Promotions",
    description: "Offers the till applies by itself, such as buy two get one free or a happy hour, will be listed here.",
  },
  followUps: {
    title: "Follow-ups",
    description: "Calls and visits to make to customers, given to you or to your team, will be listed here.",
  },
};

// i18n-prefix: marketing.shell.
type Text = (key: string, fallback: string) => string;

async function translator(locale: string): Promise<Text> {
  const t = await getTranslations({ locale });
  return (key, fallback) => (t.has(key as never) ? t(key as never) : fallback);
}

/** A CRM page with nothing on it yet. */
export async function MarketingPageShell({ locale, page }: { locale: string; page: MarketingShellPage }) {
  const text = await translator(locale);
  const Icon = ICONS[page];
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center gap-3 py-16 text-center" data-testid={`marketing-shell-${page}`}>
      <span className="bg-muted text-muted-foreground flex size-10 items-center justify-center rounded-full">
        <Icon className="size-5" aria-hidden />
      </span>
      <h1 className="text-xl font-semibold tracking-tight">{text(`marketing.shell.${page}.title`, FALLBACK[page].title)}</h1>
      <p className="text-muted-foreground text-sm leading-relaxed">{text(`marketing.shell.${page}.description`, FALLBACK[page].description)}</p>
    </div>
  );
}

const OFF: Record<"couponsOff" | "promotionsOff", { icon: LucideIcon; title: string; description: string }> = {
  couponsOff: {
    icon: TicketPercent,
    title: "Coupons are switched off",
    description: "Coupons already made keep their rules, but no sale can use one until coupons are switched on again.",
  },
  promotionsOff: {
    icon: BadgePercent,
    title: "Promotions are switched off",
    description: "Promotions already made keep their rules, but no sale gets one until promotions are switched on again.",
  },
};

/** A Marketing page whose switch in Settings → Marketing is off, with the way to it for whoever may change it. */
async function switchedOff({ locale, canSwitchOn, page }: { locale: string; canSwitchOn: boolean; page: keyof typeof OFF }) {
  const text = await translator(locale);
  const { icon: Icon, title, description } = OFF[page];
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center gap-3 py-16 text-center" data-testid={page === "couponsOff" ? "coupons-off" : "promotions-off"}>
      <span className="bg-muted text-muted-foreground flex size-10 items-center justify-center rounded-full">
        <Icon className="size-5" aria-hidden />
      </span>
      <h1 className="text-xl font-semibold tracking-tight">{text(`marketing.shell.${page}.title`, title)}</h1>
      <p className="text-muted-foreground text-sm leading-relaxed">{text(`marketing.shell.${page}.description`, description)}</p>
      {canSwitchOn ? (
        <Button asChild variant="outline">
          <Link href="/settings/marketing">
            <Settings className="size-4" aria-hidden />
            {text(`marketing.shell.${page}.settings`, "Open Settings → Marketing")}
          </Link>
        </Button>
      ) : null}
    </div>
  );
}

/**
 * Marketing → Coupons while coupons are switched off in Settings → Marketing
 * (D4): nobody can use one, and, for whoever may change it, the way to the
 * switch.
 */
export async function CouponsOff({ locale, canSwitchOn }: { locale: string; canSwitchOn: boolean }) {
  return switchedOff({ locale, canSwitchOn, page: "couponsOff" });
}

/** Marketing → Promotions while promotions are switched off in Settings → Marketing (CRM 2 P42). */
export async function PromotionsOff({ locale, canSwitchOn }: { locale: string; canSwitchOn: boolean }) {
  return switchedOff({ locale, canSwitchOn, page: "promotionsOff" });
}
