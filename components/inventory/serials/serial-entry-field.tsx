"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { useTranslations } from "next-intl";
import { FileUp } from "@/components/icons/i/file-up";
import { ScanLine } from "@/components/icons/i/scan-line";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { addSerialEntries, pairScannedImei, parseSerialText } from "@/lib/inventory/serial-entry";
import { normalizeSerial, type SerialEntry } from "@/lib/inventory/serial-rules";
import { cn } from "@/lib/utils";

/**
 * CRM 2 P35 (X2-B): the serial numbers of the units a line brings in (a
 * goods receipt, an adjustment in, units on hand): scanned one by one, or a
 * pasted list or a CSV file (serial, then a dual-SIM phone's second IMEI).
 * One unit per serial, so the count must reach the line's quantity. Spans
 * its grid row so it sits under the line's own fields.
 */
export function SerialEntryField({
  idPrefix,
  name,
  entries,
  quantity,
  onChange,
  disabled,
  className,
}: {
  idPrefix: string;
  /** The item's name, for the screen reader. */
  name: string;
  entries: readonly SerialEntry[];
  /** How many units the line brings: one serial each. */
  quantity: number;
  onChange: (entries: SerialEntry[]) => void;
  disabled?: boolean;
  className?: string;
}) {
  const t = useTranslations("inventory.serials");
  const [code, setCode] = useState("");
  const [dual, setDual] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const wanted = Math.max(0, Math.floor(quantity));

  const add = (incoming: SerialEntry[]) => {
    const result = addSerialEntries(entries, incoming, wanted);
    if (result.repeated.length > 0) toast.error(t("entry.repeated", { serials: result.repeated.join(", ") }));
    if (result.over.length > 0) toast.error(t("entry.over", { count: wanted }));
    if (result.entries.length !== entries.length) onChange(result.entries);
    return result.entries.length - entries.length;
  };

  const scan = () => {
    const value = code.trim();
    if (!value) return;
    setCode("");
    if (!dual) {
      add([{ serial: normalizeSerial(value), serial2: null }]);
      return;
    }
    const paired = pairScannedImei(pending, value);
    setPending(paired.pending);
    if (paired.entry) add([paired.entry]);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    scan();
  };

  const addText = (text: string) => {
    const parsed = parseSerialText(text);
    if (parsed.length === 0) return toast.error(t("entry.noneInFile"));
    const added = add(parsed);
    if (added > 0) toast.success(t("entry.added", { count: added }));
  };

  const short = entries.length !== wanted;
  return (
    <div className={cn("col-span-full space-y-2 rounded-control border border-dashed p-2", className)} data-testid={`${idPrefix}-serials`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label className="text-xs text-muted-foreground" htmlFor={`${idPrefix}-serial-scan`}>
          {pending ? t("entry.scanSecond", { serial: pending }) : t("entry.label")}
        </Label>
        <span className={cn("text-xs tabular-nums", short ? "text-status-warning-ink" : "text-status-success-ink")} data-testid={`${idPrefix}-serial-count`}>
          {t("entry.count", { count: entries.length, total: wanted })}
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-48 flex-1">
          <ScanLine className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            id={`${idPrefix}-serial-scan`}
            value={code}
            autoComplete="off"
            className="h-9 ps-8 font-mono uppercase"
            placeholder={t("entry.placeholder")}
            aria-label={t("entry.scanFor", { name })}
            disabled={disabled || (entries.length >= wanted && !pending)}
            onChange={(event) => setCode(event.target.value)}
            onKeyDown={onKeyDown}
          />
        </div>
        <Button type="button" variant="outline" size="sm" className="h-9" disabled={disabled || !code.trim()} onClick={scan}>
          {t("entry.add")}
        </Button>
        <Button type="button" variant="outline" size="sm" className="h-9" disabled={disabled} onClick={() => setPasting((open) => !open)}>
          {t("entry.paste")}
        </Button>
        <Button type="button" variant="outline" size="sm" className="h-9" disabled={disabled} onClick={() => fileRef.current?.click()}>
          <FileUp className="me-1 h-4 w-4" />
          {t("entry.csv")}
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept=".csv,.txt,text/csv,text/plain"
          className="hidden"
          data-testid={`${idPrefix}-serial-file`}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void file.text().then(addText);
          }}
        />
      </div>
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        <Checkbox
          checked={dual}
          disabled={disabled}
          onCheckedChange={(checked) => {
            setDual(checked === true);
            setPending(null);
          }}
        />
        {t("entry.dual")}
      </label>
      {pasting ? (
        <div className="space-y-2">
          <Textarea
            rows={4}
            value={pasted}
            className="font-mono text-xs"
            placeholder={t("entry.pastePlaceholder")}
            aria-label={t("entry.paste")}
            disabled={disabled}
            onChange={(event) => setPasted(event.target.value)}
          />
          <Button
            type="button"
            size="sm"
            disabled={disabled || !pasted.trim()}
            onClick={() => {
              addText(pasted);
              setPasted("");
              setPasting(false);
            }}
          >
            {t("entry.addList")}
          </Button>
        </div>
      ) : null}
      {entries.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5" aria-label={t("entry.list", { name })}>
          {entries.map((entry) => (
            <li key={entry.serial} className="inline-flex items-center gap-1 rounded-control border bg-muted/40 px-2 py-0.5 font-mono text-xs">
              {entry.serial}
              {entry.serial2 ? <span className="text-muted-foreground">/ {entry.serial2}</span> : null}
              <button
                type="button"
                className="rounded p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-50"
                disabled={disabled}
                aria-label={t("entry.remove", { serial: entry.serial })}
                onClick={() => onChange(entries.filter((other) => other.serial !== entry.serial))}
              >
                <X className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
