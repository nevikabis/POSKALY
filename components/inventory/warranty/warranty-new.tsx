"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Search } from "@/components/icons/i/search";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { DateCell } from "@/components/ui/data-table";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { FormActionBar } from "@/components/common/action-bar";
import { FormLayout, FormSection } from "@/components/common/form-layout";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { cn } from "@/lib/utils";
import { WarrantyBadge } from "./warranty-ui";

/** A unit the lookup found (`inventory.warranty.lookup`), decimals as strings. */
interface LookupLine {
  saleId: string;
  saleNumber: string;
  saleLineId: string;
  soldAt: string;
  locationId: string;
  customer: { id: string | null; name: string | null };
  productId: string;
  variantId: string | null;
  name: string;
  qty: string;
  serial: string | null;
  warrantyUntil: string | null;
  inWarranty: boolean;
  daysLeft: number | null;
  openClaim: { id: string; number: string } | null;
}

/**
 * posify-cloud (CG-44, D-497): a new warranty claim. The unit is found by its
 * serial number or by its sale's number; each unit shows whether it is in
 * warranty today; the claim records the fault and the unit's condition and is
 * numbered when it is saved.
 */
export function WarrantyNew() {
  const tSafe = useFallbackTranslator(useTranslations());
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [by, setBy] = useState<"serial" | "sale">("serial");
  const [lines, setLines] = useState<LookupLine[] | null>(null);
  const [chosen, setChosen] = useState<LookupLine | null>(null);
  const [fault, setFault] = useState("");
  const [condition, setCondition] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState<"lookup" | "save" | null>(null);
  const [requestKey] = useState(() => `warranty-${crypto.randomUUID()}`);

  const lookup = async () => {
    if (!query.trim()) return;
    setBusy("lookup");
    setChosen(null);
    try {
      const answer = await native(api.GET("/api/v1/inventory/warranty-claims/lookup", { params: { query: by === "serial" ? { serial: query.trim() } : { saleNumber: query.trim() } } }));
      const found = answer.lines as LookupLine[];
      setLines(found);
      if (found.length === 1 && !found[0]!.openClaim) setChosen(found[0]!);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("inventory.warranty.lookupFailed", "The unit could not be looked up")));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    if (!chosen) return;
    if (!fault.trim()) return toast.error(tSafe("inventory.warranty.faultRequired", "Say what is wrong with it"));
    setBusy("save");
    try {
      const claim = await native(
        api.POST("/api/v1/inventory/warranty-claims", {
          body: {
            ...(chosen.serial ? { serial: chosen.serial } : { saleId: chosen.saleId, saleLineId: chosen.saleLineId }),
            fault: fault.trim(),
            condition: condition.trim() || null,
            customerPhone: phone.trim() || null,
          },
          headers: { "Idempotency-Key": requestKey },
        }),
      );
      toast.success(tSafe("inventory.warranty.opened", "Claim {number} opened", { number: claim.number }));
      router.push(`/inventory/warranty/${claim.id}`);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("inventory.warranty.openFailed", "The claim was not opened")));
      setBusy(null);
    }
  };

  return (
    <PageShell width="form" data-testid="warranty-new">
      <PageHeader
        title={tSafe("inventory.warranty.new", "New claim")}
        description={tSafe("inventory.warranty.newDescription", "Find the unit by its serial number or its sale, then say what is wrong with it.")}
      />
      <FormLayout
        actionBar={
          chosen ? (
            <FormActionBar
              mode="create"
              saving={busy === "save"}
              canSave={fault.trim() !== ""}
              reason={tSafe("inventory.warranty.faultRequired", "Say what is wrong with it")}
              saveLabel={tSafe("inventory.warranty.open", "Open the claim")}
              cancelLabel={tSafe("common.cancel", "Cancel")}
              onCancel={() => router.push("/inventory/warranty")}
              onSave={() => void save()}
              saveTestId="warranty-open"
            />
          ) : undefined
        }
      >
      <FormSection title={tSafe("inventory.warranty.find", "Find the unit")}>
        <div className="space-y-3">
          <Tabs value={by} onValueChange={(value) => setBy(value as typeof by)}>
            <TabsList>
              <TabsTrigger value="serial">{tSafe("inventory.warranty.bySerial", "Serial number")}</TabsTrigger>
              <TabsTrigger value="sale">{tSafe("inventory.warranty.bySale", "Sale number")}</TabsTrigger>
            </TabsList>
          </Tabs>
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void lookup();
            }}
          >
            <Input
              value={query}
              autoFocus
              data-testid="warranty-lookup"
              placeholder={by === "serial" ? tSafe("inventory.warranty.serialPlaceholder", "IMEI or serial number") : tSafe("inventory.warranty.salePlaceholder", "SAL-000123")}
              onChange={(event) => setQuery(event.target.value)}
            />
            <Button type="submit" disabled={busy !== null}>
              {busy === "lookup" ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <Search className="me-1.5 h-4 w-4" />}
              {tSafe("inventory.warranty.lookup", "Look up")}
            </Button>
          </form>
          {lines !== null && lines.length === 0 ? (
            <p className="text-small text-ink-2">{tSafe("inventory.warranty.notFound", "No unit sold here matches: check the number, or the branch it was sold at.")}</p>
          ) : null}
          {lines && lines.length > 0 ? (
            <ul className="divide-y divide-border rounded-control border border-border" data-testid="warranty-units">
              {lines.map((line) => {
                const selected = chosen?.saleLineId === line.saleLineId && chosen.serial === line.serial;
                return (
                  <li key={`${line.saleLineId}-${line.serial ?? ""}`}>
                    <button
                      type="button"
                      disabled={Boolean(line.openClaim)}
                      className={cn("flex w-full flex-wrap items-center gap-3 px-3 py-2 text-start text-sm hover:bg-subtle disabled:opacity-60", selected && "bg-action-soft")}
                      onClick={() => setChosen(line)}
                    >
                      <span className="font-medium">{line.name}</span>
                      {line.serial ? <span className="font-mono text-caption">{line.serial}</span> : null}
                      <span className="text-ink-2">
                        {line.saleNumber} · <DateCell date={line.soldAt} format="medium" />
                        {line.customer.name ? ` · ${line.customer.name}` : ""}
                      </span>
                      <WarrantyBadge inWarranty={line.inWarranty} />
                      {line.warrantyUntil ? (
                        <span className="text-caption text-ink-3">{tSafe("inventory.warranty.until", "until {day}", { day: line.warrantyUntil })}</span>
                      ) : (
                        <span className="text-caption text-ink-3">{tSafe("inventory.warranty.noWarranty", "no warranty on this item")}</span>
                      )}
                      {line.openClaim ? (
                        <Link href={`/inventory/warranty/${line.openClaim.id}`} className="text-caption underline">
                          {tSafe("inventory.warranty.alreadyOpen", "Claim {number} is open", { number: line.openClaim.number })}
                        </Link>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      </FormSection>

      {chosen ? (
        <FormSection
          title={tSafe("inventory.warranty.details", "The claim")}
          description={
            chosen.inWarranty
              ? tSafe("inventory.warranty.inHint", "In warranty: it can be repaired, replaced or refunded.")
              : tSafe("inventory.warranty.outHint", "Out of warranty: a replacement or a refund needs a goodwill reason.")
          }
        >
          <div className="space-y-4">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="warranty-fault">{tSafe("inventory.warranty.fault", "What is wrong")}</Label>
              <Textarea id="warranty-fault" maxLength={1000} value={fault} onChange={(event) => setFault(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="warranty-condition">{tSafe("inventory.warranty.condition", "Condition when taken in")}</Label>
              <Input id="warranty-condition" maxLength={500} value={condition} placeholder={tSafe("inventory.warranty.conditionPlaceholder", "Scratched screen, no box")} onChange={(event) => setCondition(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="warranty-phone">{tSafe("inventory.warranty.phone", "Customer's phone")}</Label>
              <Input id="warranty-phone" maxLength={40} value={phone} onChange={(event) => setPhone(event.target.value)} />
            </div>
          </div>
        </FormSection>
      ) : null}
      </FormLayout>
    </PageShell>
  );
}
