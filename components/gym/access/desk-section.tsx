"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { CustomerPicker, type PickedCustomer } from "@/components/jobs/job-pickers";
import { TagScanBox } from "@/components/tags/tag-scan-box";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar } from "@/components/common/filters-bar";
import { FormField } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { Users } from "@/components/icons/i/users";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { clock, reasonTone, type AccessCan, type AccessPreview, type Facility, type GateAnswer, type Visit } from "@/lib/gym/access-sections";
import { gymGet, gymPost, useBranches } from "@/lib/gym/gym-api";
import Link from "@/components/language/link";
import { tillLinkFor } from "@/lib/pos/till-handoff-link";
import { DeskPhoto } from "./desk-photo";

/**
 * BT Wave 2 G2 Gym & Club (D-782, 09 "Member attendance and gate"): the desk. The branch (and a facility inside it), then
 * the member: their card through the tag scan box (Lane S's `<TagScanBox>`), a typed member no. or reader id, or picked by
 * name. The gate's answer shows first (who, the plan, allowed or why not); Check in and Check out write it to the entry log.
 * A refused member can be let in with `gym.override` and a reason (or a visitor by name). Below: who is in now, each with
 * Check out.
 */

type Target = { credential?: string; kind?: string; customerId?: string; label: string };

