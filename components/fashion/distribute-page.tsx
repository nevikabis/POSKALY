"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { distributeByRatio, parseRatio } from "@/lib/fashion/size-ratio";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { GitFork } from "@/components/icons/i/git-fork";
import { Shirt } from "@/components/icons/i/shirt";
import { ActionBar } from "@/components/common/action-bar";
import { EmptyState } from "@/components/common/empty-state";
import { SearchField } from "@/components/common/filters-bar";
import { IconTile } from "@/components/common/icon-tile";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { RecordCell, RecordEnd, RecordLead, RecordList, RecordRows, RECORD_ROW, type RecordColumn } from "@/components/common/record-list";
import Link from "@/components/language/link";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { availableAt, styleMatrix, type FashionStyle } from "@/lib/fashion/fashion-view";
import { cn } from "@/lib/utils";

type Candidate = { _id: string; name: string; stock?: number; variantCount?: number };

/** How many styles the page offers before anything is typed, and how many products it reads to find them. */
const OFFERED = 10;
const READ = 60;

/**
 * BT T2 Fashion (D-766): Inventory → Distribute by size, at `/inventory/distribute` (a fashion shop's alone,
 * `inventory.transfer`). A style's pieces at one branch (all of what is available, or typed per size and colour) are split
 * over the other branches by their ratio (1:1, 2:1…), every size apart, whole pieces that add up (the largest-remainder
 * split the server checks). The grid shows each branch's pieces by size and what is left here; Create makes one transfer per
 * branch, as a draft or ready to ship, with one Idempotency-Key for the whole send (a retry makes only what is missing).
 *
 * POS-107 1D2: three steps on one page (style, from, send), the styles with most stock offered at once; the branches are the rows
 * of the grid and the sizes its columns, with a total at the end and "left here" at the foot (red below 0); one branch only says so.
 * What is sent and the checks on it are as before.
 */
