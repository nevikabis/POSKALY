"use client";

import { useEffect, useState } from "react";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { Circle } from "@/components/icons/i/circle";
import { MinusCircle } from "@/components/icons/i/minus-circle";
import { useTranslations } from "next-intl";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import Link from "@/components/language/link";
import { restaurantApi } from "@/lib/restaurant/restaurant-client";
import { setupSteps, type SetupCounts, type SetupStepState } from "@/lib/restaurant/setup-checklist";
import { cn } from "@/lib/utils";

const ICONS: Record<SetupStepState, typeof Circle> = { done: CheckCircle2, todo: Circle, optional: MinusCircle };
const TONES: Record<SetupStepState, string> = { done: "text-status-success-ink", todo: "text-status-warning-ink", optional: "text-ink-3" };

/**
 * RST13 (RG-08, D-371): the card at the top of Settings → Restaurant: is the restaurant set up? Tables, kitchen
 * stations, modifier groups on items, printers. UI spec 3.3: one card with four plain rows divided by hairlines (a row is
 * not a box in a box), each row the link to its page as a whole, with a state icon and the sentence that says it (colour
 * is never alone); "2 of 4 steps done" under the title. Read once when the card is drawn (GET /api/restaurant/setup,
 * `restaurant.manage`); a refused read draws nothing.
 */
export function RestaurantSetupChecklist({ initial = null }: { initial?: SetupCounts | null }) {
  const t = useTranslations("restaurant.settings.checklist");
  const [status, setStatus] = useState<SetupCounts | null>(initial);

  useEffect(() => {
    if (initial) return;
    let live = true;
    restaurantApi
      .setupStatus()
      .then((answer) => {
        if (live) setStatus(answer);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [initial]);

  if (!status) return null;
  const steps = setupSteps(status);
  const done = steps.filter((step) => step.state === "done").length;
  return (
    <Card className="gap-0 py-0" data-setup-checklist={steps.every((step) => step.state !== "todo") ? "complete" : "incomplete"}>
      <CardHeader className="border-b px-6 py-4">
        <CardTitle>{t("title")}</CardTitle>
        <p className="text-small text-ink-3">{t("progress", { done, total: steps.length })}</p>
      </CardHeader>
      <CardContent className="px-0">
        <ul className="divide-y">
          {steps.map((step) => {
            const Icon = ICONS[step.state];
            return (
              <li key={step.key} data-step={step.key} data-state={step.state}>
                <Link href={step.href} className="flex items-start gap-3 px-6 py-3 transition-colors hover:bg-subtle focus-visible:bg-subtle focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring-soft">
                  <Icon className={cn("mt-0.5 size-4 shrink-0", TONES[step.state])} aria-hidden />
                  <span className="min-w-0">
                    <span className="block text-small font-medium">{t(`steps.${step.key}.title`)}</span>
                    <span className="block text-caption text-ink-3">{t(`steps.${step.key}.${step.state}`, step.values)}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
