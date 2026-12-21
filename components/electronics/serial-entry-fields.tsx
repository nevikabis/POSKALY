"use client";

import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { imeiFieldProblem, type UnitEntry } from "@/lib/electronics/electronics-view";

/**
 * BT T1 Electronics (D-769): a receiving line's units, one row each: the serial (IMEI 1) and, for a dual-SIM phone, IMEI 2.
 * A scanner's Enter moves to the next field, so a box of phones is scanned in one go; an IMEI is checked as it is typed
 * (15 digits, the check digit), the server checks again when the receipt is saved.
 */
export function SerialEntryFields({
  idPrefix,
  entries,
  slots,
  disabled,
  onChange,
}: {
  idPrefix: string;
  entries: readonly UnitEntry[];
  /** IMEIs per unit: 0 a plain serial, 1 an IMEI, 2 two IMEIs. */
  slots: 0 | 1 | 2;
  disabled?: boolean;
  onChange: (entries: UnitEntry[]) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const set = (index: number, patch: Partial<UnitEntry>) => onChange(entries.map((entry, at) => (at === index ? { ...entry, ...patch } : entry)));
  const next = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    const fields = Array.from(document.querySelectorAll<HTMLInputElement>(`[data-serial-field="${idPrefix}"]`));
    const at = fields.indexOf(event.currentTarget);
    fields[at + 1]?.focus();
  };
  const first = slots > 0 ? tSafe("electronics.serials.imei1", "IMEI 1") : tSafe("electronics.serials.serial", "Serial number");
  if (entries.length === 0) return null;
  return (
    <div className="col-span-full space-y-1.5 rounded-control border border-dashed p-2" data-serial-entries={idPrefix}>
      <p className="text-xs text-muted-foreground">
        {slots === 2
          ? tSafe("electronics.serials.scanBoth", "Scan both IMEIs of each phone ({count})", { count: entries.length })
          : slots === 1
            ? tSafe("electronics.serials.scanImei", "Scan the IMEI of each unit ({count})", { count: entries.length })
            : tSafe("electronics.serials.scanEach", "Scan the serial number of each unit ({count})", { count: entries.length })}
      </p>
      {entries.map((entry, index) => {
        const problem1 = imeiFieldProblem(entry.serial, slots);
        const problem2 = slots === 2 ? imeiFieldProblem(entry.serial2, slots) : null;
        return (
          <div key={index} className="grid gap-2 sm:grid-cols-[3rem_1fr_1fr] sm:items-start">
            <span className="pt-2 text-xs tabular-nums text-muted-foreground">#{index + 1}</span>
            <div>
              <Input
                data-serial-field={idPrefix}
                aria-label={`${first} #${index + 1}`}
                value={entry.serial}
                maxLength={80}
                autoComplete="off"
                inputMode={slots > 0 ? "numeric" : undefined}
                disabled={disabled}
                aria-invalid={problem1 ? true : undefined}
                onKeyDown={next}
                onChange={(event) => set(index, { serial: event.target.value })}
                className="h-8 font-mono"
              />
              {problem1 ? <p className="mt-0.5 text-xs text-destructive">{problem1}</p> : null}
            </div>
            {slots === 2 ? (
              <div>
                <Input
                  data-serial-field={idPrefix}
                  aria-label={`${tSafe("electronics.serials.imei2", "IMEI 2")} #${index + 1}`}
                  value={entry.serial2}
                  maxLength={80}
                  autoComplete="off"
                  inputMode="numeric"
                  disabled={disabled}
                  aria-invalid={problem2 ? true : undefined}
                  onKeyDown={next}
                  onChange={(event) => set(index, { serial2: event.target.value })}
                  className="h-8 font-mono"
                />
                {problem2 ? <p className="mt-0.5 text-xs text-destructive">{problem2}</p> : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