export function DistributePage({ initialBranchId }: { initialBranchId: string | null }) {
  const t = useTranslations("fashion.distribute");
  const [term, setTerm] = useState("");
  const [found, setFound] = useState<Candidate[] | null>(null);
  const [offered, setOffered] = useState<Candidate[] | null>(null);
  const [branchCount, setBranchCount] = useState<number | null>(null);
  const [style, setStyle] = useState<FashionStyle | null>(null);
  const [from, setFrom] = useState<string>("");
  const [send, setSend] = useState<Record<string, string>>({});
  const [weights, setWeights] = useState<Record<string, string>>({});
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<Array<{ number: string; to: string; pieces: number }> | null>(null);
  const requestKey = useRef("");

  useEffect(() => {
    let live = true;
    apiClient
      .get<{ locations?: Array<{ isActive: boolean; stocksInventory: boolean }> }>("/api/v1/locations")
      .then((answer) => live && setBranchCount((answer.locations ?? []).filter((row) => row.isActive && row.stocksInventory).length || null))
      .catch(() => live && setBranchCount(null));
    apiClient
      .get<{ items: Candidate[] }>("/api/v1/products", { query: { limit: READ, status: "active", kind: "stock" } })
      .then((answer) => live && setOffered((answer.items ?? []).filter((item) => (item.variantCount ?? 0) > 1).sort((a, b) => (b.stock ?? 0) - (a.stock ?? 0)).slice(0, OFFERED)))
      .catch(() => live && setOffered([]));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!term.trim()) return setFound(null);
    const timer = setTimeout(() => {
      apiClient
        .get<{ items: Candidate[] }>("/api/v1/products", { query: { limit: 8, status: "active", kind: "stock", search: term.trim() } })
        .then((answer) => setFound(answer.items ?? []))
        .catch(() => setFound([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [term]);

  async function pick(productId: string, fresh = true) {
    setFound(null);
    setTerm("");
    if (fresh) setMade(null);
    try {
      const read = (await native(api.GET("/api/v1/fashion/styles/{id}", { params: { path: { id: productId }, query: {} } }))) as FashionStyle;
      setStyle(read);
      const source = read.branches.find((branch) => branch.locationId === initialBranchId) ?? read.branches[0];
      choose(read, source?.locationId ?? "");
    } catch (error) {
      setStyle(null);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }

  function choose(read: FashionStyle, locationId: string) {
    setFrom(locationId);
    const here = availableAt(read, locationId);
    setSend(Object.fromEntries(read.variants.map((variant) => [variant.id, String(here.get(variant.id) ?? 0)])));
    setWeights(Object.fromEntries(read.branches.filter((branch) => branch.locationId !== locationId).map((branch) => [branch.locationId, "1"])));
    requestKey.current = crypto.randomUUID();
  }

  const matrix = useMemo(() => (style ? styleMatrix(style) : null), [style]);
  const available = useMemo(() => (style ? availableAt(style, from) : new Map<string, number>()), [style, from]);
  const targets = style?.branches.filter((branch) => branch.locationId !== from) ?? [];
  const pieces = (variantId: string) => {
    const value = Number(send[variantId] ?? 0);
    return Number.isInteger(value) && value > 0 ? value : 0;
  };
  const overAvailable = style?.variants.some((variant) => pieces(variant.id) > (available.get(variant.id) ?? 0)) ?? false;
  const branchWeights = targets.map((branch) => ({ locationId: branch.locationId, weight: Number(weights[branch.locationId] ?? 0) }));
  const weightsOk = parseRatio(branchWeights.map((branch) => (Number.isFinite(branch.weight) && branch.weight >= 0 ? branch.weight : -1)).join(":")) !== null;
  const plan = useMemo(() => {
    if (!style || !weightsOk) return [];
    return distributeByRatio({ pieces: style.variants.map((variant) => ({ variantId: variant.id, quantity: pieces(variant.id) })), branches: branchWeights });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [style, send, weights, from, weightsOk]);
  const total = plan.reduce((sum, branch) => sum + branch.lines.reduce((lines, line) => lines + line.quantity, 0), 0);

  // The grid's columns are the sizes: each variant belongs to one.
  const sizes = matrix?.sizes ?? [];
  const sizeOfVariant = useMemo(() => {
    const map = new Map<string, number>();
    matrix?.rows.forEach((row) => row.cells.forEach((cell, index) => cell && map.set(cell._id, index)));
    return map;
  }, [matrix]);
  const bySize = (lines: ReadonlyArray<{ variantId: string; quantity: number }>) => {
    const sums = sizes.map(() => 0);
    for (const line of lines) {
      const at = sizeOfVariant.get(line.variantId);
      if (at !== undefined) sums[at] = (sums[at] ?? 0) + line.quantity;
    }
    return sums;
  };
  const sentBySize = bySize(plan.flatMap((branch) => branch.lines));
  const hereBySize = bySize((style?.variants ?? []).map((variant) => ({ variantId: variant.id, quantity: available.get(variant.id) ?? 0 })));
  const leftBySize = hereBySize.map((have, index) => have - (sentBySize[index] ?? 0));

  async function create() {
    if (!style || plan.length === 0) return;
    setBusy(true);
    try {
      const answer = await native(
        api.POST("/api/v1/fashion/distributions", {
          params: { header: { "Idempotency-Key": requestKey.current } },
          body: { productId: style.productId, fromLocationId: from, branches: plan, status: ready ? "ready_to_ship" : "draft" },
        }),
      );
      const names = new Map(style.branches.map((branch) => [branch.locationId, branch.name]));
      setMade(answer.transfers.map((transfer: { number: string; toLocationId: string; pieces: number }) => ({ number: transfer.number, to: names.get(transfer.toLocationId) ?? "", pieces: transfer.pieces })));
      toast.success(t("created", { count: answer.transfers.length }));
      // The stock read again for the next send.
      await pick(style.productId, false);
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  const columns: RecordColumn[] = [
    { key: "style", head: t("styleColumn"), width: "minmax(0,1fr)" },
    { key: "stock", head: t("stockColumn"), width: "9rem", end: true },
  ];
  const candidates = term.trim() ? found : offered;
  const head = (number: number, title: string, action?: React.ReactNode) => (
    <CardHeader className="min-h-9 items-center">
      <CardTitle>
        <span className="me-2 inline-flex size-6 items-center justify-center rounded-full bg-muted text-caption tabular-nums text-ink-2" aria-hidden>{number}</span>
        {title}
      </CardTitle>
      {action ? <CardAction>{action}</CardAction> : null}
    </CardHeader>
  );
  const cellClass = "px-1.5 py-1 text-center align-top";
  const stickyStart = "sticky start-0 z-[1] bg-card pe-3 text-start";

  return (
    <PageShell data-testid="distribute-by-size">
      <PageHeader title={t("title")} description={t("description")} />

      {branchCount !== null && branchCount < 2 ? (
        <EmptyState
          kind="empty"
          icon={<GitFork />}
          title={t("oneBranchTitle")}
          description={t("oneBranchHelp")}
          primary={
            <Button asChild variant="secondary">
              <Link href="/settings/branches">{t("oneBranchAction")}</Link>
            </Button>
          }
        />
      ) : (
        <div className="space-y-4">
          {made ? (
            <Alert variant="success" data-made="">
              <CircleCheck aria-hidden />
              <div>
                {made.map((transfer) => (
                  <div key={transfer.number}>{t("madeLine", { number: transfer.number, branch: transfer.to, pieces: transfer.pieces })}</div>
                ))}
              </div>
            </Alert>
          ) : null}

          <Card>
            {head(1, t("stepStyle"), style ? <Button type="button" size="sm" variant="secondary" onClick={() => { setStyle(null); setMade(null); }}>{t("change")}</Button> : undefined)}
            <CardContent className="space-y-3">
              {style ? (
                <div className="flex items-center gap-3">
                  <IconTile icon={<Shirt />} />
                  <div className="min-w-0">
                    <h2 className="truncate text-body font-semibold text-ink">{style.name}</h2>
                    <p className="truncate text-caption text-ink-3">{t("styleFacts", { count: [...available.values()].reduce((sum, quantity) => sum + quantity, 0), variants: style.variants.length })}</p>
                  </div>
                </div>
              ) : (
                <>
                  <SearchField label={t("findStyle")} value={term} onChange={setTerm} className="sm:w-96" />
                  {candidates === null ? (
                    <div aria-busy="true"><Skeleton className="h-24 w-full" /></div>
                  ) : candidates.length === 0 ? (
                    <EmptyState kind={term.trim() ? "filtered" : "empty"} variant="inline" title={term.trim() ? t("noStyle") : t("noStyles")} />
                  ) : (
                    <RecordList columns={columns}>
                      <RecordRows>
                        {candidates.map((item) => (
                          <li key={item._id}>
                            <button type="button" className={cn(RECORD_ROW, "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset")} onClick={() => void pick(item._id)}>
                              <RecordLead mark={<IconTile size="sm" icon={<Shirt />} />}>
                                <span className="block truncate text-body font-semibold text-ink">{item.name}</span>
                              </RecordLead>
                              <RecordCell end className="tabular-nums text-ink">{item.stock ?? ""}</RecordCell>
                              <RecordEnd className="@3xl/records:hidden">
                                <span className="text-body tabular-nums text-ink">{item.stock ?? ""}</span>
                              </RecordEnd>
                            </button>
                          </li>
                        ))}
                      </RecordRows>
                    </RecordList>
                  )}
                </>
              )}
            </CardContent>
          </Card>

          {style && matrix ? (
            <>
              <Card>
                {head(2, t("stepFrom"))}
                <CardContent>
                  <NativeSelect aria-label={t("from")} className="sm:w-72" value={from} onChange={(event) => choose(style, event.target.value)}>
                    {style.branches.map((branch) => (
                      <option key={branch.locationId} value={branch.locationId}>
                        {branch.name}
                      </option>
                    ))}
                  </NativeSelect>
                </CardContent>
              </Card>

              <Card>
                {head(3, t("stepSend"))}
                <CardContent className="space-y-6">
                  <section className="space-y-2">
                    <h3 className="text-body font-semibold text-ink">{t("toSend")}</h3>
                    <div className="overflow-x-auto">
                      <table className="border-separate border-spacing-0 text-small" aria-label={t("toSend")}>
                        <thead>
                          <tr>
                            {matrix.rowName ? <th className={cn(cellClass, stickyStart, "text-caption font-medium text-ink-3")}>{matrix.rowName}</th> : null}
                            {matrix.sizes.map((size) => (
                              <th key={size} className={cn(cellClass, "text-caption font-semibold text-ink")}>{size}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {matrix.rows.map((row) => (
                            <tr key={row.label}>
                              {matrix.rowName ? <th className={cn(cellClass, stickyStart, "font-medium text-ink")}>{row.label}</th> : null}
                              {row.cells.map((cell, index) =>
                                cell ? (
                                  <td key={cell._id} className={cellClass}>
                                    <Input
                                      aria-label={t("piecesOf", { name: [row.label, matrix.sizes[index]].filter(Boolean).join(" ") })}
                                      className="w-16 min-w-0 text-center tabular-nums"
                                      inputMode="numeric"
                                      value={send[cell._id] ?? "0"}
                                      onChange={(event) => setSend({ ...send, [cell._id]: event.target.value })}
                                    />
                                    <div className={cn("mt-0.5 text-caption tabular-nums", pieces(cell._id) > (available.get(cell._id) ?? 0) ? "text-status-danger-ink" : "text-ink-3")}>
                                      {t("ofAvailable", { count: available.get(cell._id) ?? 0 })}
                                    </div>
                                  </td>
                                ) : (
                                  <td key={index} className={cn(cellClass, "text-ink-3")} />
                                ),
                              )}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {overAvailable ? <p className="text-caption text-status-danger-ink" role="alert">{t("overAvailable")}</p> : null}
                  </section>

                  <section className="space-y-2" data-preview="">
                    <h3 className="text-body font-semibold text-ink">{t("ratio")}</h3>
                    {/* D-801: with one branch there is nowhere to send: say so, rather than an empty row. */}
                    {targets.length === 0 ? (
                      <Alert variant="warning" data-no-other-branch="">{t("noOtherBranch")}</Alert>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full border-separate border-spacing-0 text-small" aria-label={t("preview", { count: total })}>
                          <thead>
                            <tr>
                              <th className={cn(cellClass, stickyStart, "text-caption font-medium text-ink-3")}>{t("branchColumn")}</th>
                              <th className={cn(cellClass, "text-caption font-medium text-ink-3")}>{t("shareColumn")}</th>
                              {sizes.map((size) => (
                                <th key={size} className={cn(cellClass, "text-caption font-semibold text-ink")}>{size}</th>
                              ))}
                              <th className={cn(cellClass, "text-end text-caption font-semibold text-ink")}>{t("totalColumn")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {targets.map((branch) => {
                              const lines = plan.find((entry) => entry.locationId === branch.locationId)?.lines ?? [];
                              const row = bySize(lines);
                              return (
                                <tr key={branch.locationId} className="border-t border-border" data-preview-branch={branch.name}>
                                  <th className={cn(cellClass, stickyStart, "border-t border-border font-medium text-ink")}>{branch.name}</th>
                                  <td className={cn(cellClass, "border-t border-border")}>
                                    <Input
                                      aria-label={t("weightOf", { branch: branch.name })}
                                      className="w-16 min-w-0 text-center"
                                      inputMode="decimal"
                                      value={weights[branch.locationId] ?? "0"}
                                      onChange={(event) => setWeights({ ...weights, [branch.locationId]: event.target.value })}
                                    />
                                  </td>
                                  {row.map((count, index) => (
                                    <td key={index} className={cn(cellClass, "border-t border-border tabular-nums", count === 0 && "text-ink-3")} data-size={sizes[index]}>{count}</td>
                                  ))}
                                  <td className={cn(cellClass, "border-t border-border text-end font-semibold tabular-nums text-ink")}>{row.reduce((sum, count) => sum + count, 0)}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                          <tfoot>
                            <tr data-left-here="">
                              <th className={cn(cellClass, stickyStart, "border-t border-border-strong text-ink-2")} colSpan={2}>{t("leftHere")}</th>
                              {leftBySize.map((count, index) => (
                                <td key={index} className={cn(cellClass, "border-t border-border-strong tabular-nums", count < 0 ? "font-semibold text-status-danger-ink" : "text-ink-2")} data-size={sizes[index]}>{count}</td>
                              ))}
                              <td className={cn(cellClass, "border-t border-border-strong text-end tabular-nums", leftBySize.reduce((sum, count) => sum + count, 0) < 0 ? "font-semibold text-status-danger-ink" : "text-ink-2")}>{leftBySize.reduce((sum, count) => sum + count, 0)}</td>
                            </tr>
                          </tfoot>
                        </table>
                      </div>
                    )}
                    {!weightsOk ? <p className="text-caption text-status-danger-ink" role="alert">{t("badRatio")}</p> : null}
                  </section>
                </CardContent>
              </Card>

              <ActionBar
                note={
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
                    <span>{plan.length === 0 ? t("nothing") : t("sendNote", { pieces: total, branches: plan.length })}</span>
                    <span className="flex items-center gap-2">
                      <Checkbox id="distribute-ready" checked={ready} onCheckedChange={setReady} />
                      <Label htmlFor="distribute-ready" className="text-small">{t("readyToShip")}</Label>
                    </span>
                  </div>
                }
              >
                <Button type="button" className="max-sm:h-11" disabled={busy || plan.length === 0 || overAvailable || !weightsOk} onClick={() => void create()} data-create-transfers="">
                  {t("create", { count: plan.length })}
                </Button>
              </ActionBar>
            </>
          ) : null}
        </div>
      )}
    </PageShell>
  );
}
