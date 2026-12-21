"use client";

import { useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import {
  getClaimReconciliation,
  listBranchChoices,
  listClaims,
  listCodes,
  listImports,
  listPools,
  newRequestKey,
  openClaim,
  recoverClaim,
  rejectClaim,
  replaceCode,
  type ClaimStatus,
  type CodeRow,
  type PoolImport,
  type SupplierClaim,
} from "./digital-client";
import { DigitalTabs, ErrorView, LoadingRows, PAGE_CLASS } from "./parts";
import { formatWhen, num, useLoad } from "./use-load";

/** The English of each claim status (the catalogue key `btDg.claim.<status>`). */
export const CLAIM_STATUS_WORDS: Record<ClaimStatus, string> = { open: "Open", partly_settled: "Partly settled", settled: "Settled", rejected: "Rejected" };

/** A batch can be claimed from when it names a supplier and is not itself a claim's replacement codes (pure). */
export function claimableBatches(imports: readonly PoolImport[]): PoolImport[] {
  return imports.filter((row) => row.supplierId !== null && row.claimId === null);
}

/** The defective codes of one batch (pure). */
export function defectiveOf(codes: readonly CodeRow[], importId: string): CodeRow[] {
  return codes.filter((code) => code.status === "defective" && code.importId === importId);
}

/**
 * BT T5 Digital Goods (D-762): Products → Digital goods → Claims (`digital.claims`, a digital goods shop's). Replace a code a
 * customer says does not work (the delivery's id from the Fulfilment log; a new code of the same pool goes out at once); claim a
 * batch's defective codes from its supplier; record what the supplier gives back (replacement codes or money) or that they
 * refused; and the reconciliation: claimed, recovered, outstanding, by supplier.
 */
export function ClaimsPage() {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const fp = useCurrencyFormatter();
  const money = (value: string) => fp(num(value));
  const [claims, reloadClaims] = useLoad(() => listClaims(), [], tSafe("cg3Dg.errorTitle", "Could not load this"));
  const [reconciliation, reloadReconciliation] = useLoad(() => getClaimReconciliation(), [], tSafe("cg3Dg.errorTitle", "Could not load this"));
  const reload = () => {
    reloadClaims();
    reloadReconciliation();
  };

  // Replace a code.
  const [deliveryId, setDeliveryId] = useState("");
  const [replaceReason, setReplaceReason] = useState("");
  const [replaceKey, setReplaceKey] = useState(() => newRequestKey("rep"));
  const [busy, setBusy] = useState<string | null>(null);

  async function replace() {
    if (!deliveryId.trim() || !replaceReason.trim()) return;
    setBusy("replace");
    try {
      const done = await replaceCode(deliveryId.trim(), { reason: replaceReason.trim(), idempotencyKey: replaceKey });
      toast.success(tSafe("btDg.replace.done", "{old} replaced by {new}: it is on its way to the customer", { old: done.oldCode.mask, new: done.newCode.mask }));
      setDeliveryId("");
      setReplaceReason("");
      setReplaceKey(newRequestKey("rep"));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("btDg.replace.failed", "The code was not replaced")));
    } finally {
      setBusy(null);
    }
  }

  // Open a claim.
  const [pools, setPools] = useState<Array<{ id: string; name: string }>>([]);
  const [poolId, setPoolId] = useState("");
  const [batches, setBatches] = useState<PoolImport[]>([]);
  const [poolCodes, setPoolCodes] = useState<CodeRow[]>([]);
  const [importId, setImportId] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [claimAmount, setClaimAmount] = useState("");
  const [claimNote, setClaimNote] = useState("");

  useEffect(() => {
    listPools()
      .then((page) => setPools(page.items.map((pool) => ({ id: pool.id, name: pool.name }))))
      .catch(() => setPools([]));
  }, []);
  useEffect(() => {
    setImportId("");
    setPicked(new Set());
    if (!poolId) return;
    Promise.all([listImports(poolId), listCodes(poolId, { status: "defective" })])
      .then(([imports, codes]) => {
        setBatches(claimableBatches(imports.items));
        setPoolCodes(codes.items);
      })
      .catch((error) => toast.error(describeApiError(error, tSafe("cg3Dg.errorTitle", "Could not load this"))));
  }, [poolId, tSafe]);
  const defective = useMemo(() => (importId ? defectiveOf(poolCodes, importId) : []), [poolCodes, importId]);

  async function open() {
    if (!importId || picked.size === 0) return;
    setBusy("open");
    try {
      await openClaim({ importId, codeIds: [...picked], amount: claimAmount.trim() || null, note: claimNote.trim() || null, idempotencyKey: newRequestKey("claim") });
      toast.success(tSafe("btDg.claim.opened", "Claim sent to the supplier"));
      setPicked(new Set());
      setClaimAmount("");
      setClaimNote("");
      setPoolCodes((codes) => codes.filter((code) => !picked.has(code.id)));
      reload();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("btDg.claim.openFailed", "The claim was not made")));
    } finally {
      setBusy(null);
    }
  }

  // Recover or reject.
  const [recovering, setRecovering] = useState<SupplierClaim | null>(null);
  const [kind, setKind] = useState<"money" | "codes">("money");
  const [amount, setAmount] = useState("");
  const [branches, setBranches] = useState<Array<{ id: string; name: string }>>([]);
  const [branchId, setBranchId] = useState("");
  const [method, setMethod] = useState("");
  const [codesText, setCodesText] = useState("");
  const [recoverKey, setRecoverKey] = useState(() => newRequestKey("rec"));
  const [rejecting, setRejecting] = useState<SupplierClaim | null>(null);
  const [rejectReason, setRejectReason] = useState("");

  useEffect(() => {
    if (!recovering || branches.length > 0) return;
    listBranchChoices()
      .then((rows) => {
        setBranches(rows);
        setBranchId((current) => current || rows[0]?.id || "");
      })
      .catch(() => setBranches([]));
  }, [recovering, branches.length]);

  async function recover() {
    if (!recovering) return;
    setBusy(recovering.id);
    try {
      await recoverClaim(
        recovering.id,
        kind === "money" ? { kind: "money", amount: amount.trim(), locationId: branchId, method: method.trim() || null, idempotencyKey: recoverKey } : { kind: "codes", text: codesText, idempotencyKey: recoverKey },
      );
      toast.success(tSafe("btDg.claim.recovered", "Recorded what the supplier gave back"));
      setRecovering(null);
      setAmount("");
      setCodesText("");
      setRecoverKey(newRequestKey("rec"));
      reload();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("btDg.claim.recoverFailed", "It was not recorded")));
    } finally {
      setBusy(null);
    }
  }

  async function reject() {
    if (!rejecting || !rejectReason.trim()) return;
    setBusy(rejecting.id);
    try {
      await rejectClaim(rejecting.id, rejectReason.trim());
      toast.success(tSafe("btDg.claim.rejectedDone", "Claim closed as refused"));
      setRejecting(null);
      setRejectReason("");
      reload();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("btDg.claim.rejectFailed", "The claim was not closed")));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className={PAGE_CLASS} data-testid="digital-claims-page">
      <PageHeader title={tSafe("cg3Dg.title", "Digital goods")} description={tSafe("cg3Dg.description", "Codes, downloads and top-ups delivered after a sale.")} />
      <DigitalTabs active="claims" />

      <Card data-testid="claims-reconciliation">
        <CardHeader>
          <CardTitle>{tSafe("btDg.reconcile.title", "Supplier claims")}</CardTitle>
          <CardDescription>{tSafe("btDg.reconcile.help", "What was claimed for defective codes, what came back and what is still owed.")}</CardDescription>
        </CardHeader>
        <CardContent>
          {reconciliation.state === "loading" ? (
            <LoadingRows rows={2} />
          ) : reconciliation.state === "error" ? (
            <ErrorView message={reconciliation.message} onRetry={reloadReconciliation} />
          ) : (
            <div className="space-y-4">
              <dl className="grid gap-4 sm:grid-cols-4">
                {(
                  [
                    ["claimed", tSafe("btDg.reconcile.claimed", "Claimed")],
                    ["recovered", tSafe("btDg.reconcile.recovered", "Recovered")],
                    ["outstanding", tSafe("btDg.reconcile.outstanding", "Outstanding")],
                    ["writtenOff", tSafe("btDg.reconcile.writtenOff", "Written off")],
                  ] as const
                ).map(([key, label]) => (
                  <div key={key}>
                    <dt className="text-small text-ink-2">{label}</dt>
                    <dd className="text-heading tabular-nums">{money(reconciliation.data.totals[key])}</dd>
                  </div>
                ))}
              </dl>
              {reconciliation.data.suppliers.length > 0 ? (
                <table className="w-full text-body">
                  <thead className="text-small text-ink-2">
                    <tr>
                      <th className="px-3 py-2 text-start font-medium">{tSafe("btDg.import.supplier", "Supplier")}</th>
                      <th className="px-3 py-2 text-end font-medium">{tSafe("btDg.reconcile.claimed", "Claimed")}</th>
                      <th className="px-3 py-2 text-end font-medium">{tSafe("btDg.reconcile.codes", "Codes back")}</th>
                      <th className="px-3 py-2 text-end font-medium">{tSafe("btDg.reconcile.money", "Money back")}</th>
                      <th className="px-3 py-2 text-end font-medium">{tSafe("btDg.reconcile.outstanding", "Outstanding")}</th>
                      <th className="px-3 py-2 text-end font-medium">{tSafe("btDg.reconcile.payable", "We owe them")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reconciliation.data.suppliers.map((row) => (
                      <tr key={row.supplierId} className="border-t border-border">
                        <td className="px-3 py-2">{row.supplierName ?? "—"}</td>
                        <td className="px-3 py-2 text-end tabular-nums">{money(row.claimed)}</td>
                        <td className="px-3 py-2 text-end tabular-nums">{money(row.recoveredCodes)}</td>
                        <td className="px-3 py-2 text-end tabular-nums">{money(row.recoveredMoney)}</td>
                        <td className="px-3 py-2 text-end tabular-nums">{money(row.outstanding)}</td>
                        <td className="px-3 py-2 text-end tabular-nums">{money(row.payable)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : null}
            </div>
          )}
        </CardContent>
      </Card>

      <Card data-testid="replace-card">
        <CardHeader>
          <CardTitle>{tSafe("btDg.replace.title", "Replace a code that does not work")}</CardTitle>
          <CardDescription>{tSafe("btDg.replace.help", "Copy the delivery's id from the Fulfilment log. The old code is marked defective and a new one from the same pool is sent to the customer.")}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-[1fr_2fr_auto] sm:items-end">
          <div className="space-y-1.5">
            <Label htmlFor="replace-delivery">{tSafe("btDg.replace.delivery", "Delivery id")}</Label>
            <Input id="replace-delivery" value={deliveryId} maxLength={24} onChange={(event) => setDeliveryId(event.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="replace-reason">{tSafe("btDg.replace.reason", "What is wrong")}</Label>
            <Input id="replace-reason" value={replaceReason} maxLength={300} placeholder={tSafe("btDg.replace.reasonHelp", "Already redeemed, invalid region…")} onChange={(event) => setReplaceReason(event.target.value)} />
          </div>
          <Button onClick={() => void replace()} disabled={busy === "replace" || !deliveryId.trim() || !replaceReason.trim()} data-testid="replace-run">
            {tSafe("btDg.replace.run", "Replace")}
          </Button>
        </CardContent>
      </Card>

      <Card data-testid="claim-open-card">
        <CardHeader>
          <CardTitle>{tSafe("btDg.claim.openTitle", "Claim defective codes from the supplier")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="claim-pool">{tSafe("cg3Dg.tabs.pools", "Code pools")}</Label>
              <NativeSelect id="claim-pool" value={poolId} onChange={(event) => setPoolId(event.target.value)}>
                <option value="">{tSafe("btDg.claim.choosePool", "Choose a pool")}</option>
                {pools.map((pool) => (
                  <option key={pool.id} value={pool.id}>
                    {pool.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="claim-batch">{tSafe("btDg.claim.batch", "Batch")}</Label>
              <NativeSelect id="claim-batch" value={importId} disabled={!poolId} onChange={(event) => { setImportId(event.target.value); setPicked(new Set()); }}>
                <option value="">{tSafe("btDg.claim.chooseBatch", "Choose a batch with a supplier")}</option>
                {batches.map((batch) => (
                  <option key={batch.id} value={batch.id}>
                    {`${batch.batchRef ?? formatWhen(batch.at, locale, false)} · ${batch.supplierName ?? ""}`}
                  </option>
                ))}
              </NativeSelect>
            </div>
          </div>
          {importId ? (
            defective.length === 0 ? (
              <p className="text-small text-ink-2">{tSafe("btDg.claim.noDefective", "No defective codes in this batch: replace a code first.")}</p>
            ) : (
              <ul className="divide-y divide-border rounded-card border border-border">
                {defective.map((code) => (
                  <li key={code.id} className="flex items-center gap-3 px-3 py-2">
                    <Checkbox
                      id={`claim-code-${code.id}`}
                      checked={picked.has(code.id)}
                      onCheckedChange={(on) => setPicked((old) => { const next = new Set(old); if (on) next.add(code.id); else next.delete(code.id); return next; })}
                    />
                    <label htmlFor={`claim-code-${code.id}`} className="flex-1 font-mono text-small">
                      {code.mask}
                    </label>
                    <span className="text-small text-ink-2">{code.defectReason ?? ""}</span>
                    <span className="text-small tabular-nums">{code.unitCost === null ? tSafe("btDg.import.costUnknown", "Unknown") : money(code.unitCost)}</span>
                  </li>
                ))}
              </ul>
            )
          ) : null}
          <div className="grid gap-3 sm:grid-cols-[12rem_1fr_auto] sm:items-end">
            <div className="space-y-1.5">
              <Label htmlFor="claim-amount">{tSafe("btDg.claim.amount", "Amount claimed")}</Label>
              <Input id="claim-amount" inputMode="decimal" value={claimAmount} placeholder={tSafe("btDg.claim.amountHelp", "The codes' cost")} onChange={(event) => setClaimAmount(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="claim-note">{tSafe("btDg.claim.note", "Note")}</Label>
              <Input id="claim-note" value={claimNote} maxLength={500} onChange={(event) => setClaimNote(event.target.value)} />
            </div>
            <Button onClick={() => void open()} disabled={busy === "open" || picked.size === 0} data-testid="claim-open-run">
              {tSafe("btDg.claim.open", "Claim {n, plural, one {# code} other {# codes}}", { n: picked.size })}
            </Button>
          </div>
        </CardContent>
      </Card>

      {claims.state === "loading" ? (
        <LoadingRows />
      ) : claims.state === "error" ? (
        <ErrorView message={claims.message} onRetry={reloadClaims} />
      ) : claims.data.claims.length === 0 ? (
        <EmptyState kind="empty" title={tSafe("btDg.claim.none", "No supplier claims yet")} />
      ) : (
        <Card>
          <CardContent className="divide-y divide-border p-0">
            {claims.data.claims.map((claim) => (
              <div key={claim.id} className="flex flex-wrap items-center gap-3 px-4 py-3" data-testid="claim-row">
                <div className="min-w-0 flex-1">
                  <p className="text-body font-medium">{`${claim.supplierName ?? "—"} · ${claim.batchRef ?? claim.importId.slice(-6)}`}</p>
                  <p className="text-small text-ink-2">
                    {tSafe("btDg.claim.line", "{codes} codes · claimed {amount} · recovered {recovered} · {when}", { codes: claim.codesClaimed, amount: money(claim.amount), recovered: money(claim.recoveredAmount), when: formatWhen(claim.createdAt, locale, false) })}
                  </p>
                </div>
                <Badge variant={claim.status === "settled" ? "default" : "outline"}>{tSafe(`btDg.claimStatus.${claim.status}`, CLAIM_STATUS_WORDS[claim.status])}</Badge>
                {claim.status === "open" || claim.status === "partly_settled" ? (
                  <>
                    <Button size="sm" variant="outline" disabled={busy === claim.id} onClick={() => { setRecovering(claim); setAmount(claim.outstanding); }}>
                      {tSafe("btDg.claim.recover", "Record what came back")}
                    </Button>
                    <Button size="sm" variant="ghost" disabled={busy === claim.id} onClick={() => setRejecting(claim)}>
                      {tSafe("btDg.claim.reject", "Refused")}
                    </Button>
                  </>
                ) : null}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Dialog open={recovering !== null} onOpenChange={(next) => (next ? undefined : setRecovering(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tSafe("btDg.claim.recover", "Record what came back")}</DialogTitle>
            <DialogDescription>{recovering ? tSafe("btDg.claim.outstanding", "Outstanding: {amount}", { amount: money(recovering.outstanding) }) : null}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <NativeSelect aria-label={tSafe("btDg.claim.kind", "What came back")} value={kind} onChange={(event) => setKind(event.target.value as "money" | "codes")}>
              <option value="money">{tSafe("btDg.claim.kindMoney", "Money")}</option>
              <option value="codes">{tSafe("btDg.claim.kindCodes", "Replacement codes")}</option>
            </NativeSelect>
            {kind === "money" ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="recover-amount">{tSafe("btDg.claim.amountBack", "Amount")}</Label>
                  <Input id="recover-amount" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="recover-branch">{tSafe("btDg.claim.branch", "Came in at")}</Label>
                  <NativeSelect id="recover-branch" value={branchId} onChange={(event) => setBranchId(event.target.value)}>
                    {branches.map((branch) => (
                      <option key={branch.id} value={branch.id}>
                        {branch.name}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="recover-method">{tSafe("btDg.claim.method", "How (cash, bank transfer…)")}</Label>
                  <Input id="recover-method" value={method} maxLength={60} onChange={(event) => setMethod(event.target.value)} />
                </div>
              </div>
            ) : (
              <div className="space-y-1.5">
                <Label htmlFor="recover-codes">{tSafe("btDg.claim.codesText", "The new codes, one a line")}</Label>
                <Textarea id="recover-codes" rows={6} className="font-mono" value={codesText} onChange={(event) => setCodesText(event.target.value)} />
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRecovering(null)}>
              {tSafe("cg3Dg.cancel", "Cancel")}
            </Button>
            <Button onClick={() => void recover()} disabled={busy !== null || (kind === "money" ? !amount.trim() || !branchId : !codesText.trim())}>
              {tSafe("btDg.claim.save", "Save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={rejecting !== null} onOpenChange={(next) => (next ? undefined : setRejecting(null))}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tSafe("btDg.claim.rejectTitle", "The supplier refused the claim")}</DialogTitle>
            <DialogDescription>{tSafe("btDg.claim.rejectHelp", "The claim closes; what was not recovered is written off.")}</DialogDescription>
          </DialogHeader>
          <Textarea rows={3} value={rejectReason} maxLength={300} aria-label={tSafe("btDg.claim.rejectReason", "Why")} onChange={(event) => setRejectReason(event.target.value)} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejecting(null)}>
              {tSafe("cg3Dg.cancel", "Cancel")}
            </Button>
            <Button variant="destructive" onClick={() => void reject()} disabled={busy !== null || !rejectReason.trim()}>
              {tSafe("btDg.claim.rejectRun", "Close the claim")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
