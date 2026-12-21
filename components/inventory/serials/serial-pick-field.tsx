"use client";

import { useEffect, useState, type KeyboardEvent } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { ScanLine } from "@/components/icons/i/scan-line";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast-notification";
import { apiClient } from "@/lib/api/client";
import { listedSerialOf } from "@/lib/inventory/serial-entry";
import { cn } from "@/lib/utils";

export interface PickableSerial {
  serial: string;
  serial2?: string | null;
}

/**
 * CRM 2 P35 (X2-B): which units a line takes out or moves (a transfer, a
 * supplier return, an adjustment out, a sale's return): tick them on the
 * list, or scan one to tick it. The list is the item's units on the branch's
 * shelf (`/api/serials/shelf`), or `units` when the caller has them (the
 * units a sale sold). One unit per serial, as many as the line's quantity.
 */
export function SerialPickField({
  idPrefix,
  name,
  quantity,
  value,
  onChange,
  units,
  shelf,
  exclude,
  disabled,
  className,
}: {
  idPrefix: string;
  name: string;
  quantity: number;
  value: readonly string[];
  onChange: (serials: string[]) => void;
  /** The units to choose from, when the caller has them already. */
  units?: readonly PickableSerial[];
  /** Otherwise: the item's units on this branch's shelf (only those a receipt line brought, with `receiptLineId`). */
  shelf?: { productId: string; variantId?: string | null; locationId: string; receiptLineId?: string; transferId?: string };
  /** Numbers another field of the same item has taken already (a transfer's accepted and rejected units). */
  exclude?: readonly string[];
  disabled?: boolean;
  className?: string;
}) {
  const t = useTranslations("inventory.serials");
  const [loaded, setLoaded] = useState<PickableSerial[] | null>(null);
  const [code, setCode] = useState("");
  const shelfKey = shelf ? [shelf.productId, shelf.variantId ?? "", shelf.locationId, shelf.receiptLineId ?? "", shelf.transferId ?? ""].join("|") : "";

  useEffect(() => {
    if (units || !shelfKey) return;
    const [productId, variantId, locationId, receiptLineId, transferId] = shelfKey.split("|");
    let live = true;
    setLoaded(null);
    apiClient
      .get<{ items: PickableSerial[] }>("/api/serials/shelf", {
        query: { productId, locationId, ...(variantId ? { variantId } : {}), ...(receiptLineId ? { receiptLineId } : {}), ...(transferId ? { transferId } : {}) },
      })
      .then((data) => {
        if (live) setLoaded(data.items);
      })
      .catch(() => {
        if (live) setLoaded([]);
      });
    return () => {
      live = false;
    };
  }, [shelfKey, units]);

  const taken = new Set(exclude ?? []);
  const all = units ?? loaded;
  const list = all && taken.size > 0 ? all.filter((unit) => !taken.has(unit.serial)) : all;
  const wanted = Math.max(0, Math.floor(quantity));
  const chosen = new Set(value);

  const toggle = (serial: string, on: boolean) => {
    if (on && !chosen.has(serial)) {
      if (chosen.size >= wanted) return toast.error(t("entry.over", { count: wanted }));
      onChange([...value, serial]);
    } else if (!on) {
      onChange(value.filter((entry) => entry !== serial));
    }
  };

  const scan = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    const serial = listedSerialOf(list ?? [], code);
    setCode("");
    if (!serial) return toast.error(t("pick.notHere", { serial: code.trim() }));
    if (chosen.has(serial)) return toast.error(t("entry.repeated", { serials: serial }));
    toggle(serial, true);
  };

  const short = chosen.size !== wanted;
  return (
    <div className={cn("col-span-full space-y-2 rounded-control border border-dashed p-2", className)} data-testid={`${idPrefix}-serials`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label className="text-xs text-muted-foreground" htmlFor={`${idPrefix}-serial-pick`}>
          {t("pick.label")}
        </Label>
        <span className={cn("text-xs tabular-nums", short ? "text-status-warning-ink" : "text-status-success-ink")} data-testid={`${idPrefix}-serial-count`}>
          {t("entry.count", { count: chosen.size, total: wanted })}
        </span>
      </div>
      <div className="relative">
        <ScanLine className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input
          id={`${idPrefix}-serial-pick`}
          value={code}
          autoComplete="off"
          className="h-9 ps-8 font-mono uppercase"
          placeholder={t("entry.placeholder")}
          aria-label={t("entry.scanFor", { name })}
          disabled={disabled || !list}
          onChange={(event) => setCode(event.target.value)}
          onKeyDown={scan}
        />
      </div>
      {!list ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("pick.loading")}
        </p>
      ) : list.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("pick.none")}</p>
      ) : (
        <ul className="grid max-h-40 gap-1 overflow-y-auto sm:grid-cols-2" aria-label={t("entry.list", { name })}>
          {list.map((unit) => (
            <li key={unit.serial}>
              <label className="flex items-center gap-2 rounded px-1 py-0.5 font-mono text-xs hover:bg-muted/50">
                <Checkbox checked={chosen.has(unit.serial)} disabled={disabled} onCheckedChange={(checked) => toggle(unit.serial, checked === true)} />
                <span>{unit.serial}</span>
                {unit.serial2 ? <span className="text-muted-foreground">/ {unit.serial2}</span> : null}
              </label>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
