"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale } from "next-intl";
import { useRouter } from "@/hooks/use-locale-navigation";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { EmptyState } from "@/components/common/empty-state";
import { FlaskConical } from "@/components/icons/i/flask-conical";
import { Badge } from "@/components/ui/badge";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { describeApiError } from "@/lib/api/client";
import { uploadFile } from "@/lib/media-upload/direct-upload";
import { listBranches, searchCustomers } from "../appointments/appointments-client";
import { useSay, whenLabel } from "../appointments/format";
import { cancelLabItem, collectLabItem, labCartOfPatient, listLabOrders, releaseLab, resultLabItem, type LabItem, type LabOrder } from "./clinic-client";
import { stashLabCart, tillPathForLab } from "./lab-till";
import { OrderTestsDialog } from "./visit-page";

/**
 * BT T3 Clinic (D-756): Appointments → Lab, at `/clinic/lab`. Two lists:
 * - Work list (`clinic.lab_results`): the open orders' tests: collected, the result (text and a report PDF), released to the
 *   patient (only once billed; the patient gets a text);
 * - To bill (`clinic.order_tests`): orders with tests not yet paid; "Bill at till" opens the till with them (each billed once),
 *   and the desk orders tests for an outside prescription.
 *
 * Clinic port B (posmic CLN-B, D-942): To bill is one bill per patient at a branch (every order's unpaid tests in one cart);
 * a refunded test reads "Refunded", is no longer worked and is never released; the release says whether the patient was
 * really texted.
 */

type Tab = "work" | "bill";

const isUnpaid = (test: LabItem) => !test.billed && test.status !== "cancelled";

/** Clinic port B: the unpaid tests as one bill per patient at a branch, the oldest order first; with what they come to. Pure. */
export function billsByPatient(orders: readonly LabOrder[]): Array<{ key: string; customerId: string; customerName: string; locationId: string; orders: LabOrder[]; amount: number }> {
  const out = new Map<string, { key: string; customerId: string; customerName: string; locationId: string; orders: LabOrder[]; amount: number }>();
  for (const order of [...orders].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const tests = order.tests.filter(isUnpaid);
    if (tests.length === 0) continue;
    const key = `${order.customerId}:${order.locationId}`;
    const bill = out.get(key) ?? { key, customerId: order.customerId, customerName: order.customerName, locationId: order.locationId, orders: [], amount: 0 };
    bill.orders.push({ ...order, tests });
    bill.amount = Math.round((bill.amount + tests.reduce((sum, test) => sum + Number(test.price), 0)) * 10000) / 10000;
    out.set(key, bill);
  }
  return [...out.values()];
}

/** Clinic port B: what the lab is told after a release: "told" only when a text really went. Pure. */
export function releaseWords(answer: { texted?: boolean; textNote?: string }): { key: string; text: string; tone: "success" | "info" } {
  if (answer.texted === undefined) return { key: "lab.released", text: "Released; the patient is told", tone: "success" };
  if (answer.texted) return { key: "lab.releasedTexted", text: "Released; the patient got a text", tone: "success" };
  if (answer.textNote === "sms_off") return { key: "lab.releasedSmsOff", text: "Released; no text went: SMS is off", tone: "info" };
  if (answer.textNote === "no_phone") return { key: "lab.releasedNoPhone", text: "Released; no text went: the patient has no phone number", tone: "info" };
  return { key: "lab.releasedTextFailed", text: "Released; the text could not be sent. Tell the patient yourself.", tone: "info" };
}

/** A test's status as a badge tone. */
const LAB_STATUS_TONE: Record<string, "neutral" | "info" | "success" | "warning"> = {
  ordered: "neutral",
  collected: "info",
  resulted: "warning",
  released: "success",
  cancelled: "neutral",
};

