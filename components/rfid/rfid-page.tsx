"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import type { LocationRow } from "@/lib/locations/locations";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { InventoryItemPicker } from "@/components/inventory/inventory-item-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { epcsOf } from "@/lib/rfid/epcs";

export { epcsOf };

type Tab = "register" | "count" | "gate";
type ReadResult = { reads: number; duplicates: number; lines: Array<{ productId: string; variantId: string | null; name: string; onHand: string; tagged: number; read: number; missing: string[] }>; elsewhere: Array<{ epc: string; name: string }>; unknownCount: number; invalid: string[] };
type Item = { productId: string; variantId: string | null; name: string };

/**
 * BT T3 Fashion (D-767): Inventory → RFID, at `/inventory/rfid` (a shared feature: Settings → Inventory "RFID"; a fashion
 * shop starts with it on). Register: a branch, an item (a product and its size and colour) and the EPCs a reader wrote or
 * read (`inventory.adjust`). Count: a read of a branch set against its stock (the tags in stock read and missing, tags of
 * elsewhere, unknown EPCs), put into an open stock count (`inventory.count`). Gate: the exit gate's latest alerts. A reader
 * file is a list of EPCs, one a line; each counts once however often it was read.
 */
export function RfidPage({ initialBranchId, canRegister, canCount }: { initialBranchId: string | null; canRegister: boolean; canCount: boolean }) {
  const t = useTranslations("rfid");
  const [tab, setTab] = useState<Tab>(canCount ? "count" : "gate");
  const [branches, setBranches] = useState<Array<{ id: string; name: string; isDefault: boolean }>>([]);
  const [branchId, setBranchId] = useState("");

  useEffect(() => {
    apiClient
      .get<{ locations: LocationRow[] }>("/api/v1/locations")
      .then((answer) => {
        const stocking = answer.locations.filter((row) => row.isActive && row.stocksInventory).map((row) => ({ id: row.id, name: row.name, isDefault: row.isDefault }));
        setBranches(stocking);
        setBranchId(stocking.find((row) => row.id === initialBranchId)?.id ?? stocking.find((row) => row.isDefault)?.id ?? stocking[0]?.id ?? "");
      })
      .catch(() => setBranches([]));
  }, [initialBranchId]);

  const tabs = ([canRegister ? "register" : null, canCount ? "count" : null, "gate"] as const).filter((entry): entry is Tab => entry !== null);
  return (
    <PageShell data-testid="rfid">
      <PageHeader title={t("title")} description={t("description")} />
      <div className="flex flex-wrap items-end gap-3">
        <div className="inline-flex rounded-md border border-line p-0.5" role="tablist" aria-label={t("title")}>
          {tabs.map((each) => (
            <Button key={each} type="button" role="tab" size="sm" variant={tab === each ? "secondary" : "ghost"} aria-selected={tab === each} onClick={() => setTab(each)}>
              {t(`tabs.${each}`)}
            </Button>
          ))}
        </div>
        <label className="space-y-1 text-xs">
          <span className="text-muted-foreground">{t("branch")}</span>
          <select aria-label={t("branch")} className="h-9 rounded-md border border-line bg-background px-2 text-sm" value={branchId} onChange={(event) => setBranchId(event.target.value)}>
            {branches.map((branch) => (
              <option key={branch.id} value={branch.id}>
                {branch.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {branchId ? tab === "register" ? <RegisterTab branchId={branchId} /> : tab === "count" ? <CountTab branchId={branchId} /> : <GateTab branchId={branchId} /> : null}
    </PageShell>
  );
}

function RegisterTab({ branchId }: { branchId: string }) {
  const t = useTranslations("rfid.register");
  const [item, setItem] = useState<Item | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  const epcs = epcsOf(text);
  async function register() {
    if (!item) return;
    setBusy(true);
    try {
      const done = await native(api.POST("/api/v1/rfid/tags", { body: { locationId: branchId, productId: item.productId, variantId: item.variantId, epcs } }));
      toast.success(t("done", { registered: done.registered, skipped: done.skipped, reused: done.reused }));
      setText("");
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3" data-rfid-register="">
      {item ? (
        <div className="flex items-center gap-2 text-sm">
          <span className="font-medium">{item.name}</span>
          <Button type="button" size="sm" variant="ghost" onClick={() => setItem(null)}>
            {t("change")}
          </Button>
        </div>
      ) : (
        <div className="max-w-[420px]">
          <InventoryItemPicker
            locationId={branchId}
            taken={new Set()}
            placeholder={t("findItem")}
            onPick={(row) => setItem({ productId: row.productId, variantId: row.variantId ?? null, name: [row.productName, row.variantName].filter(Boolean).join(" · ") })}
          />
        </div>
      )}
      <label className="block space-y-1 text-xs">
        <span className="text-muted-foreground">{t("epcs")}</span>
        <Textarea aria-label={t("epcs")} rows={6} value={text} placeholder="E2801160600002070000AA01" onChange={(event) => setText(event.target.value)} />
      </label>
      <Button type="button" disabled={busy || !item || epcs.length === 0} onClick={() => void register()} data-register-tags="">
        {t("submit", { count: epcs.length })}
      </Button>
    </section>
  );
}

function CountTab({ branchId }: { branchId: string }) {
  const t = useTranslations("rfid.count");
  const [text, setText] = useState("");
  const [result, setResult] = useState<ReadResult | null>(null);
  const [counts, setCounts] = useState<Array<{ id: string; number: string }>>([]);
  const [countId, setCountId] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setResult(null);
    apiClient
      .get<{ items: Array<{ id: string; number: string; status: string; location: { id: string } }> }>("/api/v1/inventory/counts", { query: { status: "counting", location: branchId, limit: 20 } })
      .then((answer) => {
        const open = (answer.items ?? []).filter((row) => row.status === "counting" && row.location.id === branchId).map((row) => ({ id: row.id, number: row.number }));
        setCounts(open);
        setCountId(open[0]?.id ?? "");
      })
      .catch(() => setCounts([]));
  }, [branchId]);

  const epcs = epcsOf(text);
  async function check() {
    setBusy(true);
    try {
      setResult((await native(api.POST("/api/v1/rfid/reads", { body: { locationId: branchId, epcs } }))) as unknown as ReadResult);
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }
  async function apply() {
    setBusy(true);
    try {
      const answer = await native(api.POST("/api/v1/rfid/counts/{id}", { params: { path: { id: countId } }, body: { epcs } }));
      toast.success(t("applied", { count: answer.taken }));
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3" data-rfid-count="">
      <label className="block space-y-1 text-xs">
        <span className="text-muted-foreground">{t("epcs")}</span>
        <Textarea aria-label={t("epcs")} rows={6} value={text} onChange={(event) => setText(event.target.value)} />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" disabled={busy || epcs.length === 0} onClick={() => void check()} data-check-read="">
          {t("check")}
        </Button>
        {counts.length ? (
          <>
            <select aria-label={t("countSheet")} className="h-9 rounded-md border border-line bg-background px-2 text-sm" value={countId} onChange={(event) => setCountId(event.target.value)}>
              {counts.map((count) => (
                <option key={count.id} value={count.id}>
                  {count.number}
                </option>
              ))}
            </select>
            <Button type="button" variant="outline" disabled={busy || epcs.length === 0 || !countId} onClick={() => void apply()} data-apply-count="">
              {t("apply")}
            </Button>
          </>
        ) : (
          <span className="text-xs text-ink-3">{t("noOpenCount")}</span>
        )}
      </div>
      {result ? (
        <div className="space-y-2 text-sm" data-read-result="">
          <p className="text-ink-3">{t("summary", { reads: result.reads, duplicates: result.duplicates, unknown: result.unknownCount })}</p>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-start text-xs text-muted-foreground">
                <th className="py-1 text-start">{t("item")}</th>
                <th className="py-1 text-end">{t("onHand")}</th>
                <th className="py-1 text-end">{t("tagged")}</th>
                <th className="py-1 text-end">{t("read")}</th>
                <th className="py-1 text-start">{t("missing")}</th>
              </tr>
            </thead>
            <tbody>
              {result.lines.map((line) => (
                <tr key={`${line.productId}|${line.variantId ?? ""}`} className="border-b border-line last:border-0">
                  <td className="py-1">{line.name}</td>
                  <td className="py-1 text-end tabular-nums">{line.onHand}</td>
                  <td className="py-1 text-end tabular-nums">{line.tagged}</td>
                  <td className={`py-1 text-end tabular-nums ${line.read < line.tagged ? "text-destructive" : ""}`}>{line.read}</td>
                  <td className="py-1 font-mono text-xs">{line.missing.join(" ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {result.elsewhere.length ? <p className="text-xs">{t("elsewhere", { list: result.elsewhere.map((tag) => `${tag.name} (${tag.epc})`).join(", ") })}</p> : null}
        </div>
      ) : null}
    </section>
  );
}

type GateEvent = { epc: string; name: string; readAt: string; outcome: string };

function GateTab({ branchId }: { branchId: string }) {
  const t = useTranslations("rfid.gate");
  const [items, setItems] = useState<GateEvent[] | null>(null);
  useEffect(() => {
    native(api.GET("/api/v1/rfid/gate", { params: { query: { locationId: branchId } } }))
      .then((answer) => setItems(answer.items))
      .catch(() => setItems([]));
  }, [branchId]);
  if (items === null) return null;
  if (items.length === 0) return <p className="text-small text-ink-3">{t("none")}</p>;
  return (
    <ul className="divide-y divide-line rounded-lg border border-line text-sm" data-gate-alerts="">
      {items.map((event) => (
        <li key={`${event.epc}-${event.readAt}`} className="flex flex-wrap gap-3 px-3 py-2">
          <span className="font-medium">{event.name || t("unknownItem")}</span>
          <span className="font-mono text-xs text-ink-3">{event.epc}</span>
          <span className="ms-auto text-xs text-ink-3">{new Date(event.readAt).toLocaleString()}</span>
        </li>
      ))}
    </ul>
  );
}
