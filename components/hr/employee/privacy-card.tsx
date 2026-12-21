"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Download } from "@/components/icons/i/download";
import { Loader2 } from "@/components/icons/i/loader-2";
import { ShieldAlert } from "@/components/icons/i/shield-alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast-notification";
import { generateId } from "@/components/catalog/option-helpers";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { useEmployee } from "@/components/hr/employees/employee-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { EmployeePrivacyStatus } from "@/lib/hr/privacy";
import { confirmsName } from "@/lib/hr/privacy-rules";

/**
 * The owner's privacy actions on an HR file (docs/HRM_PLAN.md P34): download
 * everything HR holds on the person as one file, and erase a former
 * employee's personal details now, typing their name to confirm. Shown on the
 * Personal tab to the owner only (the server decides who that is); their
 * hours and pay history stay. When they hold records of HRM2's features, the
 * dialog adds what happens to those (docs/HRM2_PLAN.md §4.22).
 */
export function EmployeePrivacyCard({ employeeId }: EmployeeTabProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { employee, reload } = useEmployee(employeeId);
  const [status, setStatus] = useState<EmployeePrivacyStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [erasing, setErasing] = useState(false);

  const load = useCallback(async () => {
    try {
      const { privacy } = await apiClient.get<{ privacy: EmployeePrivacyStatus }>(`/api/hr/employees/${employeeId}/erase`);
      setStatus(privacy);
    } catch {
      setStatus(null);
    }
  }, [employeeId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!status || !employee || !status.canExport) return null;

  const dayText = (day: string) =>
    new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));

  const erase = async () => {
    setErasing(true);
    try {
      await apiClient.post(
        `/api/hr/employees/${employeeId}/erase`,
        { confirmName: typed },
        { headers: { "Idempotency-Key": `employee-erase-${generateId()}` } },
      );
      toast.success(tSafe("hr.privacy.erased", "Their personal details were erased"));
      setOpen(false);
      setTyped("");
      await Promise.all([load(), reload()]);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.privacy.eraseFailed", "The details were not erased")));
    } finally {
      setErasing(false);
    }
  };

  return (
    <Card className="max-w-2xl" data-testid="hr-employee-privacy">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldAlert className="h-4 w-4" />
          {tSafe("hr.privacy.fileTitle", "Privacy")}
        </CardTitle>
        <CardDescription>
          {status.erasedAt
            ? tSafe("hr.privacy.erasedOn", "Personal details erased on {day}. The hours and pay history are kept.", { day: dayText(status.erasedAt.slice(0, 10)) })
            : status.eraseDueOn
              ? tSafe("hr.privacy.dueOn", "Under Settings → HR, their personal details will be erased on {day}.", { day: dayText(status.eraseDueOn) })
              : tSafe("hr.privacy.fileHint", "Only you, the owner, can download or erase a person's data.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        <Button asChild variant="outline">
          <a href={`/api/hr/employees/${employeeId}/export`} download>
            <Download className="me-2 h-4 w-4" />
            {tSafe("hr.privacy.export", "Download all their data")}
          </a>
        </Button>
        {status.eraseBlocked !== "erased" ? (
          <Button type="button" variant="destructive" disabled={!status.canErase} onClick={() => setOpen(true)}>
            {tSafe("hr.privacy.eraseNow", "Erase personal details now")}
          </Button>
        ) : null}
        {status.eraseBlocked === "employed" ? (
          <p className="text-muted-foreground w-full text-sm">{tSafe("hr.privacy.stillEmployed", "End their employment first: their pay needs these details.")}</p>
        ) : null}
      </CardContent>

      <Dialog open={open} onOpenChange={(next) => (erasing ? undefined : setOpen(next))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tSafe("hr.privacy.confirmTitle", "Erase {name}'s personal details?", { name: employee.name })}</DialogTitle>
            <DialogDescription>
              {tSafe(
                "hr.privacy.confirmBody",
                "Their date of birth, address, ID number, emergency contact, bank details, tax ID, documents and private notes are deleted for good. Their name, number, hours and pay history stay. This cannot be undone.",
              )}
            </DialogDescription>
            {status.hasHrm2Records ? (
              <p className="text-muted-foreground text-sm" data-testid="hr-erase-hrm2">
                {tSafe(
                  "hr.privacy.confirmMore",
                  "Their tax declarations, the comments on their appraisals, their training certificates and their candidate record (all but the name) are deleted too. The letters you issued them stay, as the business's own record.",
                )}
              </p>
            ) : null}
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="hr-erase-confirm" required>{tSafe("hr.privacy.typeName", "Type their name to confirm")}</Label>
            <Input id="hr-erase-confirm" autoComplete="off" value={typed} placeholder={employee.name} onChange={(event) => setTyped(event.target.value)} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={erasing} onClick={() => setOpen(false)}>
              {tSafe("common.cancel", "Cancel")}
            </Button>
            <Button type="button" variant="destructive" disabled={erasing || !confirmsName(typed, employee.name)} onClick={() => void erase()}>
              {erasing ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
              {tSafe("hr.privacy.confirmErase", "Erase for good")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
