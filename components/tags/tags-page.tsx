"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { CustomerSearch, useBranches, type Ref } from "@/components/hardware/pickers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { defaultSubjectOf, ISSUE_SUBJECTS, pickedIds, TAG_KINDS, TAG_STATUSES, tagStatusTone, type Tag, type TagDetail, type TagKind, type TagLabel, type TagLabelFormat, type TagStatus } from "@/lib/tags/tags-view";
import { TagLabelSheet } from "./tag-label-sheet";
import { TagScanBox } from "./tag-scan-box";

interface IssueDraft {
  kind: TagKind;
  subjectType: (typeof ISSUE_SUBJECTS)[number];
  customer: Ref | null;
  optionId: string;
  label: string;
  code: string;
  count: string;
  note: string;
}

const emptyDraft = (): IssueDraft => ({ kind: "member_card", subjectType: "customer", customer: null, optionId: "", label: "", code: "", count: "1", note: "" });

/**
 * BT Wave 1 Lane S (D-778): Inventory → Tags, at `/inventory/tags` (Settings → Inventory "Tags"; gym, laundry and hotel start
 * with it on). The scan box; the registry by code or subject, kind and status; issue (one, or several spare tags at once),
 * reissue, lost (with a new tag at once), retire; a tag's history; barcode and QR labels for the tags picked, printed in the
 * browser or sent to the branch's label printer. `inventory.tags` writes; seeing needs See stock or the key.
 */
