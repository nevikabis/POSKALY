"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { api, native } from "@/lib/api/native";
import { imeiFieldProblem, matchSerial, pickedGrade, type PickableUnit, type UnitGrade } from "@/lib/electronics/electronics-view";
import { normalizeSerial } from "@/lib/inventory/serial-rules";
import { UnitPhotoThumbs } from "./unit-photo-thumbs";

type Unit = PickableUnit;

/**
 * BT T1 Electronics (D-769): the till's pick of a serial item's units. Online, the branch's units in stock are listed and a
 * scan of either IMEI ticks its unit; one already on the sale is not offered again. Offline, the serial is typed or scanned
 * as it is and the server claims it when the sale is sent (a unit sold elsewhere meanwhile sends the sale for review). The
 * sale names the units it picked; the server claims each once, so the same phone is never sold twice.
 *
 * BT T3 Electronics (D-771): each listed unit shows its grade (and battery health) and, when it was switched on before this
 * sale, "Activated" (an opened box). Units of one grade with a price go on the line at that grade's price (the server prices
 * it so too); two grades of an item with grade prices are refused here (one line per grade).
 */
export function TillSerialDialog({
  open,
  itemName,
  productId,
  variantId,
  locationId,
  slots,
  taken,
  offline,
  onCancel,
  onConfirm,
  fp = (value) => String(value),
}: {
  open: boolean;
  itemName: string;
  productId: string;
  variantId: string | null;
  locationId: string | null;
  slots: 0 | 1 | 2;
  /** The units of this item already on the sale. */
  taken: readonly string[];
  offline: boolean;
  onCancel: () => void;
  onConfirm: (serials: string[], grade: { grade: UnitGrade; price: number } | null) => void;
  /** The price shown for a unit's grade. */
  fp?: (value: number) => string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [units, setUnits] = React.useState<Unit[] | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [picked, setPicked] = React.useState<string[]>([]);
  const [scan, setScan] = React.useState("");
  const [message, setMessage] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setPicked([]);
    setScan("");
    setMessage(null);
    setUnits(null);
    setFailed(false);
    if (offline || !locationId) return;
    let cancelled = false;
    native(api.GET("/api/v1/serials/available", { params: { query: { productId, locationId, ...(variantId ? { variantId } : {}) } } }))
      .then((answer) => {
        const serials = (answer as { serials?: Unit[] }).serials ?? [];
        if (!cancelled) setUnits(serials.filter((unit) => !taken.includes(unit.serial)));
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [open, offline, locationId, productId, variantId, taken]);

  const listed = units !== null && !failed;
  const take = () => {
    const typed = scan.trim();
    if (!typed) return;
    setScan("");
    if (listed) {
      const serial = matchSerial(units, typed);
      if (!serial) return setMessage(tSafe("electronics.till.notHere", "{serial} is not in stock at this branch", { serial: normalizeSerial(typed) }));
      if (picked.includes(serial)) return setMessage(tSafe("electronics.till.twice", "{serial} is picked already", { serial }));
      setMessage(null);
      setPicked((current) => [...current, serial]);
      return;
    }
    // Offline, or the list could not be read: the number as scanned (an IMEI checked as one).
    const problem = imeiFieldProblem(typed, slots);
    if (problem) return setMessage(problem);
    const serial = normalizeSerial(typed);
    if (picked.includes(serial) || taken.includes(serial)) return setMessage(tSafe("electronics.till.twice", "{serial} is picked already", { serial }));
    setMessage(null);
    setPicked((current) => [...current, serial]);
  };
  const grade = listed ? pickedGrade(units, picked) : null;
  const toggle = (serial: string) => setPicked((current) => (current.includes(serial) ? current.filter((entry) => entry !== serial) : [...current, serial]));

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? onCancel() : undefined)}>
      <DialogContent className="sm:max-w-md" data-till-serials="">
        <DialogHeader>
          <DialogTitle>{itemName}</DialogTitle>
          <DialogDescription>
            {slots > 0
              ? tSafe("electronics.till.scanImei", "Scan the IMEI of each phone sold (either IMEI of a dual-SIM phone).")
              : tSafe("electronics.till.scanSerial", "Scan the serial number of each unit sold.")}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            take();
          }}
          className="flex gap-2"
        >
          <Input
            autoFocus
            value={scan}
            maxLength={80}
            autoComplete="off"
            aria-label={slots > 0 ? tSafe("electronics.till.imei", "IMEI") : tSafe("electronics.serials.serial", "Serial number")}
            onChange={(event) => setScan(event.target.value)}
            className="font-mono"
            data-till-serial-scan=""
          />
          <Button type="submit" variant="secondary">
            {tSafe("electronics.till.add", "Add")}
          </Button>
        </form>
        {message ? (
          <p className="text-sm text-destructive" role="alert">
            {message}
          </p>
        ) : null}
        {offline || failed ? (
          <p className="text-xs text-muted-foreground">{tSafe("electronics.till.offline", "Offline: the numbers are checked when the sale is sent.")}</p>
        ) : null}
        {listed ? (
          units.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tSafe("electronics.till.none", "No unit of this item is in stock at this branch.")}</p>
          ) : (
            <ul className="max-h-56 divide-y overflow-y-auto rounded-control border" data-till-serial-list="">
              {units.map((unit) => (
                <li key={unit.serial}>
                  <label className="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm">
                    <input type="checkbox" checked={picked.includes(unit.serial)} onChange={() => toggle(unit.serial)} />
                    <span className="font-mono">{unit.serial}</span>
                    {unit.serial2 ? <span className="font-mono text-xs text-muted-foreground">/ {unit.serial2}</span> : null}
                    <span className="ms-auto flex items-center gap-1 text-xs">
                      {unit.grade ? (
                        <span className="rounded bg-muted px-1.5 py-0.5 font-medium" data-unit-grade={unit.grade}>
                          {tSafe("electronics.grade.badge", "Grade {grade}", { grade: unit.grade })}
                          {unit.batteryHealth != null ? ` · ${unit.batteryHealth}%` : ""}
                        </span>
                      ) : null}
                      {unit.gradePrice != null ? <span className="tabular-nums">{fp(Number(unit.gradePrice))}</span> : null}
                      {unit.activated ? (
                        <span className="rounded bg-destructive/10 px-1.5 py-0.5 text-destructive" data-unit-activated="">
                          {tSafe("electronics.activation.badge", "Activated")}
                        </span>
                      ) : null}
                    </span>
                  </label>
                  <UnitPhotoThumbs fileIds={unit.photos ?? []} />
                </li>
              ))}
            </ul>
          )
        ) : !offline && !failed ? (
          <p className="text-xs text-muted-foreground">{tSafe("electronics.till.loading", "Reading the units in stock…")}</p>
        ) : picked.length > 0 ? (
          <ul className="space-y-1 text-sm font-mono" data-till-serial-typed="">
            {picked.map((serial) => (
              <li key={serial} className="flex items-center justify-between">
                {serial}
                <Button type="button" variant="ghost" size="sm" onClick={() => toggle(serial)}>
                  {tSafe("electronics.till.remove", "Remove")}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        {grade === "mixed" ? (
          <p className="text-sm text-destructive" role="alert" data-grade-mixed="">
            {tSafe("electronics.grade.mixed", "Pick units of one grade: each grade has its own price and its own line.")}
          </p>
        ) : grade ? (
          <p className="text-xs text-muted-foreground" data-grade-price="">
            {tSafe("electronics.grade.price", "Grade {grade} price: {price} each", { grade: grade.grade, price: fp(grade.price) })}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onCancel}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" disabled={picked.length === 0 || grade === "mixed"} onClick={() => onConfirm(picked, grade && grade !== "mixed" ? grade : null)} data-till-serial-confirm="">
            {tSafe("electronics.till.confirm", "Add {count} to the sale", { count: picked.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
