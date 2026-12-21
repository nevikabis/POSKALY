"use client";

import { useRef, useState } from "react";
import { CircleAlert } from "@/components/icons/filled/circle-alert";
import { CircleCheck } from "@/components/icons/filled/circle-check";
import { TriangleAlert } from "@/components/icons/filled/triangle-alert";
import { X } from "@/components/icons/i/x";
import type { LucideIcon } from "@/components/icons/types";
import { StatusMark } from "@/components/patterns/status-mark";
import { Button, PlainButton } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { WarningBanner } from "@/components/ui/warning-banner";
import type { StatusEntry } from "@/lib/status-registry";
import { describeApiError } from "@/lib/api/client";
import { b2b, money, num, PUBLIC } from "../b2b-api";
import { useB2bText } from "../b2b-text";
import { B2bPage, useB2b } from "./b2b-provider";

interface Row {
  row: number;
  sku: string;
  qty: number;
  check: "ready" | "not_found" | "short" | "rounded";
  productId: string | null;
  name: string | null;
  imageUrl: string | null;
  unitPrice: number | null;
  lineTotal: number | null;
  available: number | null;
  currency: string | null;
}

interface Checked {
  rows: Row[];
  errors: Array<{ row: number; message: string }>;
  ready: number;
  needLook: number;
}

const CHECK: Record<Row["check"], { family: StatusEntry["family"]; icon: LucideIcon }> = {
  ready: { family: "success", icon: CircleCheck },
  not_found: { family: "danger", icon: CircleAlert },
  short: { family: "warning", icon: TriangleAlert },
  rounded: { family: "warning", icon: TriangleAlert },
};

/**
 * CG3 W3-T10 (COM-B5): quick order: paste `SKU, quantity` lines or load a CSV, check them against the company's prices and stock,
 * fix the quantities, then add the good lines to the cart. Nothing is added until "Add lines to cart". Ctrl+Enter checks.
 */
