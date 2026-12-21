"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { normalizeSerial } from "@/lib/inventory/serial-rules";

export interface ReturnSerial {
  serial: string;
  serial2: string | null;
}

export function ReturnSerialPicker({ units, count, selected, onChange }: {
  units: readonly ReturnSerial[];
  count: number;
  selected: readonly string[];
  onChange: (serials: string[]) => void;
}) {
  const t = useFallbackTranslator(useTranslations());
  const [scan, setScan] = useState("");
  const [invalid, setInvalid] = useState(false);
  const toggle = (serial: string) => {
    setInvalid(false);
    if (selected.includes(serial)) onChange(selected.filter((value) => value !== serial));
    else if (selected.length < count) onChange([...selected, serial]);
  };
  return (
    <fieldset className="mt-2 space-y-2">
      <legend className="text-xs font-medium">{t("electronics.returns.chooseSerials", "Choose the serial numbers or IMEIs ({count})", { count })}</legend>
      <Input
        aria-label={t("electronics.returns.scanSerial", "Scan serial number or either IMEI")}
        placeholder={t("electronics.returns.scanSerial", "Scan serial number or either IMEI")}
        value={scan}
        onChange={(event) => { setScan(event.target.value); setInvalid(false); }}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          const value = normalizeSerial(scan);
          const unit = units.find((entry) => normalizeSerial(entry.serial) === value || (entry.serial2 && normalizeSerial(entry.serial2) === value));
          if (!value || !unit || (!selected.includes(unit.serial) && selected.length >= count)) {
            setInvalid(true);
            return;
          }
          if (!selected.includes(unit.serial)) toggle(unit.serial);
          setScan("");
        }}
      />
      {invalid ? <p role="alert" className="text-xs text-status-danger">{t("electronics.returns.serialNotAvailable", "This number cannot be added to the return.")}</p> : null}
      {units.length === 0 ? <p className="text-xs text-muted-foreground">{t("electronics.returns.noSerials", "No units from this line are available to return.")}</p> : null}
      <ul className="max-h-32 space-y-1 overflow-auto text-xs">
        {units.map((unit) => (
          <li key={unit.serial}>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={selected.includes(unit.serial)} disabled={!selected.includes(unit.serial) && selected.length >= count} onChange={() => toggle(unit.serial)} />
              <span className="font-mono" dir="ltr">{[unit.serial, unit.serial2].filter(Boolean).join(" / ")}</span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}
