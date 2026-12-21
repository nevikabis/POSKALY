"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { FormField } from "@/components/common/form-dialog";
import { TagLabelSheet } from "@/components/tags/tag-label-sheet";
import { TagScanBox } from "@/components/tags/tag-scan-box";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { clock, type MemberCard, type Visit } from "@/lib/gym/access-sections";
import { gymGet, gymPost } from "@/lib/gym/gym-api";
import type { TagLabel, TagResolution } from "@/lib/tags/tags-view";

/**
 * BT Wave 2 G2 Gym & Club (D-782, 09 "Member record and card"): the member's card on the member page: Lane S's tag of kind
 * `member_card` (`MC-000012`, or the code already on the card), issued once (a second active card is refused), printed
 * through the tag labels (barcode and QR; a label job at the branch's printer, the sheet here for the browser), replaced
 * when lost (the old one stops opening the gate), and scanned with `<TagScanBox>` to check a card in hand is this
 * member's. The member's last visits from the entry log below.
 */
export function MemberCardPanel({ customerId, canIssue }: { customerId: string; canIssue: boolean }) {
  const t = useTranslations("gym.access.card");
  const [cards, setCards] = useState<MemberCard[]>([]);
  const [code, setCode] = useState("");
  const [labels, setLabels] = useState<TagLabel[] | null>(null);
  const [scan, setScan] = useState<{ mine: boolean; code: string } | null>(null);
  const [visits, setVisits] = useState<Visit[]>([]);

  const load = useCallback(async () => {
    try {
      setCards((await gymGet<{ cards: MemberCard[] }>(`/cards/customers/${customerId}`)).cards);
    } catch {
      setCards([]);
    }
    try {
      setVisits((await gymGet<{ visits: Visit[] }>(`/access/customers/${customerId}/visits`)).visits.slice(0, 10));
    } catch {
      setVisits([]);
    }
  }, [customerId]);
  useEffect(() => void load(), [load]);

  const act = async (work: () => Promise<unknown>) => {
    try {
      await work();
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  const active = cards.find((card) => card.status === "active") ?? null;

  const print = async (tagId: string) => {
    try {
      const answer = await gymPost<{ labels: Omit<TagLabel, "kind">[] }>("/cards/print", { tagIds: [tagId], format: "both" });
      setLabels(answer.labels.map((label) => ({ ...label, kind: "member_card" })));
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  const onScan = (result: TagResolution) => {
    const subjectId = result.current?.subjectId ?? result.tag?.subjectId ?? null;
    setScan({ mine: Boolean(result.found && result.active && result.tag?.kind === "member_card" && subjectId === customerId), code: result.code });
  };

  return (
    <div className="space-y-2" data-testid="gym-member-card-tag">
      <h3 className="text-body font-semibold">{t("title")}</h3>
      {active ? (
        <div className="flex flex-wrap items-center gap-2 text-small">
          <span className="font-mono">{active.code}</span>
          <Badge variant="success" dot>{t("active")}</Badge>
          <span className="text-ink-3">{t("printed", { count: active.prints })}</span>
          {canIssue ? (
            <>
              <Button size="sm" variant="secondary" onClick={() => void print(active.id)}>{t("print")}</Button>
              <Button size="sm" variant="secondary" onClick={() => void act(() => gymPost(`/cards/${active.id}/replace`, { lost: true, reason: t("lostReason") }))}>{t("lost")}</Button>
            </>
          ) : null}
        </div>
      ) : canIssue ? (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void act(async () => {
              const card = await gymPost<MemberCard>(`/cards/customers/${customerId}`, { code: code.trim() || null });
              setCode("");
              await print(card.id);
            });
          }}
        >
          <FormField id="gym-card-code" label={t("codeOnCard")} className="w-56"><Input id="gym-card-code" value={code} onChange={(event) => setCode(event.target.value)} /></FormField>
          <Button type="submit">{t("issue")}</Button>
        </form>
      ) : (
        <p className="text-small text-ink-3">{t("none")}</p>
      )}
      {cards.filter((card) => card.status !== "active").length > 0 ? (
        <p className="text-small text-ink-3">{t("earlier", { codes: cards.filter((card) => card.status !== "active").map((card) => `${card.code} (${t(`statuses.${card.status}`)})`).join(", ") })}</p>
      ) : null}

      <div className="max-w-md space-y-1">
        <p className="text-small text-ink-3">{t("scanHelp")}</p>
        <TagScanBox onResolved={onScan} />
        {scan ? <Badge variant={scan.mine ? "success" : "danger"}>{scan.mine ? t("scanMine") : t("scanNotMine", { code: scan.code })}</Badge> : null}
      </div>

      {labels ? (
        <div className="space-y-2">
          <TagLabelSheet labels={labels} />
          <div className="flex gap-2 print:hidden">
            <Button size="sm" onClick={() => window.print()}>{t("printSheet")}</Button>
            <Button size="sm" variant="secondary" onClick={() => setLabels(null)}>{t("closeSheet")}</Button>
          </div>
        </div>
      ) : null}

      {visits.length > 0 ? (
        <div className="space-y-1">
          <p className="text-small font-semibold">{t("lastVisits")}</p>
          <ul className="text-small text-ink-3">
            {visits.map((visit) => (
              <li key={visit.id}>{new Date(visit.checkedInAt).toLocaleDateString()} {clock(visit.checkedInAt)}{visit.checkedOutAt ? `–${clock(visit.checkedOutAt)}` : ""}{visit.facilityName ? ` · ${visit.facilityName}` : ""}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
