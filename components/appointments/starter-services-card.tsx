"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { addStarterServices, listStarterServices, type StarterService } from "./appointments-client";
import { useSay } from "./format";

/**
 * BT T2 (D-753): the services the business's type offers to start with (a salon's Haircut 30, Facial 60, Manicure 45
 * minutes). The owner ticks the ones they do, types a price for each and adds them: each becomes a bookable service
 * (`POST /api/appointments/starter-services`), which the staff list then offers. Shown while one is left to add; a
 * type that offers none, or a business that has added them all, sees nothing. A price is required, 0 allowed.
 */
export function StarterServicesCard({ onAdded }: { onAdded?: () => void }) {
  const say = useSay();
  const [items, setItems] = useState<StarterService[] | null>(null);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    listStarterServices().then(setItems).catch(() => setItems([]));
  }, []);
  useEffect(load, [load]);

  const open = (items ?? []).filter((item) => item.productId === null);
  if (open.length === 0) return null;

  const chosen = open.filter((item) => picked[item.key]);
  const priceOk = (value: string | undefined) => value !== undefined && /^\d+(\.\d{1,4})?$/.test(value.trim());
  const ready = chosen.length > 0 && chosen.every((item) => priceOk(prices[item.key]));

  const add = async () => {
    setSaving(true);
    try {
      const done = await addStarterServices(chosen.map((item) => ({ key: item.key, price: prices[item.key]!.trim() })));
      const names = done.added.map((entry) => entry.name).join(", ");
      if (names) toast.success(say("starter.added", "Added {names}. Choose who does them below.", { names }));
      else toast.success(say("starter.had", "You have these services already."));
      setPicked({});
      load();
      onAdded?.();
    } catch (caught) {
      toast.error(describeApiError(caught, say("drawer.failed", "That did not work")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card data-testid="starter-services">
      <CardHeader>
        <CardTitle>{say("starter.title", "Start with these services")}</CardTitle>
        <CardDescription>{say("starter.description", "Tick the ones you offer and give each a price. You can change their length, deposit and who does them later.")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <ul className="divide-y divide-border">
          {open.map((item) => (
            <li key={item.key} className="flex flex-wrap items-center gap-3 py-2" data-starter={item.key}>
              <Checkbox id={`starter-${item.key}`} checked={picked[item.key] === true} onCheckedChange={(value) => setPicked((current) => ({ ...current, [item.key]: value === true }))} />
              <label htmlFor={`starter-${item.key}`} className="min-w-40 flex-1">
                <span className="block text-body font-medium text-ink">{item.name}</span>
                <span className="block text-caption text-ink-3">{say("starter.meta", "{minutes} minutes · {category}", { minutes: item.durationMinutes, category: item.category })}</span>
              </label>
              <Input
                className="w-32"
                inputMode="decimal"
                value={prices[item.key] ?? ""}
                disabled={picked[item.key] !== true}
                onChange={(event) => setPrices((current) => ({ ...current, [item.key]: event.target.value }))}
                placeholder={say("starter.price", "Price")}
                aria-label={say("starter.priceOf", "Price of {name}", { name: item.name })}
                aria-invalid={picked[item.key] === true && prices[item.key] !== undefined && !priceOk(prices[item.key])}
              />
            </li>
          ))}
        </ul>
        <div className="flex justify-end">
          <Button onClick={add} disabled={!ready || saving} data-starter-add>
            {saving ? say("starter.adding", "Adding…") : say("starter.add", "Add services")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
