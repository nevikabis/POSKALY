"use client";

import { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { ArrowLeftRight } from "@/components/icons/i/arrow-left-right";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Search } from "@/components/icons/i/search";
import { X } from "@/components/icons/i/x";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useCurrency } from "@/providers/currency-provider";
import { apiClient, describeApiError } from "@/lib/api/client";
import { formatPartyPhone } from "@/lib/parties/contact";
import { MERGE_RECORD_KINDS, type MergeContactPlan } from "@/lib/customers/customer-duplicates";
import type { CustomerDetail } from "@/lib/customers/customer-types";

/** A customer named by the picker or the list's selection. */
export interface MergeParty {
  id: string;
  name: string;
}

interface MergeSide {
  customer: CustomerDetail;
  records: Record<string, number>;
}

interface MergePreview {
  keep: MergeSide;
  drop: MergeSide;
  contact: MergeContactPlan;
  blocker: string | null;
}

interface SearchHit {
  id: string;
  name: string;
  phone: string;
  email: string;
  isActive: boolean;
}

/** English labels of the record kinds (`MERGE_RECORD_KINDS`), the fallback of `customers.merge.kinds.<kind>`. */
const KIND_LABELS: Record<string, string> = {
  sales: "Sales",
  returns: "Returns",
  receipts: "Payments received",
  writeOffs: "Write-offs",
  notes: "Notes",
  storeCredit: "Store credit entries",
  storeCreditAccounts: "Store credit accounts",
  loyalty: "Loyalty entries",
  giftCards: "Gift cards",
  giftCardTransfers: "Gift card transfers",
  openingDues: "Opening dues",
  journals: "Journal entries",
};

/**
 * Merge two records of one customer (Customers audit, gap A): pick the
 * duplicate, read both side by side, confirm. The kept customer keeps their
 * details and credit terms, takes the duplicate's where theirs are blank, and
 * every sale, payment, note, credit and point of it; the duplicate is deleted.
 *
 * Opened from the customer's page (the duplicate is searched for) or from the
 * list with two selected (both given; either can be the one kept).
 */
