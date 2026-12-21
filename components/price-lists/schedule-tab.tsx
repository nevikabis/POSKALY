"use client";

import { useEffect, useMemo, useState } from "react";
import { useLocale } from "next-intl";
import { ActionBar } from "@/components/common/action-bar";
import { Button } from "@/components/restaurant/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { headerBody } from "./header-body";
import { windowsText } from "./price-lists-list";
import { dayText, pl, type PriceListDetail } from "./pl-api";
import { usePlText } from "./pl-text";
import { ScheduleFields, scheduleInvalid, type ScheduleValue } from "./schedule-fields";
import { PriceListStatusMark } from "./status";

/**
 * CG3 W3-T12 (COM-PL4 Schedule tab): one card, "When this list applies": a live line (state and the next change), valid
 * from and until, and the weekday and time rows. Saves through the sticky save bar; a stale `version` answers 412.
 */
export function ScheduleTab({ list, canManage, timezone, onSaved }: { list: PriceListDetail; canManage: boolean; timezone: string | null; onSaved: (list: PriceListDetail) => void }) {
  const pt = usePlText();
  const locale = useLocale();
  const initial = useMemo<ScheduleValue>(() => ({ validFrom: list.validFrom, validTo: list.validTo, windows: list.windows }), [list.validFrom, list.validTo, list.windows]);
  const [value, setValue] = useState<ScheduleValue>(initial);
  const [saving, setSaving] = useState(false);
  useEffect(() => setValue(initial), [initial]);
  const dirty = JSON.stringify(value) !== JSON.stringify(initial);

  const live = (() => {
    if (list.state === "scheduled" && list.validFrom) return pt("schedule.startsOn", "Starts {day}", { day: dayText(list.validFrom, locale, true) });
    if (list.state === "expired") return pt("schedule.endedOn", "Ended {day}", { day: dayText(list.validTo, locale, true) });
    if (list.state === "off") return pt("schedule.isOff", "Turned off");
    if (list.windows.length > 0) return list.inForceNow ? pt("schedule.activeNow", "Active now") : pt("schedule.nextActive", "Next active {when}", { when: windowsText(list) });
    return list.validTo ? pt("schedule.activeUntil", "Active until {day}", { day: dayText(list.validTo, locale, true) }) : pt("schedule.activeAlways", "Active, no end date");
  })();

  const save = async () => {
    setSaving(true);
    try {
      const saved = await pl<PriceListDetail>(`/api/v1/price-lists/${list.id}`, { method: "PUT", body: headerBody(list, { validFrom: value.validFrom, validTo: value.validTo, windows: value.windows }) });
      onSaved(saved);
      toast.success(pt("common.saved", "Saved"));
    } catch (error) {
      toast.error(describeApiError(error, pt("common.saveFailed", "This was not saved.")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex max-w-[760px] flex-col gap-4">
      <section className="flex flex-col gap-5 rounded-card border border-border bg-card p-5 shadow-card">
        <h2 className="text-title-3 font-semibold">{pt("schedule.title", "When this list applies")}</h2>
        <div className="flex flex-wrap items-center gap-3 border-b border-border pb-4">
          <PriceListStatusMark state={list.state} look="pill" />
          <span className="text-body text-ink-2">{live}</span>
        </div>
        <ScheduleFields value={value} onChange={setValue} disabled={!canManage} idPrefix="record-sched" />
        {timezone ? <p className="text-caption text-ink-3">{pt("schedule.shopTime", "Shop time · {zone}", { zone: timezone })}</p> : null}
      </section>
      {canManage ? (
        <ActionBar visible={dirty} note={pt("common.unsaved", "Unsaved changes")}>
          <Button variant="quiet" onClick={() => setValue(initial)}>
            {pt("common.cancel", "Cancel")}
          </Button>
          <Button onClick={() => void save()} disabled={scheduleInvalid(value)} loading={saving}>
            {pt("common.save", "Save")}
          </Button>
        </ActionBar>
      ) : null}
    </div>
  );
}