export function TagsPage({ canEdit }: { canEdit: boolean }) {
  const t = useFallbackTranslator(useTranslations());
  const branches = useBranches();
  const [items, setItems] = useState<Tag[] | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<TagKind | "">("");
  const [status, setStatus] = useState<TagStatus | "any">("active");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [draft, setDraft] = useState<IssueDraft | null>(null);
  const [options, setOptions] = useState<Ref[]>([]);
  const [detail, setDetail] = useState<TagDetail | null>(null);
  const [labels, setLabels] = useState<TagLabel[] | null>(null);
  const [format, setFormat] = useState<TagLabelFormat>("both");
  const [printBranch, setPrintBranch] = useState("");

  const load = useCallback(async () => {
    try {
      const answer = (await native(api.GET("/api/tags", { params: { query: { ...(search.trim() ? { search: search.trim() } : {}), ...(kind ? { kind } : {}), status } } }))) as { tags: Tag[]; enabled: boolean };
      setItems(answer.tags);
      setEnabled(answer.enabled);
    } catch (error) {
      setItems([]);
      toast.error(describeApiError(error, t("btgs.tags.loadFailed", "The tags could not be loaded")));
    }
  }, [search, kind, status, t]);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 250);
    return () => clearTimeout(timer);
  }, [load]);

  // The issue form's choices for a room key's resource or an asset's tag.
  useEffect(() => {
    if (!draft || (draft.subjectType !== "resource" && draft.subjectType !== "fixed_asset")) return;
    const path = draft.subjectType === "resource" ? "/api/appointments/resources" : "/api/asset-maintenance/assets";
    (async () => {
      try {
        if (path === "/api/appointments/resources") {
          const answer = (await native(api.GET("/api/appointments/resources", {}))) as { items: Array<{ id: string; name: string }> };
          setOptions(answer.items.map((row) => ({ id: row.id, name: row.name })));
        } else {
          const answer = (await native(api.GET("/api/asset-maintenance/assets", {}))) as { assets: Array<{ id: string; name: string; number: string }> };
          setOptions(answer.assets.map((row) => ({ id: row.id, name: `${row.name} (${row.number})` })));
        }
      } catch {
        setOptions([]);
      }
    })();
  }, [draft?.subjectType]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickedList = useMemo(() => pickedIds(items ?? [], picked), [items, picked]);

  const issue = async () => {
    if (!draft) return;
    const count = Math.min(Math.max(Math.trunc(Number(draft.count) || 1), 1), 200);
    const subjectId = draft.subjectType === "customer" ? (draft.customer?.id ?? null) : draft.subjectType === "none" ? null : draft.optionId || null;
    const subjectLabel = draft.label.trim() || (draft.subjectType === "customer" ? (draft.customer?.name ?? null) : (options.find((row) => row.id === draft.optionId)?.name ?? null));
    const one = { kind: draft.kind, subjectType: draft.subjectType, subjectId, subjectLabel, note: draft.note.trim() || null, locationId: printBranch || branches[0]?.id || null };
    try {
      if (count > 1 && draft.subjectType === "none") {
        await native(api.POST("/api/tags/batch", { body: { tags: Array.from({ length: count }, () => one) } as never }));
      } else {
        await native(api.POST("/api/tags", { body: { ...one, code: draft.code.trim() || null } as never }));
      }
      setDraft(null);
      await load();
      toast.success(t("btgs.tags.issued", "Issued"));
    } catch (error) {
      toast.error(describeApiError(error, t("btgs.tags.issueFailed", "The tag could not be issued")));
    }
  };

  const act = async (tag: Tag, action: "reissue" | "lost" | "lostReissue" | "retire") => {
    const reason = window.prompt(t("btgs.tags.reasonPrompt", "Why? (optional)")) ?? undefined;
    if (reason === undefined) return;
    try {
      if (action === "reissue") await native(api.POST("/api/tags/{tagId}/reissue", { params: { path: { tagId: tag.id } }, body: { reason: reason || null } as never }));
      else if (action === "retire") await native(api.POST("/api/tags/{tagId}/retire", { params: { path: { tagId: tag.id } }, body: { reason: reason || null } as never }));
      else await native(api.POST("/api/tags/{tagId}/lost", { params: { path: { tagId: tag.id } }, body: { reason: reason || null, reissue: action === "lostReissue" } as never }));
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("btgs.tags.actionFailed", "The tag could not be changed")));
    }
  };

  const openDetail = async (tag: Tag) => {
    try {
      setDetail((await native(api.GET("/api/tags/{tagId}", { params: { path: { tagId: tag.id } } }))) as TagDetail);
    } catch (error) {
      toast.error(describeApiError(error, t("btgs.tags.loadFailed", "The tag could not be loaded")));
    }
  };

  const print = async (ids: string[], queue: boolean) => {
    if (ids.length === 0) return;
    try {
      const answer = (await native(api.POST("/api/tags/labels", { body: { tagIds: ids, format, copies: 1, locationId: queue ? printBranch || branches[0]?.id || null : null } as never }))) as { labels: TagLabel[]; printJobId: string | null };
      setLabels(answer.labels);
      if (queue) toast.success(answer.printJobId ? t("btgs.tags.queued", "Sent to the label printer") : t("btgs.tags.noPrinter", "No printer took it: print from this page"));
      else setTimeout(() => window.print(), 300);
    } catch (error) {
      toast.error(describeApiError(error, t("btgs.tags.printFailed", "The labels could not be made")));
    }
  };

  return (
    <PageShell data-testid="tags-page">
      <div className="print:hidden space-y-6">
        <PageHeader
          title={t("btgs.tags.title", "Tags")}
          count={items?.length}
          description={t("btgs.tags.description", "Member cards, garment tags, room keys and other codes: who or what each one belongs to, and its labels.")}
          primary={canEdit && enabled && !draft ? <Button onClick={() => setDraft(emptyDraft())}>{t("btgs.tags.issue", "Issue tag")}</Button> : undefined}
        />
        {!enabled ? <p className="rounded-md border border-line p-3 text-sm text-ink-3">{t("btgs.tags.off", "Tags are switched off in Settings → Inventory. You can still look tags up.")}</p> : null}
        <TagScanBox locationId={printBranch || branches[0]?.id || null} />

        {draft ? (
          <div className="grid gap-3 rounded-md border border-line p-4 sm:grid-cols-3" data-testid="tag-issue-form">
            <NativeSelect aria-label={t("btgs.tags.kind", "Kind")} value={draft.kind} onChange={(event) => { const next = event.target.value as TagKind; setDraft({ ...draft, kind: next, subjectType: defaultSubjectOf(next), optionId: "" }); }}>
              {TAG_KINDS.map((value) => <option key={value} value={value}>{t(`btgs.tags.kinds.${value}`, value)}</option>)}
            </NativeSelect>
            <NativeSelect aria-label={t("btgs.tags.subjectType", "For")} value={draft.subjectType} onChange={(event) => setDraft({ ...draft, subjectType: event.target.value as IssueDraft["subjectType"], optionId: "" })}>
              {ISSUE_SUBJECTS.map((value) => <option key={value} value={value}>{t(`btgs.tags.subjects.${value}`, value)}</option>)}
            </NativeSelect>
            {draft.subjectType === "customer" ? (
              <CustomerSearch label={t("btgs.tags.customer", "Customer")} picked={draft.customer} onPick={(customer) => setDraft({ ...draft, customer })} />
            ) : draft.subjectType === "none" ? (
              <Input aria-label={t("btgs.tags.count", "How many")} inputMode="numeric" placeholder={t("btgs.tags.count", "How many")} value={draft.count} onChange={(event) => setDraft({ ...draft, count: event.target.value })} />
            ) : (
              <NativeSelect aria-label={t(`btgs.tags.subjects.${draft.subjectType}`, draft.subjectType)} value={draft.optionId} onChange={(event) => setDraft({ ...draft, optionId: event.target.value })}>
                <option value="">{t("btgs.tags.choose", "Choose…")}</option>
                {options.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
              </NativeSelect>
            )}
            <Input aria-label={t("btgs.tags.label", "Label on the tag")} placeholder={t("btgs.tags.labelHint", "Label on the tag (optional)")} value={draft.label} onChange={(event) => setDraft({ ...draft, label: event.target.value })} />
            <Input aria-label={t("btgs.tags.code", "Code")} placeholder={t("btgs.tags.codeHint", "Code already printed (empty: the next number)")} value={draft.code} onChange={(event) => setDraft({ ...draft, code: event.target.value })} />
            <Input aria-label={t("btgs.tags.note", "Note")} placeholder={t("btgs.tags.note", "Note")} value={draft.note} onChange={(event) => setDraft({ ...draft, note: event.target.value })} />
            <div className="flex gap-2 sm:col-span-3">
              <Button onClick={() => void issue()} disabled={draft.subjectType === "customer" && !draft.customer}>{t("btgs.tags.issue", "Issue tag")}</Button>
              <Button variant="ghost" onClick={() => setDraft(null)}>{t("btgs.common.cancel", "Cancel")}</Button>
            </div>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <Input className="max-w-[260px]" aria-label={t("btgs.tags.search", "Search by code or name")} placeholder={t("btgs.tags.search", "Search by code or name")} value={search} onChange={(event) => setSearch(event.target.value)} />
          <NativeSelect aria-label={t("btgs.tags.kind", "Kind")} value={kind} onChange={(event) => setKind(event.target.value as TagKind | "")}>
            <option value="">{t("btgs.tags.allKinds", "Every kind")}</option>
            {TAG_KINDS.map((value) => <option key={value} value={value}>{t(`btgs.tags.kinds.${value}`, value)}</option>)}
          </NativeSelect>
          <NativeSelect aria-label={t("btgs.common.status", "Status")} value={status} onChange={(event) => setStatus(event.target.value as TagStatus | "any")}>
            <option value="any">{t("btgs.tags.anyStatus", "Any status")}</option>
            {TAG_STATUSES.map((value) => <option key={value} value={value}>{t(`btgs.tags.statuses.${value}`, value)}</option>)}
          </NativeSelect>
          <NativeSelect aria-label={t("btgs.tags.format", "Label")} value={format} onChange={(event) => setFormat(event.target.value as TagLabelFormat)}>
            <option value="both">{t("btgs.tags.formats.both", "Barcode and QR")}</option>
            <option value="barcode">{t("btgs.tags.formats.barcode", "Barcode")}</option>
            <option value="qr">{t("btgs.tags.formats.qr", "QR")}</option>
          </NativeSelect>
          <NativeSelect aria-label={t("btgs.tags.branch", "Branch")} value={printBranch} onChange={(event) => setPrintBranch(event.target.value)}>
            {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
          </NativeSelect>
          <Button variant="secondary" disabled={pickedList.length === 0} onClick={() => void print(pickedList, false)}>
            {t("btgs.tags.printPicked", "Print {count} labels", { count: pickedList.length })}
          </Button>
          <Button variant="outline" disabled={pickedList.length === 0} onClick={() => void print(pickedList, true)}>
            {t("btgs.tags.sendPicked", "Send to label printer")}
          </Button>
        </div>

        {items === null ? (
          <Skeleton className="h-40 w-full" />
        ) : items.length === 0 ? (
          <p className="text-sm text-ink-3">{t("btgs.tags.empty", "No tag yet.")}</p>
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line" data-testid="tags-list">
            {items.map((tag) => (
              <li key={tag.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <label className="flex min-w-0 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={picked.has(tag.id)}
                    onChange={(event) => {
                      const next = new Set(picked);
                      if (event.target.checked) next.add(tag.id);
                      else next.delete(tag.id);
                      setPicked(next);
                    }}
                  />
                  <b className="font-mono">{tag.code}</b>
                  <span className="truncate">
                    {t(`btgs.tags.kinds.${tag.kind}`, tag.kind)}
                    {tag.subjectLabel ? ` · ${tag.subjectLabel}` : ""}
                    {tag.locationName ? ` · ${tag.locationName}` : ""}
                    {tag.prints > 0 ? ` · ${t("btgs.tags.prints", "printed {count}×", { count: tag.prints })}` : ""}
                  </span>
                  <Badge variant={tagStatusTone(tag.status)}>{t(`btgs.tags.statuses.${tag.status}`, tag.status)}</Badge>
                </label>
                <span className="flex flex-wrap gap-1">
                  <Button size="sm" variant="ghost" onClick={() => void openDetail(tag)}>{t("btgs.tags.history", "History")}</Button>
                  <Button size="sm" variant="ghost" onClick={() => void print([tag.id], false)}>{t("btgs.tags.print", "Print")}</Button>
                  {canEdit && enabled && tag.status === "active" ? (
                    <>
                      <Button size="sm" variant="outline" onClick={() => void act(tag, "reissue")}>{t("btgs.tags.reissue", "Reissue")}</Button>
                      <Button size="sm" variant="outline" onClick={() => void act(tag, "lostReissue")}>{t("btgs.tags.lostReissue", "Lost: new tag")}</Button>
                      <Button size="sm" variant="ghost" onClick={() => void act(tag, "lost")}>{t("btgs.tags.lost", "Lost")}</Button>
                      <Button size="sm" variant="ghost" onClick={() => void act(tag, "retire")}>{t("btgs.tags.retire", "Retire")}</Button>
                    </>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}

        {detail ? (
          <section className="space-y-2 rounded-md border border-line p-3" data-testid="tag-history">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">
                {detail.code} · {detail.subject?.label ?? detail.subjectLabel ?? t(`btgs.tags.kinds.${detail.kind}`, detail.kind)}
              </h2>
              <Button size="sm" variant="ghost" onClick={() => setDetail(null)}>{t("btgs.common.close", "Close")}</Button>
            </div>
            <ul className="text-sm">
              {detail.events.map((event) => (
                <li key={event.id}>
                  {event.at.slice(0, 16).replace("T", " ")} · {t(`btgs.tags.events.${event.kind}`, event.kind)}
                  {event.note ? ` · ${event.note}` : ""}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
      {labels ? <TagLabelSheet labels={labels} /> : null}
    </PageShell>
  );
}