export function CustomerMergeDialog({
  open,
  onOpenChange,
  keep,
  drop = null,
  onMerged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Stable objects (memoised by the caller): a new one resets the dialog. */
  keep: MergeParty | null;
  /** Given: the two are set and may be swapped. Absent: the duplicate is searched for. */
  drop?: MergeParty | null;
  onMerged: (customer: CustomerDetail) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const { formatPrice } = useCurrency();
  const [kept, setKept] = useState<MergeParty | null>(keep);
  const [dropped, setDropped] = useState<MergeParty | null>(drop);
  const [search, setSearch] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [preview, setPreview] = useState<MergePreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [merging, setMerging] = useState(false);

  useEffect(() => {
    if (!open) return;
    setKept(keep);
    setDropped(drop);
    setSearch("");
    setHits([]);
    setPreview(null);
  }, [open, keep, drop]);

  const searching = open && !dropped && search.trim().length >= 2;
  useEffect(() => {
    if (!searching) return;
    const term = search.trim();
    let live = true;
    const timer = setTimeout(() => {
      apiClient
        .get<{ customers: SearchHit[] }>("/api/customers/search", { query: { q: term, limit: 8, includeArchived: "true" } })
        .then((data) => live && setHits(data.customers.filter((hit) => hit.id !== kept?.id)))
        .catch(() => live && setHits([]));
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [kept?.id, search, searching]);
  const shownHits = searching ? hits : [];

  useEffect(() => {
    if (!open || !kept || !dropped) return;
    let live = true;
    setPreview(null);
    setLoading(true);
    apiClient
      .get<{ preview: MergePreview }>(`/api/customers/${kept.id}/merge`, { query: { dropId: dropped.id } })
      .then((data) => live && setPreview(data.preview))
      .catch((error) => {
        if (!live) return;
        setPreview(null);
        toast.error(describeApiError(error, tSafe("customers.merge.previewFailed", "The two customers could not be compared")));
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [dropped, kept, open, tSafe]);

  // The preview of the pair on screen only: never one from before a swap or another pick.
  const shown =
    kept && dropped && preview && preview.keep.customer.id === kept.id && preview.drop.customer.id === dropped.id ? preview : null;

  const swap = () => {
    if (!kept || !dropped) return;
    setKept(dropped);
    setDropped(kept);
  };

  const merge = async () => {
    if (!kept || !dropped || !shown || shown.blocker) return;
    setMerging(true);
    try {
      const { customer } = await apiClient.post<{ customer: CustomerDetail }>(`/api/customers/${kept.id}/merge`, { dropId: dropped.id });
      toast.success(
        tSafe("customers.merge.done", "{drop} was merged into {keep}", { drop: shown.drop.customer.name, keep: customer.name }),
      );
      onOpenChange(false);
      onMerged(customer);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("customers.merge.failed", "The customers were not merged")));
    } finally {
      setMerging(false);
    }
  };

  const order = Object.values(MERGE_RECORD_KINDS);
  const rank = (kind: string) => (order.includes(kind) ? order.indexOf(kind) : order.length);
  const kinds = shown
    ? [...new Set([...Object.keys(shown.keep.records), ...Object.keys(shown.drop.records)])].sort((a, b) => rank(a) - rank(b))
    : [];
  const kindLabel = (kind: string) => tSafe(`customers.merge.kinds.${kind}`, KIND_LABELS[kind] ?? kind);
  const filledFields = shown
    ? (Object.keys(shown.contact.fill) as Array<keyof MergeContactPlan["fill"]>).map((field) =>
        tSafe(`customers.fields.${field}`, { phone: "Phone", email: "Email", company: "Company", taxId: "Tax ID" }[field]),
      )
    : [];

  const rows: Array<{ label: string; keep: string; drop: string }> = shown
    ? [
        { label: tSafe("customers.fields.phone", "Phone"), keep: formatPartyPhone(shown.keep.customer.phone), drop: formatPartyPhone(shown.drop.customer.phone) },
        { label: tSafe("customers.fields.email", "Email"), keep: shown.keep.customer.email, drop: shown.drop.customer.email },
        { label: tSafe("customers.fields.company", "Company"), keep: shown.keep.customer.company, drop: shown.drop.customer.company },
        { label: tSafe("customers.fields.group", "Group"), keep: shown.keep.customer.groupName ?? "", drop: shown.drop.customer.groupName ?? "" },
        { label: tSafe("customers.kpi.due", "Owes"), keep: formatPrice(shown.keep.customer.balances.due), drop: formatPrice(shown.drop.customer.balances.due) },
        {
          label: tSafe("customers.kpi.storeCredit", "Store credit"),
          keep: formatPrice(shown.keep.customer.balances.storeCredit),
          drop: formatPrice(shown.drop.customer.balances.storeCredit),
        },
        {
          label: tSafe("customers.kpi.loyaltyPoints", "Points"),
          keep: format.number(shown.keep.customer.balances.loyaltyPoints),
          drop: format.number(shown.drop.customer.balances.loyaltyPoints),
        },
        {
          label: tSafe("customers.fields.creditLimit", "Credit limit"),
          keep: formatPrice(shown.keep.customer.creditLimit),
          drop: formatPrice(shown.drop.customer.creditLimit),
        },
        ...kinds.map((kind) => ({
          label: kindLabel(kind),
          keep: format.number(shown.keep.records[kind] ?? 0),
          drop: format.number(shown.drop.records[kind] ?? 0),
        })),
      ]
    : [];

  return (
    <Dialog open={open} onOpenChange={(next) => (merging ? null : onOpenChange(next))}>
      <DialogContent className="grid-cols-1 sm:max-w-2xl" data-testid="customer-merge-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("customers.merge.title", "Merge customers")}</DialogTitle>
          <DialogDescription>
            {tSafe(
              "customers.merge.description",
              "Everything of the duplicate moves to the customer you keep, and the duplicate is deleted. This cannot be undone.",
            )}
          </DialogDescription>
        </DialogHeader>

        {!dropped ? (
          <div className="relative grid gap-1.5">
            <label htmlFor="customer-merge-search" className="text-sm font-medium">
              {tSafe("customers.merge.pick", "The duplicate of {name}", { name: kept?.name ?? "" })}
            </label>
            <div className="relative">
              <Search className="text-muted-foreground absolute top-1/2 start-3 h-4 w-4 -translate-y-1/2" />
              <Input
                id="customer-merge-search"
                className="ps-9"
                autoFocus
                value={search}
                placeholder={tSafe("customers.searchPlaceholder", "Search by name, phone or email…")}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            {shownHits.length > 0 ? (
              <div className="bg-card max-h-60 overflow-y-auto rounded-card border border-border shadow-e1">
                {shownHits.map((hit) => (
                  <Button
                    key={hit.id}
                    type="button"
                    variant="quiet"
                    className="block h-auto w-full whitespace-normal rounded-control px-3 py-2 text-start text-small"
                    onClick={() => setDropped({ id: hit.id, name: hit.name })}
                  >
                    <span className="font-medium">{hit.name}</span>
                    {!hit.isActive ? <span className="text-muted-foreground"> · {tSafe("customers.status.archived", "Archived")}</span> : null}
                    <span className="text-muted-foreground block text-xs">
                      {[formatPartyPhone(hit.phone), hit.email].filter(Boolean).join(" · ") || "—"}
                    </span>
                  </Button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {kept && dropped ? (
          <div className="space-y-3">
            {loading && !shown ? (
              <div className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
                <Loader2 className="h-4 w-4 animate-spin" />
                {tSafe("customers.merge.loading", "Comparing the two customers…")}
              </div>
            ) : null}
            {shown ? (
              <>
                <div className="overflow-x-auto rounded-lg border">
                  <table className="w-full text-sm">
                    <thead className="bg-muted/50">
                      <tr>
                        <th className="w-1/3 px-3 py-2 text-start font-medium" />
                        <th className="px-3 py-2 text-start font-medium">
                          <span className="block">{shown.keep.customer.name}</span>
                          <Badge variant="secondary" className="mt-0.5 px-1.5 py-0 text-micro">
                            {tSafe("customers.merge.kept", "Kept")}
                          </Badge>
                        </th>
                        <th className="px-3 py-2 text-start font-medium">
                          <span className="block">{shown.drop.customer.name}</span>
                          <Badge variant="outline" className="mt-0.5 px-1.5 py-0 text-micro">
                            {tSafe("customers.merge.deleted", "Merged in, then deleted")}
                          </Badge>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={row.label} className="border-t">
                          <td className="text-muted-foreground px-3 py-1.5">{row.label}</td>
                          <td className="px-3 py-1.5 tabular-nums">{row.keep || "—"}</td>
                          <td className="px-3 py-1.5 tabular-nums">{row.drop || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <ul className="text-muted-foreground list-disc space-y-1 ps-5 text-xs">
                  {filledFields.length > 0 || shown.contact.address || shown.contact.groupId ? (
                    <li>
                      {tSafe("customers.merge.fills", "Blank details of {keep} are filled from {drop}: {fields}.", {
                        keep: shown.keep.customer.name,
                        drop: shown.drop.customer.name,
                        fields: [
                          ...filledFields,
                          ...(shown.contact.address ? [tSafe("customers.form.address", "Address")] : []),
                          ...(shown.contact.groupId ? [tSafe("customers.fields.group", "Group")] : []),
                        ].join(", "),
                      })}
                    </li>
                  ) : null}
                  <li>
                    {tSafe(
                      "customers.merge.keepsTerms",
                      "{keep} keeps their own details, credit limit, payment terms and tax exemption. Tags are joined.",
                      { keep: shown.keep.customer.name },
                    )}
                  </li>
                  <li>
                    {tSafe(
                      "customers.merge.moves",
                      "Sales, payments, notes, store credit, points and gift cards of {drop} move to {keep}; balances are recounted. Old receipts keep the name they were printed with.",
                      { keep: shown.keep.customer.name, drop: shown.drop.customer.name },
                    )}
                  </li>
                </ul>
                {shown.blocker ? (
                  <p className="border-status-danger-line bg-status-danger-soft rounded-lg border p-3 text-sm" role="alert">
                    {tSafe("customers.merge.heldCredit", "A sale using this customer's store credit is still being rung up. Try again once it is finished.")}
                  </p>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}

        <DialogFooter className="gap-2 sm:justify-between">
          <div className="flex gap-2">
            {kept && dropped && drop ? (
              <Button type="button" variant="secondary" disabled={merging} onClick={swap}>
                <ArrowLeftRight className="h-4 w-4" />
                {tSafe("customers.merge.swap", "Keep the other one")}
              </Button>
            ) : null}
            {dropped && !drop ? (
              <Button type="button" variant="secondary" disabled={merging} onClick={() => setDropped(null)}>
                <X className="h-4 w-4" />
                {tSafe("customers.merge.pickAnother", "Pick another")}
              </Button>
            ) : null}
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" disabled={merging} onClick={() => onOpenChange(false)}>
              {tSafe("common.cancel", "Cancel")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={!shown || Boolean(shown.blocker) || merging || loading}
              onClick={() => void merge()}
              data-testid="customer-merge-confirm"
            >
              {merging ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {shown
                ? tSafe("customers.merge.confirm", "Merge and delete {name}", { name: shown.drop.customer.name })
                : tSafe("customers.merge.title", "Merge customers")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
