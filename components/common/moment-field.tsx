"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { FormField } from "@/components/common/form-dialog";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";

/** The time a day starts with when none was used in the field before. */
const FIRST_TIME = "09:00";

/**
 * A day and a time under one label, in the place of a `datetime-local` (which writes 12/08/2026). Its value is `YYYY-MM-DDTHH:mm`, or
 * empty without a day. There is no half a moment: the day comes first, and takes the last time used here, or 09:00, which is shown.
 *
 * `<MomentField id="departs" label="Leaves at" value={departAt} onChange={setDepartAt} />`
 */
export function MomentField({ id, label, value, onChange, className }: { id: string; label: ReactNode; value: string; onChange: (value: string) => void; className?: string }) {
  const t = useTranslations("format");
  const day = value.slice(0, 10);
  const time = value.slice(11, 16);
  const lastTime = useRef(FIRST_TIME);
  useEffect(() => {
    if (time) lastTime.current = time;
  }, [time]);
  // The browser says "" while a time is half typed: the box stays empty until it is left, then shows the time that holds.
  const [typing, setTyping] = useState(false);
  return (
    <FormField id={id} label={label} className={className}>
      <div className="flex gap-2">
        <DateField id={id} className="w-44 min-w-0" clearable value={day} onChange={(next) => onChange(next ? `${next}T${time || lastTime.current}` : "")} />
        <Input
          type="time"
          className="w-32 shrink-0"
          aria-label={t("time")}
          disabled={!day}
          value={typing ? "" : time}
          onChange={(event) => {
            setTyping(!event.target.value);
            if (event.target.value) onChange(`${day}T${event.target.value}`);
          }}
          onBlur={() => setTyping(false)}
        />
      </div>
    </FormField>
  );
}
