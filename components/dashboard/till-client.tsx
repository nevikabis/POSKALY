"use client";

import * as React from "react";
import { useLocale } from "next-intl";
import { BellRing } from "@/components/icons/i/bell-ring";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { WidgetClear, WidgetFrame, WidgetList, WidgetRow } from "@/components/dashboard/widget-frame";
import { useRouter } from "@/hooks/use-locale-navigation";
import { getHeldOrders, heldOrdersScope } from "@/lib/pos/held-orders";
import { listAllQueued } from "@/lib/pos/offline-db";
import { readDeviceRegister } from "@/lib/pos/register-device";
import { cn } from "@/lib/utils";

/**
 * The till view's browser-side parts (cashier dashboard audit): what only
 * this device knows — the orders held at its register and the sales it has
 * not sent yet (lib/pos/held-orders.ts, lib/pos/offline-db.ts) — added to
 * what the server found waiting, and the sale lookup.
 */

export interface AttentionItem {
  id: string;
  text: string;
  href?: string;
  action?: string;
  tone?: "warning";
}

interface DeviceWork {
  held: number;
  unsynced: number;
  needsReview: number;
}

const NO_DEVICE_WORK: DeviceWork = { held: 0, unsynced: 0, needsReview: 0 };

/** The held orders at this device's register and the outbox of every register on it; nothing when storage is blocked. */
async function readDeviceWork(): Promise<DeviceWork> {
  const registerId = readDeviceRegister();
  const held = getHeldOrders(heldOrdersScope(registerId)).length;
  try {
    const queued = await listAllQueued();
    return {
      held,
      unsynced: queued.filter((entry) => entry.kind === "sale" && entry.status !== "needs_review").length,
      needsReview: queued.filter((entry) => entry.status === "needs_review").length,
    };
  } catch {
    return { ...NO_DEVICE_WORK, held };
  }
}

const fill = (text: string, value: number, locale: string) => text.replace("{count}", new Intl.NumberFormat(`${locale}-u-nu-latn`).format(value));

export function TillAttentionList({
  items,
  alwaysShow,
  canUsePos,
  words,
}: {
  items: AttentionItem[];
  /** The till view keeps the card with an "all clear"; anyone else sees it only when something waits. */
  alwaysShow: boolean;
  canUsePos: boolean;
  /** Worded on the server; `{count}` is filled in here. */
  words: { title: string; clear: string; held: string; unsynced: string; unsyncedHint: string; review: string; resume: string; open: string };
}) {
  const locale = useLocale();
  const [device, setDevice] = React.useState<DeviceWork | null>(null);

  React.useEffect(() => {
    if (!canUsePos) return;
    let live = true;
    void readDeviceWork().then((work) => {
      if (live) setDevice(work);
    });
    return () => {
      live = false;
    };
  }, [canUsePos]);

  const work = device ?? NO_DEVICE_WORK;
  const deviceItems: AttentionItem[] = [];
  if (work.needsReview > 0) deviceItems.push({ id: "needs-review", text: fill(words.review, work.needsReview, locale), href: "/pos", action: words.open, tone: "warning" });
  if (work.unsynced > 0) deviceItems.push({ id: "unsynced", text: `${fill(words.unsynced, work.unsynced, locale)} ${words.unsyncedHint}`, href: "/pos", action: words.open, tone: "warning" });
  if (work.held > 0) deviceItems.push({ id: "held", text: fill(words.held, work.held, locale), href: "/pos?open=held", action: words.resume });
  const all = [...deviceItems, ...items];

  if (all.length === 0 && !alwaysShow) return null;
  return (
    <WidgetFrame
      testId="dashboard-attention"
      icon={<BellRing />}
      tone={all.some((item) => item.tone === "warning") ? "warning" : "primary"}
      title={words.title}
      aside={
        all.length > 0 ? (
          <span className="inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-amber-500/15 px-2 text-xs font-semibold tabular-nums text-amber-700 dark:text-amber-400">
            {new Intl.NumberFormat(`${locale}-u-nu-latn`).format(all.length)}
          </span>
        ) : null
      }
    >
      {all.length === 0 ? (
        <WidgetClear testId="dashboard-attention-clear">{words.clear}</WidgetClear>
      ) : (
        <WidgetList>
          {all.map((item) => (
            <WidgetRow key={item.id} testId={`dashboard-attention-${item.id}`} text={item.text} href={item.href} action={item.action} tone={item.tone} />
          ))}
        </WidgetList>
      )}
    </WidgetFrame>
  );
}

/** R4: a sale or receipt number straight to the sales list's search. */
export function FindSaleForm({ words, icon }: { words: { label: string; placeholder: string; find: string }; icon?: React.ReactNode }) {
  const locale = useLocale();
  const router = useRouter();
  const [value, setValue] = React.useState("");
  return (
    <form
      className="mt-4 flex items-center gap-2"
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        const search = value.trim();
        if (search) router.push(`/${locale}/sales?search=${encodeURIComponent(search)}`);
      }}
    >
      <label htmlFor="dashboard-find-sale" className="sr-only">
        {words.label}
      </label>
      <div className="relative flex-1">
        {icon ? <span className="pointer-events-none absolute inset-y-0 start-3 flex items-center">{icon}</span> : null}
        <Input
          id="dashboard-find-sale"
          value={value}
          maxLength={200}
          placeholder={words.placeholder}
          className={cn("h-9", icon && "ps-9")}
          onChange={(event) => setValue(event.target.value)}
        />
      </div>
      <Button type="submit" variant="outline" className="h-9" disabled={!value.trim()}>
        {words.find}
      </Button>
    </form>
  );
}
