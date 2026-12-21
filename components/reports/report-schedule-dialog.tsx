"use client";

import { useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { ReportEntry } from "@/lib/reports/report-catalog";

/** P49's deliberately small report-page form; staff IDs keep the API staff-only. */
export function ReportScheduleDialog({ entry, filters }: { entry: ReportEntry; filters: Record<string, string> }) {
  const t = useTranslations("reports.schedules");
  const [open, setOpen] = useState(false);
  const [recipients, setRecipients] = useState("");
  const [hour, setHour] = useState("8");
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      await fetch("/api/reports/schedules", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify({ reportKey: entry.key, filters, period: "yesterday", frequency: { every: "day" }, hour: Number(hour), recipientUserIds: recipients.split(/[\s,]+/).filter(Boolean), format: "pdf" }) });
      setOpen(false);
    } finally { setSaving(false); }
  };
  return <Dialog open={open} onOpenChange={setOpen}><DialogPrimitive.Trigger asChild><Button variant="outline" size="sm">{t("sendRegularly")}</Button></DialogPrimitive.Trigger><DialogContent><DialogHeader><DialogTitle>{t("title")}</DialogTitle></DialogHeader><div className="space-y-3"><p className="text-sm text-muted-foreground">{t("hint")}</p><div><Label htmlFor="schedule-hour">{t("hour")}</Label><Input id="schedule-hour" type="number" min="0" max="23" value={hour} onChange={(event) => setHour(event.target.value)} /></div><div><Label htmlFor="schedule-recipients">{t("recipients")}</Label><Input id="schedule-recipients" value={recipients} onChange={(event) => setRecipients(event.target.value)} /></div><Button onClick={save} disabled={saving || !recipients || Number(hour) < 0 || Number(hour) > 23}>{saving ? t("saving") : t("save")}</Button></div></DialogContent></Dialog>;
}
