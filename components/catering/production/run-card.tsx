"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { newKey, num, pPost, pPut, qty, type ProductionRun, type RunStatus } from "./production-api";

const TONE: Record<RunStatus, "neutral" | "info" | "success" | "danger"> = { planned: "info", issued: "neutral", closed: "success", void: "danger" };

/**
 * BT Catering C3 (D-807): one production run. Planned: the quantities can be typed (saved), made again from the plan, issued
 * (the ingredients leave stock once: the issue key is made once per click and kept for a retry of the same click) or voided
 * with a reason. Issued: what came back unused is typed and the run closed (a gain adjustment; the net cost goes to the
 * event's project). Closed and void runs are read only.
 */
export function RunCard({ run, onChanged }: { run: ProductionRun; onChanged: (run: ProductionRun) => void }) {
  const t = useFallbackTranslator(useTranslations());
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [voidReason, setVoidReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [issueKey, setIssueKey] = useState<string | null>(null);

  useEffect(() => setTyped({}), [run.id, run.status]);

  const statusWord: Record<RunStatus, string> = {
    planned: t("catering.c3.run.status.planned", "Planned"),
    issued: t("catering.c3.run.status.issued", "Issued"),
    closed: t("catering.c3.run.status.closed", "Closed"),
    void: t("catering.c3.run.status.void", "Void"),
  };

  const act = async (work: () => Promise<ProductionRun>, done: string) => {
    setBusy(true);
    try {
      onChanged(await work());
      toast.success(done);
    } catch (error) {
      toast.error(describeApiError(error, t("catering.c3.saveFailed", "It could not be saved")));
    } finally {
      setBusy(false);
    }
  };

  const typedLines = () =>
    run.lines.filter((line) => typed[line.id] !== undefined && typed[line.id] !== "").map((line) => ({ productId: line.productId, variantId: line.variantId, qty: num(typed[line.id]) }));

  const save = () => act(() => pPut<ProductionRun>(`/runs/${run.id}`, { lines: typedLines() }), t("catering.c3.run.saved", "Quantities saved"));
  const replan = () => act(() => pPut<ProductionRun>(`/runs/${run.id}`, { replan: true }), t("catering.c3.run.replanned", "Planned again from the menu"));
  const issue = () => {
    const key = issueKey ?? newKey();
    setIssueKey(key);
    const lines = typedLines().length
      ? run.lines.map((line) => ({ productId: line.productId, variantId: line.variantId, qty: typed[line.id] !== undefined && typed[line.id] !== "" ? num(typed[line.id]) : num(line.plannedQty) })).filter((line) => line.qty > 0)
      : null;
    return act(async () => {
      const answer = await pPost<ProductionRun>(`/runs/${run.id}/issue`, { lines }, key);
      setIssueKey(null);
      return answer;
    }, t("catering.c3.run.issuedDone", "Ingredients issued from stock"));
  };
  const close = () => act(() => pPost<ProductionRun>(`/runs/${run.id}/close`, { returns: typedLines() }), t("catering.c3.run.closedDone", "Run closed"));
  const voidRun = () => act(() => pPost<ProductionRun>(`/runs/${run.id}/void`, { reason: voidReason.trim() }), t("catering.c3.run.voidedDone", "Run voided"));

  const editable = (run.status === "planned" && run.can.change) || (run.status === "issued" && run.can.close);
  const inputLabel = run.status === "planned" ? t("catering.c3.run.planned", "Planned") : t("catering.c3.run.returned", "Came back");

  return (
    <article className="space-y-3 rounded-control border border-border p-3" data-testid="catering-production-run">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <p className="font-medium">
            {run.eventNumber} · {run.sessionName}
          </p>
          <p className="text-caption text-ink-3">
            {run.serveDate} · {run.location.name} · {t("catering.c3.guests", "Guests")} {run.guests} · {t("catering.c3.buffer", "Buffer")} {qty(run.bufferPercent)}%
          </p>
        </div>
        <Badge variant={TONE[run.status]}>{statusWord[run.status]}</Badge>
      </header>

      <div className="overflow-x-auto">
        <table className="w-full text-small">
          <thead className="text-start text-caption text-ink-3">
            <tr>
              <th className="py-1 pe-2">{t("catering.c3.ingredient", "Ingredient")}</th>
              <th className="py-1 pe-2 text-end">{t("catering.c3.run.planned", "Planned")}</th>
              <th className="py-1 pe-2 text-end">{t("catering.c3.run.issued", "Issued")}</th>
              <th className="py-1 pe-2 text-end">{t("catering.c3.run.returned", "Came back")}</th>
              <th className="py-1 pe-2 text-end">{t("catering.c3.run.used", "Used")}</th>
              {editable ? <th className="py-1 text-end">{inputLabel}</th> : null}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {run.lines.map((line) => (
              <tr key={line.id}>
                <td className="py-1 pe-2">{line.name}</td>
                <td className="py-1 pe-2 text-end tabular-nums">{qty(line.plannedQty)} {line.unitSymbol}</td>
                <td className="py-1 pe-2 text-end tabular-nums">{qty(line.issuedQty)}</td>
                <td className="py-1 pe-2 text-end tabular-nums">{qty(line.returnedQty)}</td>
                <td className="py-1 pe-2 text-end tabular-nums">{qty(line.usedQty)}</td>
                {editable ? (
                  <td className="py-1 text-end">
                    <Input
                      className="ms-auto h-8 w-24 text-end"
                      inputMode="decimal"
                      aria-label={`${inputLabel} ${line.name}`}
                      placeholder={run.status === "planned" ? qty(line.plannedQty) : "0"}
                      value={typed[line.id] ?? ""}
                      onChange={(event) => setTyped((before) => ({ ...before, [line.id]: event.target.value }))}
                    />
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {run.status !== "planned" && run.status !== "void" ? (
        <p className="text-caption text-ink-3">
          {t("catering.c3.run.cost", "Issued cost")} {num(run.issuedCost).toFixed(2)} · {t("catering.c3.run.returnedCost", "Returned")} {num(run.returnedCost).toFixed(2)} · {t("catering.c3.run.netCost", "Net food cost")} {num(run.netCost).toFixed(2)}
        </p>
      ) : null}
      {run.voidReason ? <p className="text-caption text-ink-3">{run.voidReason}</p> : null}

      <footer className="flex flex-wrap items-center gap-2">
        {run.status === "planned" && run.can.change ? (
          <>
            <Button size="sm" variant="outline" disabled={busy} onClick={save}>{t("catering.c3.run.save", "Save quantities")}</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={replan}>{t("catering.c3.run.replan", "Plan again")}</Button>
          </>
        ) : null}
        {run.can.issue ? <Button size="sm" disabled={busy} onClick={issue}>{t("catering.c3.run.issue", "Issue ingredients")}</Button> : null}
        {run.can.close ? <Button size="sm" disabled={busy} onClick={close}>{t("catering.c3.run.close", "Close with returns")}</Button> : null}
        {run.can.void ? (
          <span className="flex items-center gap-2">
            <Input className="h-8 w-48" aria-label={t("catering.c3.run.voidReason", "Why void")} placeholder={t("catering.c3.run.voidReason", "Why void")} value={voidReason} onChange={(event) => setVoidReason(event.target.value)} />
            <Button size="sm" variant="ghost" disabled={busy || !voidReason.trim()} onClick={voidRun}>{t("catering.c3.run.void", "Void")}</Button>
          </span>
        ) : null}
      </footer>
    </article>
  );
}
