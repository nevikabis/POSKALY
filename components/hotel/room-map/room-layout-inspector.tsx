"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { LayoutRoom } from "@/lib/hotel/room-layout";
import { clampPlace, PLAN_LIMITS, type Place } from "@/lib/layout-plan/geometry";

/** A size typed in squares: the text may be empty or half typed while the place keeps the last whole size. */
function SizeField({ id, label, value, disabled, onValue }: { id: string; label: string; value: number; disabled: boolean; onValue: (value: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText((was) => (Number(was) === value ? was : String(value))), [value]);
  return (
    <div className="min-w-0 flex-1 space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={1}
        max={PLAN_LIMITS.size}
        step={1}
        value={text}
        disabled={disabled}
        onChange={(event) => {
          setText(event.target.value);
          if (Number.isFinite(event.target.valueAsNumber)) onValue(event.target.valueAsNumber);
        }}
      />
    </div>
  );
}

/** D-820: the chosen room in the layout editor: which room it is, and its size in squares (typed, for a size the corner is too coarse for). */
export function RoomLayoutInspector({ room, place, disabled, onChange }: { room: LayoutRoom | null; place: Place | null; disabled: boolean; onChange: (place: Place) => void }) {
  const t = useTranslations("hotel.roomLayout");
  if (!room || !place) {
    return <p className="text-small text-ink-2" data-layout-inspector="">{t("inspector.none")}</p>;
  }
  const size = (key: "width" | "height", label: string) => (
    <SizeField key={key} id={`room-layout-${key}`} label={label} value={place[key]} disabled={disabled} onValue={(next) => onChange(clampPlace({ ...place, [key]: next }))} />
  );
  return (
    <div className="space-y-3" data-layout-inspector={room.id}>
      <h2 className="text-body font-semibold text-foreground">{t("inspector.title", { number: room.number })}</h2>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-small">
        <dt className="text-ink-2">{t("inspector.number")}</dt>
        <dd className="font-medium tabular-nums text-foreground">{room.number}</dd>
        <dt className="text-ink-2">{t("inspector.type")}</dt>
        <dd className="min-w-0 truncate font-medium text-foreground">{room.roomType.name}</dd>
      </dl>
      <div className="flex gap-3">
        {size("width", t("inspector.width"))}
        {size("height", t("inspector.height"))}
      </div>
      <p className="text-caption text-ink-2">{t("inspector.unit")}</p>
    </div>
  );
}