export function DeskSection({ can }: { can: AccessCan }) {
  const t = useTranslations("gym.access.desk");
  const tReason = useTranslations("gym.access.reasons");
  const branches = useBranches();
  const [locationId, setLocationId] = useState("");
  const [facilities, setFacilities] = useState<Facility[]>([]);
  const [facilityId, setFacilityId] = useState("");
  const [typed, setTyped] = useState("");
  const [picked, setPicked] = useState<PickedCustomer | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [preview, setPreview] = useState<AccessPreview | null>(null);
  const [answer, setAnswer] = useState<GateAnswer | null>(null);
  const [override, setOverride] = useState({ open: false, reason: "", visitorName: "" });
  const [inside, setInside] = useState<Visit[]>([]);
  const branch = locationId || branches[0]?.id || "";

  const loadInside = useCallback(async () => {
    if (!branch) return;
    try {
      setInside((await gymGet<{ visits: Visit[] }>("/access/inside", { locationId: branch, facilityId: facilityId || undefined })).visits);
    } catch {
      setInside([]);
    }
  }, [branch, facilityId]);
  useEffect(() => void loadInside(), [loadInside]);

  useEffect(() => {
    if (!branch) return;
    gymGet<{ facilities: Facility[] }>("/access/facilities", { locationId: branch })
      .then((result) => setFacilities(result.facilities.filter((facility) => facility.status === "active")))
      .catch(() => setFacilities([]));
  }, [branch]);

  const insideColumns: RecordColumn[] = [
    { key: "who", head: t("who"), width: "minmax(0,1.4fr)" },
    { key: "place", head: t("place"), width: "minmax(0,1fr)" },
    { key: "since", head: t("since"), width: "8rem" },
    { key: "out", width: "8rem" },
  ];

  const place = () => ({ locationId: branch, facilityId: facilityId || null });
  const who = (next: Target) => (next.customerId ? { customerId: next.customerId } : { credential: next.credential, ...(next.kind ? { kind: next.kind } : {}) });

  const look = async (next: Target) => {
    setTarget(next);
    setAnswer(null);
    setOverride({ open: false, reason: "", visitorName: "" });
    try {
      setPreview(await gymPost<AccessPreview>("/access/check", { ...who(next), ...place() }));
    } catch (error) {
      setPreview(null);
      toast.error(describeApiError(error, t("lookFailed")));
    }
  };

  const write = async (path: string, body: Record<string, unknown>) => {
    try {
      const result = await gymPost<GateAnswer>(path, { ...body, ...place(), requestKey: crypto.randomUUID() });
      setAnswer(result);
      if (result.open) toast.success(result.message);
      else toast.error(result.message);
      await loadInside();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  return (
    <section className="space-y-4" data-testid="gym-access-desk">
      <FiltersBar>
        {branches.length > 1 ? (
          <NativeSelect aria-label={t("branch")} value={branch} onChange={(event) => setLocationId(event.target.value)}>
            {branches.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </NativeSelect>
        ) : null}
        <NativeSelect aria-label={t("place")} value={facilityId} onChange={(event) => setFacilityId(event.target.value)}>
          <option value="">{t("mainEntrance")}</option>
          {facilities.map((facility) => <option key={facility.id} value={facility.id}>{facility.name}</option>)}
        </NativeSelect>
      </FiltersBar>

      <div className="grid gap-3 md:grid-cols-3">
        <div className="space-y-2 rounded-card border border-border bg-card p-4 shadow-card">
          <Label>{t("scanCard")}</Label>
          <TagScanBox locationId={branch || null} autoFocus onResolved={(result) => (result.found ? void look({ credential: result.code, kind: "card", label: result.code }) : toast.error(t("cardUnknown")))} />
        </div>
        <div className="space-y-2 rounded-card border border-border bg-card p-4 shadow-card">
          <Label htmlFor="gym-desk-number">{t("typeNumber")}</Label>
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (typed.trim()) void look({ credential: typed.trim(), label: typed.trim() });
            }}
          >
            <Input id="gym-desk-number" placeholder={t("numberPlaceholder")} value={typed} onChange={(event) => setTyped(event.target.value)} />
            <Button type="submit" variant="secondary" disabled={!typed.trim()}>{t("look")}</Button>
          </form>
        </div>
        <div className="space-y-2 rounded-card border border-border bg-card p-4 shadow-card">
          <Label>{t("byName")}</Label>
          <CustomerPicker
            value={picked}
            onChange={(customer) => {
              setPicked(customer);
              if (customer) void look({ customerId: customer.id, label: customer.name });
            }}
          />
        </div>
      </div>

      {target && preview ? (
        <div className="space-y-4 rounded-card border border-border bg-card p-4 shadow-card" data-testid="gym-access-verdict">
          <div className="flex flex-wrap items-center gap-3">
            {preview.person?.photoUrl ? <img src={preview.person.photoUrl} alt="" className="h-14 w-14 rounded-full object-cover" /> : null}
            <div>
              <p className="font-semibold text-ink">{preview.person ? `${preview.person.name}${preview.person.memberNo ? ` · ${preview.person.memberNo}` : ""}` : target.label}</p>
              <p className="text-small text-ink-3">{preview.verdict.planName ? `${preview.verdict.planName}${preview.verdict.endsOn ? ` · ${t("until", { day: preview.verdict.endsOn })}` : ""}` : t("noPlan")}</p>
              {/* Gym & Club fixes (C13): a visit pack or day pass shows its visits left (one check-in takes one). */}
              {typeof preview.verdict.visitsLeft === "number" ? <p className="text-small font-medium text-ink" data-testid="gym-access-visits-left">{t("visitsLeft", { count: preview.verdict.visitsLeft })}</p> : null}
            </div>
            <Badge variant={reasonTone(preview.verdict.reason, preview.verdict.allowed)}>{tReason(preview.verdict.reason)}</Badge>
            {/* D-786: a member's photo taken or uploaded at the desk. */}
            {/* Gym & Club fixes (B5): sell or renew a plan or a day pass for this person at the till. */}
            {preview.person ? (
              <Button asChild size="sm" variant={preview.verdict.allowed ? "secondary" : "default"}>
                <Link href={tillLinkFor({ customerId: preview.person.customerId })}>{t("sellPlan")}</Link>
              </Button>
            ) : null}
            {preview.person?.memberNo && (can.gate || can.members) ? (
              <DeskPhoto customerId={preview.person.customerId} photoUrl={preview.person.photoUrl} onSaved={(photoUrl) => setPreview({ ...preview, person: preview.person ? { ...preview.person, photoUrl } : null })} />
            ) : null}
          </div>
          {can.gate ? (
            <div className="flex flex-wrap gap-2">
              <Button disabled={!preview.verdict.allowed} onClick={() => void write("/access/check-in", who(target))}>{t("checkIn")}</Button>
              <Button variant="secondary" disabled={!preview.credential.found} onClick={() => void write("/access/check-out", who(target))}>{t("checkOut")}</Button>
              {can.override && !preview.verdict.allowed ? (
                <Button variant="secondary" onClick={() => setOverride({ ...override, open: !override.open })}>{t("override")}</Button>
              ) : null}
            </div>
          ) : null}
          {override.open ? (
            <form
              className="grid gap-4 border-t border-border pt-4 sm:grid-cols-2"
              onSubmit={(event) => {
                event.preventDefault();
                void write("/access/override", { ...(preview.credential.found ? who(target) : {}), ...(override.visitorName.trim() ? { visitorName: override.visitorName.trim() } : {}), reason: override.reason.trim() });
              }}
            >
              {!preview.credential.found ? <FormField id="gym-desk-visitor" label={t("visitorName")}><Input id="gym-desk-visitor" value={override.visitorName} onChange={(event) => setOverride({ ...override, visitorName: event.target.value })} /></FormField> : null}
              <FormField id="gym-desk-override-reason" label={t("overrideReason")}><Input id="gym-desk-override-reason" value={override.reason} onChange={(event) => setOverride({ ...override, reason: event.target.value })} /></FormField>
              <div className="sm:col-span-2"><Button type="submit" disabled={override.reason.trim().length < 3 || (!preview.credential.found && !override.visitorName.trim())}>{t("letIn")}</Button></div>
            </form>
          ) : null}
          {answer ? (
            <p className="text-small" data-testid="gym-access-answer">
              <Badge variant={reasonTone(answer.reason, answer.open)}>{answer.open ? t("opened") : t("refused")}</Badge> {tReason(answer.reason)} · {clock(answer.occurredAt)}
              {answer.open && answer.package && !answer.membership ? ` · ${t("visitsLeftOf", { name: answer.package.name, count: answer.package.visitsLeft })}` : null}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-body font-semibold">{t("insideNow", { count: inside.length })}</h2>
          <Button variant="secondary" size="sm" onClick={() => void loadInside()}>{t("refresh")}</Button>
        </div>
        {inside.length === 0 ? (
          <EmptyState kind="empty" icon={<Users />} title={t("nobodyInside")} />
        ) : (
          <RecordList columns={insideColumns}>
            <RecordRows>
              {inside.map((visit) => {
                const name = `${visit.customer?.name ?? visit.visitorName ?? t("guest")}${visit.memberNo ? ` · ${visit.memberNo}` : ""}`;
                return (
                  <li key={visit.id}>
                    <div className={RECORD_ROW}>
                      <RecordLead>
                        <span className="block truncate text-body font-semibold text-ink">{name}</span>
                        <RecordFold className="truncate text-caption">{visit.facilityName ?? t("mainEntrance")} · {clock(visit.checkedInAt)}</RecordFold>
                      </RecordLead>
                      <RecordCell className="text-body text-ink-2">{visit.facilityName ?? t("mainEntrance")}</RecordCell>
                      <RecordCell className="text-body text-ink-2">{clock(visit.checkedInAt)}</RecordCell>
                      <RecordEnd>
                        {can.gate ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={async () => {
                              try {
                                await gymPost<GateAnswer>(`/access/visits/${visit.id}/check-out`);
                                await loadInside();
                              } catch (error) {
                                toast.error(describeApiError(error, t("saveFailed")));
                              }
                            }}
                          >
                            {t("checkOut")}
                          </Button>
                        ) : null}
                      </RecordEnd>
                    </div>
                  </li>
                );
              })}
            </RecordRows>
          </RecordList>
        )}
      </div>
    </section>
  );
}