export function LabPage({ zone, canResults, canOrder }: { zone: string; canResults: boolean; canOrder: boolean }) {
  const say = useSay();
  const locale = useLocale();
  const router = useRouter();
  const [tab, setTab] = useState<Tab>(canResults ? "work" : "bill");
  const [orders, setOrders] = useState<LabOrder[] | null>(null);
  const [resulting, setResulting] = useState<{ order: LabOrder; test: LabItem } | null>(null);
  const [ordering, setOrdering] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const reload = useCallback(() => {
    setOrders(null);
    listLabOrders({ state: tab === "work" ? "open" : "unbilled" })
      .then(setOrders)
      .catch((caught) => {
        setOrders([]);
        toast.error(describeApiError(caught, say("clinic.loadFailed", "Could not load the record")));
      });
  }, [say, tab]);
  useEffect(() => reload(), [reload]);

  const act = async (key: string, work: () => Promise<unknown>, words: string) => {
    setBusy(key);
    try {
      await work();
      toast.success(words);
      reload();
    } catch (caught) {
      toast.error(describeApiError(caught, say("drawer.failed", "That did not work")));
    } finally {
      setBusy(null);
    }
  };
  // Clinic port B: one bill for every unpaid test of the patient at the branch.
  const billAtTill = async (bill: { key: string; customerId: string; locationId: string }) => {
    setBusy(bill.key);
    try {
      const cart = await labCartOfPatient({ customerId: bill.customerId, locationId: bill.locationId });
      stashLabCart(cart);
      router.push(tillPathForLab(cart.labOrderId));
    } catch (caught) {
      toast.error(describeApiError(caught, say("drawer.failed", "That did not work")));
      setBusy(null);
    }
  };
  // Clinic port B: the toast says whether the patient was really texted.
  const release = async (order: LabOrder) => {
    setBusy(order.id);
    try {
      const words = releaseWords(await releaseLab(order.id));
      if (words.tone === "success") toast.success(say(words.key, words.text));
      else toast.info(say(words.key, words.text));
      reload();
    } catch (caught) {
      toast.error(describeApiError(caught, say("drawer.failed", "That did not work")));
    } finally {
      setBusy(null);
    }
  };
  // To bill: one card per patient and branch, its orders' unpaid tests together.
  const cards = orders === null ? null : tab === "bill" ? billsByPatient(orders).map((bill) => ({ key: bill.key, bill, order: bill.orders[0]!, tests: bill.orders.flatMap((order) => order.tests) })) : orders.map((order) => ({ key: order.id, bill: null, order, tests: order.tests }));

  return (
    <PageShell data-testid="clinic-lab">
      <PageHeader title={say("lab.title", "Lab")} description={say("lab.description", "Samples, results and reports. A result reaches the patient once the test is paid.")} primary={canOrder ? <Button onClick={() => setOrdering(true)}>{say("lab.orderForPatient", "Order for a patient")}</Button> : undefined} />
      <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)}>
        <UnderlineTabsList>
          {canResults ? <UnderlineTabsTrigger value="work">{say("lab.work", "Work list")}</UnderlineTabsTrigger> : null}
          {canOrder ? <UnderlineTabsTrigger value="bill">{say("lab.toBill", "To bill")}</UnderlineTabsTrigger> : null}
        </UnderlineTabsList>
      </Tabs>
      {orders === null ? (
        <div className="space-y-2" aria-busy="true">{[0, 1, 2].map((row) => <Skeleton key={row} className="h-16 w-full" />)}</div>
      ) : !cards || cards.length === 0 ? (
        <EmptyState
          kind="empty"
          icon={<FlaskConical />}
          title={tab === "work" ? say("lab.noWorkTitle", "No tests waiting") : say("lab.nothingToBillTitle", "Every test is paid")}
          description={tab === "work" ? say("lab.noWorkText", "Tests a doctor orders on a visit, or the desk orders here, wait on this list.") : say("lab.nothingToBillText", "New tests show here until they are billed at the till.")}
        />
      ) : (
        <div className="space-y-4">
          {cards.map(({ key, bill, order, tests }) => (
            <article key={key} className="overflow-hidden rounded-card border border-border bg-card shadow-card" data-lab-order={bill ? undefined : order.id} data-lab-patient={bill ? bill.customerId : undefined}>
              <div className="flex flex-wrap items-center gap-2 border-b border-border bg-subtle px-3 py-2 text-small">
                <Link className="font-semibold text-ink underline-offset-4 hover:underline" href={`/clinic/visits/patients/${order.customerId}`}>{order.customerName}</Link>
                <span className="text-ink-3">{whenLabel(order.createdAt, zone, locale)}</span>
                {!bill && order.orderedByName ? <span className="text-ink-3">· {order.orderedByName}</span> : null}
                {!bill && order.note ? <span className="text-ink-2">· {order.note}</span> : null}
                {bill ? <Button size="sm" variant="secondary" className="ms-auto" disabled={busy === bill.key} onClick={() => void billAtTill(bill)} data-bill-at-till>{say("lab.billAtTill", "Bill {amount} at the till", { amount: String(bill.amount) })}</Button> : null}
                {tab === "work" && order.tests.some((test) => test.status === "resulted" && !test.refunded) ? <Button size="sm" variant="secondary" className="ms-auto" disabled={busy === order.id} onClick={() => void release(order)}>{say("lab.release", "Release results")}</Button> : null}
              </div>
              <ul className="divide-y divide-border">
                {tests.map((test) => (
                  <li key={test.id} className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-small" data-lab-test={test.id}>
                    <span className="font-semibold text-ink">{test.name}</span>
                    <span className="text-ink-2 tabular-nums">{test.price}</span>
                    <Badge dot variant={LAB_STATUS_TONE[test.status] ?? "neutral"}>{say(`lab.status.${test.status}`, test.status)}</Badge>
                    {test.refunded ? <Badge dot variant="neutral">{say("lab.refunded", "Refunded")}</Badge> : test.billed ? <Badge dot variant="success">{say("lab.billed", "Paid")}</Badge> : test.status !== "cancelled" ? <Badge dot variant="warning">{say("lab.unbilled", "Not paid")}</Badge> : null}
                    <span className="ms-auto flex gap-1">
                      {tab === "work" && !test.refunded && test.status === "ordered" ? <Button size="sm" variant="secondary" disabled={busy === test.id} onClick={() => void act(test.id, () => collectLabItem(test.id), say("lab.collected", "Sample collected"))}>{say("lab.collect", "Collected")}</Button> : null}
                      {tab === "work" && !test.refunded && ["ordered", "collected", "resulted"].includes(test.status) ? <Button size="sm" variant="secondary" onClick={() => setResulting({ order, test })}>{test.status === "resulted" ? say("lab.editResult", "Edit result") : say("lab.enterResult", "Enter result")}</Button> : null}
                      {tab === "bill" && !test.billed && (test.status === "ordered" || test.status === "collected") ? <Button size="sm" variant="ghost" disabled={busy === test.id} onClick={() => void act(test.id, () => cancelLabItem(test.id), say("lab.cancelled", "Test cancelled"))}>{say("lab.cancel", "Cancel test")}</Button> : null}
                    </span>
                    {test.resultText ? <div className="w-full whitespace-pre-wrap text-ink-2">{test.resultText}</div> : null}
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      )}
      {resulting ? <ResultDialog test={resulting.test} onClose={() => setResulting(null)} onDone={() => { setResulting(null); reload(); }} /> : null}
      {ordering ? <DeskOrderDialog onClose={() => setOrdering(false)} onDone={() => { setOrdering(false); setTab("bill"); reload(); }} /> : null}
    </PageShell>
  );
}

function ResultDialog({ test, onClose, onDone }: { test: LabItem; onClose: () => void; onDone: () => void }) {
  const say = useSay();
  const [text, setText] = useState(test.resultText ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const resultFileId = file ? (await uploadFile(file))._id : test.resultFileId;
      await resultLabItem(test.id, { resultText: text.trim() || null, resultFileId: resultFileId ?? null });
      toast.success(say("lab.resultSaved", "Result saved"));
      onDone();
    } catch (caught) {
      toast.error(describeApiError(caught, say("drawer.failed", "That did not work")));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-[520px]" data-testid="lab-result">
        <DialogHeader><DialogTitle>{say("lab.resultTitle", "{name} · result", { name: test.name })}</DialogTitle><DialogDescription>{say("lab.resultHelp", "Write the result, attach the report PDF, or both. It reaches the patient when released.")}</DialogDescription></DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5"><Label htmlFor="lab-text">{say("lab.result", "Result")}</Label><Textarea id="lab-text" rows={6} value={text} onChange={(event) => setText(event.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="lab-file">{say("lab.reportPdf", "Report PDF")}</Label><Input id="lab-file" type="file" accept="application/pdf" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />{test.resultFileId && !file ? <p className="text-caption text-ink-3">{say("lab.hasReport", "A report is attached.")}</p> : null}</div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{say("common.cancel", "Cancel")}</Button>
          <Button disabled={busy || (!text.trim() && !file && !test.resultFileId)} onClick={() => void save()}>{say("common.save", "Save")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeskOrderDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const say = useSay();
  const [term, setTerm] = useState("");
  const [found, setFound] = useState<Array<{ id: string; name: string; phone: string | null }>>([]);
  const [patient, setPatient] = useState<{ id: string; name: string } | null>(null);
  const [branches, setBranches] = useState<Array<{ id: string; name: string }>>([]);
  const [branch, setBranch] = useState("");
  useEffect(() => {
    listBranches().then((rows) => { setBranches(rows); setBranch(rows[0]?.id ?? ""); }).catch(() => setBranches([]));
  }, []);
  useEffect(() => {
    if (term.trim().length < 2) return setFound([]);
    const timer = setTimeout(() => void searchCustomers(term.trim()).then(setFound).catch(() => setFound([])), 250);
    return () => clearTimeout(timer);
  }, [term]);
  if (patient && branch) return <OrderTestsDialog customer={{ customerId: patient.id, locationId: branch }} onClose={onClose} onDone={() => onDone()} />;
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-[460px]">
        <DialogHeader><DialogTitle>{say("lab.orderForPatient", "Order for a patient")}</DialogTitle><DialogDescription>{say("lab.deskHelp", "For a prescription from outside: find the patient, then choose the tests.")}</DialogDescription></DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5"><Label htmlFor="lab-branch">{say("doctor.branch", "Branch")}</Label><NativeSelect id="lab-branch" value={branch} onChange={(event) => setBranch(event.target.value)}>{branches.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</NativeSelect></div>
          <div className="space-y-1.5"><Label htmlFor="lab-patient">{say("clinic.patient", "Patient")}</Label><Input id="lab-patient" value={term} placeholder={say("clinic.findPatient", "Name or phone")} onChange={(event) => setTerm(event.target.value)} /></div>
          <ul className="space-y-1">{found.map((row) => <li key={row.id}><Button variant="ghost" className="w-full justify-start" onClick={() => setPatient(row)}>{row.name}{row.phone ? ` · ${row.phone}` : ""}</Button></li>)}</ul>
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>{say("common.cancel", "Cancel")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