export function B2bQuickOrder() {
  const bt = useB2bText();
  const b = useB2b();
  const [text, setText] = useState("");
  const [checked, setChecked] = useState<Checked | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const check = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const answer = await b2b<Checked>(`${PUBLIC}/quick-order/check`, { method: "POST", body: { text } });
      setChecked(answer);
      setRows(answer.rows);
    } catch (error) {
      setProblem(describeApiError(error, bt("quick.failed", "The lines could not be checked.")));
    } finally {
      setBusy(false);
    }
  };

  const addable = rows.filter((row) => row.productId && (row.check === "ready" || row.check === "short") && row.qty > 0);
  const add = async () => {
    setBusy(true);
    if (await b.addItems(addable.map((row) => ({ productId: row.productId!, qty: row.qty })))) {
      setText("");
      setChecked(null);
      setRows([]);
      b.openCart();
    }
    setBusy(false);
  };

  const template = () => {
    const blob = new Blob(["sku,quantity\nAB-7781,24\n"], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "quick-order-template.csv";
    link.click();
    URL.revokeObjectURL(url);
  };

  const word = (check: Row["check"], row: Row) =>
    check === "ready" ? bt("quick.ready", "Ready") : check === "not_found" ? bt("quick.notFound", "Not found") : check === "short" ? bt("quick.short", "Only {n} in stock · {m} back-ordered", { n: row.available ?? 0, m: Math.max(0, row.qty - (row.available ?? 0)) }) : bt("quick.rounded", "Rounded up to {n}", { n: row.qty });

  return (
    <B2bPage width="regular" title={bt("nav.quickOrder", "Quick order")}>
      <div className="flex flex-col gap-6" data-testid="b2b-quick-order">
        <header className="flex flex-col gap-1">
          <h1 className="text-title-1">{bt("nav.quickOrder", "Quick order")}</h1>
          <p className="text-body text-ink-2">{bt("quick.hint", "Paste SKUs and quantities, or upload a CSV.")}</p>
        </header>
        {!b.canOrder ? <WarningBanner>{bt("catalogue.viewerBanner", "Ask {name} for ordering access", { name: b.cart?.approval.approvers[0] ?? bt("catalogue.anApprover", "an approver") })}</WarningBanner> : null}
        <section className="flex flex-col gap-3 rounded-card border border-border bg-card p-5 shadow-card">
          <label htmlFor="b2b-quick-text" className="text-title-3">{bt("quick.paste", "Paste")}</label>
          <Textarea
            id="b2b-quick-text"
            rows={8}
            className="font-mono"
            placeholder="AB-7781, 24"
            value={text}
            disabled={!b.canOrder}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && text.trim()) {
                event.preventDefault();
                void (checked && addable.length > 0 ? add() : check());
              }
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={file}
              type="file"
              accept=".csv,text/csv,text/plain"
              className="sr-only"
              aria-label={bt("quick.upload", "Upload CSV")}
              onChange={async (event) => {
                const picked = event.target.files?.[0];
                if (picked && picked.size < 1_000_000) setText(await picked.text());
                event.target.value = "";
              }}
            />
            <Button variant="secondary" disabled={!b.canOrder} onClick={() => file.current?.click()}>{bt("quick.upload", "Upload CSV")}</Button>
            <Button variant="link" onClick={template}>{bt("quick.template", "Download a template")}</Button>
            <Button className="ms-auto" variant="secondary" disabled={busy || !text.trim() || !b.canOrder} onClick={() => void check()}>{busy && !checked ? bt("quick.checking", "Checking lines…") : bt("quick.check", "Check lines")}</Button>
          </div>
          {problem ? <p role="alert" className="text-small text-status-danger-ink">{problem}</p> : null}
        </section>

        {checked ? (
          <section className="flex flex-col gap-3 rounded-card border border-border bg-card p-5 shadow-card" aria-live="polite">
            <h2 className="text-title-3">{bt("quick.lines", "Lines")}</h2>
            {checked.errors.map((error) => (
              <p key={`${error.row}-${error.message}`} role="alert" className="text-small text-status-danger-ink">{error.message}</p>
            ))}
            <ul className="divide-y divide-border">
              {rows.map((row, index) => (
                <li key={`${row.row}-${row.sku}`} className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 py-3 sm:grid-cols-[7rem_1fr_6rem_8rem_auto_auto]">
                  <span className="font-mono text-small">{row.sku}</span>
                  <span className="min-w-0 truncate">{row.name ?? "–"}</span>
                  <Input
                    aria-label={bt("quick.quantity", "Quantity")}
                    type="number"
                    min={0}
                    step="any"
                    className="w-24 text-end tabular-nums"
                    value={row.qty}
                    disabled={!row.productId}
                    onChange={(event) => setRows((current) => current.map((item, at) => (at === index ? { ...item, qty: Number(event.target.value), check: item.available !== null && Number(event.target.value) > item.available ? "short" : item.check === "short" ? "ready" : item.check } : item)))}
                  />
                  <span className="text-end tabular-nums text-small text-ink-2">{row.unitPrice !== null ? `${money(row.unitPrice, row.currency)} × ${num(row.qty)}` : ""}</span>
                  <StatusMark entry={{ ...CHECK[row.check], labelKey: `cg3B2b.quick.${row.check}` }} look="cell" label={word(row.check, row)} />
                  <PlainButton type="button" aria-label={bt("quick.remove", "Remove line")} className="text-ink-3 hover:text-ink" onClick={() => setRows((current) => current.filter((_, at) => at !== index))}>
                    <X aria-hidden className="size-4" />
                  </PlainButton>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
              <p className="text-small text-ink-2">{bt("quick.summary", "{ready} ready · {look} need a look", { ready: addable.length, look: rows.length - addable.length })}</p>
              <Button disabled={busy || addable.length === 0} onClick={() => void add()}>{bt("quick.add", "Add {n} lines to cart", { n: addable.length })}</Button>
            </div>
          </section>
        ) : null}
      </div>
    </B2bPage>
  );
}
