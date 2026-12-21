"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { AdminFormStickyHeader } from "@/components/common/admin-form-sticky-header";
import { FormActionBar } from "@/components/common/action-bar";
import { FormLayout, FormSection } from "@/components/common/form-layout";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { ContractItemPicker, searchContractItems } from "./contract-item-picker";
import { changedSinceRead, decimal, todayDay, type ContractItemOption, type CustomerContract } from "./contract-ui";

/** One line as the form holds it. */
interface DraftLine {
  key: string;
  /** The line's id when it is one the contract has (kept by a save). */
  id: string | null;
  item: { id: string; name: string } | null;
  variantId: string;
  packUnitId: string;
  mode: "price" | "percent";
  price: number | null;
  percentOff: number | null;
  minQty: number | null;
  validFrom: string;
  validTo: string;
}

/** A line added by a click has a random key; the first line of a new form takes `key` from `useId`, which the server's page and the browser's agree on. */
const newLine = (validFrom = todayDay(), key: string = crypto.randomUUID()): DraftLine => ({
  key,
  id: null,
  item: null,
  variantId: "",
  packUnitId: "",
  mode: "price",
  price: null,
  percentOff: null,
  minQty: null,
  validFrom,
  validTo: "",
});

function draftOf(line: CustomerContract["lines"][number]): DraftLine {
  return {
    key: line.id,
    id: line.id,
    item: { id: line.productId, name: line.productName },
    variantId: line.variantId ?? "",
    packUnitId: line.packUnitId ?? "",
    mode: line.percentOff !== null ? "percent" : "price",
    price: decimal(line.price),
    percentOff: decimal(line.percentOff),
    minQty: decimal(line.minQty),
    validFrom: line.validFrom,
    validTo: line.validTo ?? "",
  };
}

/** The body a save sends: every line whole (an id kept for a line the contract has). */
export function contractBodyOf(name: string, notes: string, lines: readonly DraftLine[]) {
  return {
    name: name.trim(),
    notes: notes.trim() || null,
    lines: lines.map((line) => ({
      ...(line.id ? { id: line.id } : {}),
      productId: line.item!.id,
      variantId: line.variantId || null,
      packUnitId: line.packUnitId || null,
      price: line.mode === "price" && line.price !== null ? String(line.price) : null,
      percentOff: line.mode === "percent" && line.percentOff !== null ? String(line.percentOff) : null,
      minQty: line.minQty !== null && line.minQty > 0 ? String(line.minQty) : null,
      validFrom: line.validFrom,
      validTo: line.validTo || null,
    })),
  };
}

/**
 * A contract's name, notes and lines (CG-43, D-496): new (a draft, then its page) or saved whole over the one read
 * (pinned to its version). A line names an item (any variant or one; its own unit or a pack it is sold in), its price
 * or a percent off the list price, an optional minimum quantity and the days it prices.
 */
export function ContractForm({ contract, onSaved, onCancel }: { contract?: CustomerContract; onSaved?: (saved: CustomerContract) => void; onCancel?: () => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const router = useRouter();
  const [name, setName] = useState(contract?.name ?? "");
  const [notes, setNotes] = useState(contract?.notes ?? "");
  const firstLineKey = useId();
  const [lines, setLines] = useState<DraftLine[]>(() => (contract ? contract.lines.map(draftOf) : [newLine(todayDay(), firstLineKey)]));
  const [options, setOptions] = useState<Record<string, ContractItemOption>>({});
  const [saving, setSaving] = useState(false);
  const asked = useRef(new Set<string>());

  // A saved line's item: its variants and packs, read once by its name, so the line can change them.
  useEffect(() => {
    for (const line of lines) {
      if (!line.item || options[line.item.id] || asked.current.has(line.item.id)) continue;
      asked.current.add(line.item.id);
      const wanted = line.item;
      searchContractItems(wanted.name)
        .then((found) => {
          const match = found.find((item) => item.id === wanted.id);
          if (match) setOptions((current) => ({ ...current, [match.id]: match }));
        })
        .catch(() => undefined);
    }
  }, [lines, options]);

  const update = (key: string, patch: Partial<DraftLine>) => setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return toast.error(tSafe("customers.contracts.form.nameMissing", "Name the contract"));
    if (lines.some((line) => !line.item)) return toast.error(tSafe("customers.contracts.form.itemMissing", "Choose each line's item"));
    if (lines.some((line) => (line.mode === "price" ? line.price === null : !line.percentOff))) {
      return toast.error(tSafe("customers.contracts.form.priceMissing", "Give each line a price or a percent off"));
    }
    if (lines.some((line) => !line.validFrom)) return toast.error(tSafe("customers.contracts.form.fromMissing", "Choose the first day each line prices"));
    setSaving(true);
    const body = contractBodyOf(name, notes, lines);
    try {
      if (contract) {
        const saved = (await native(api.PUT("/api/v1/customer-contracts/{id}", { params: { path: { id: contract.id } }, body: { ...body, version: contract.version } }))) as CustomerContract;
        toast.success(tSafe("customers.contracts.saved", "{name} was saved", { name: saved.name }));
        setSaving(false);
        onSaved?.(saved);
        router.refresh();
      } else {
        const saved = (await native(api.POST("/api/v1/customer-contracts", { body }))) as CustomerContract;
        toast.success(tSafe("customers.contracts.created", "{name} was written as a draft", { name: saved.name }));
        router.push(`/customers/contracts/${saved.id}`);
      }
    } catch (error) {
      setSaving(false);
      if (changedSinceRead(error)) {
        toast.error(tSafe("customers.contracts.changed", "This contract changed since you read it: it was read again"));
        router.refresh();
        return;
      }
      toast.error(describeApiError(error, tSafe("customers.contracts.saveFailed", "The contract was not saved")));
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4" data-testid="contract-form">
      <AdminFormStickyHeader
        title={contract ? tSafe("customers.contracts.edit", "Edit {name}", { name: contract.name }) : tSafe("customers.contracts.new", "New contract")}
        description={tSafe(
          "customers.contracts.form.description",
          "A line prices an item for the contract's customers: a price, or a percent off the list price, from an optional quantity, between two days. A pack's line prices one pack.",
        )}
      />

      <FormLayout
        wide
        actionBar={
          <FormActionBar
            mode={contract ? "edit" : "create"}
            alwaysShow
            saving={saving}
            canSave={name.trim() !== ""}
            reason={tSafe("customers.contracts.form.nameToContinue", "Add a name to continue")}
            saveLabel={tSafe("customers.contracts.form.save", "Save")}
            cancelLabel={tSafe("customers.contracts.form.cancel", "Cancel")}
            onCancel={onCancel}
            saveTestId="contract-save"
          />
        }
      >
        <FormSection title={tSafe("customers.contracts.form.contract", "Contract")}>
        <div className="space-y-1">
          <Label htmlFor="contract-name">{tSafe("customers.contracts.form.name", "Name")}</Label>
          <Input id="contract-name" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} placeholder={tSafe("customers.contracts.form.namePlaceholder", "2027 supply agreement")} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="contract-notes">{tSafe("customers.contracts.form.notes", "Notes")}</Label>
          <Textarea id="contract-notes" value={notes} maxLength={1000} onChange={(event) => setNotes(event.target.value)} />
        </div>
        </FormSection>

        <FormSection title={tSafe("customers.contracts.lines", "Lines")} description={tSafe(
                "customers.contracts.form.linesHelp",
                "Where lines overlap, the most specific prices the sale (a pack, then a variant, then the product), then the higher minimum met, then the newest.",
              )} fullWidth>
          {lines.map((line, index) => {
            const option = line.item ? options[line.item.id] : undefined;
            const packs = (option?.packs ?? []).filter((pack) => pack.variantId === null || pack.variantId === line.variantId);
            return (
              <div key={line.key} className="grid gap-3 rounded-lg border p-3 sm:grid-cols-2 lg:grid-cols-4" data-testid={`contract-line-${index}`}>
                <div className="space-y-1 sm:col-span-2">
                  <Label htmlFor={`${line.key}-item`}>{tSafe("customers.contracts.form.item", "Item")}</Label>
                  <ContractItemPicker
                    id={`${line.key}-item`}
                    value={line.item}
                    disabled={saving}
                    onChange={(item) => {
                      if (item) setOptions((current) => ({ ...current, [item.id]: item }));
                      update(line.key, { item: item ? { id: item.id, name: item.name } : null, variantId: "", packUnitId: "" });
                    }}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`${line.key}-variant`}>{tSafe("customers.contracts.form.variant", "Variant")}</Label>
                  <NativeSelect id={`${line.key}-variant`} value={line.variantId} onChange={(event) => update(line.key, { variantId: event.target.value, packUnitId: "" })} disabled={!option?.variants.length}>
                    <option value="">{tSafe("customers.contracts.form.everyVariant", "Every variant")}</option>
                    {(option?.variants ?? []).map((variant) => (
                      <option key={variant.id} value={variant.id}>
                        {variant.name}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`${line.key}-pack`}>{tSafe("customers.contracts.form.pack", "Unit")}</Label>
                  <NativeSelect id={`${line.key}-pack`} value={line.packUnitId} onChange={(event) => update(line.key, { packUnitId: event.target.value })} disabled={packs.length === 0 && !line.packUnitId}>
                    <option value="">{tSafe("customers.contracts.form.ownUnit", "Its own unit")}</option>
                    {packs.map((pack) => (
                      <option key={pack.id} value={pack.id}>
                        {tSafe("customers.contracts.form.packOption", "{name} ({factor})", { name: pack.name, factor: decimal(pack.factor) ?? 0 })}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`${line.key}-mode`}>{tSafe("customers.contracts.form.mode", "Priced by")}</Label>
                  <NativeSelect id={`${line.key}-mode`} value={line.mode} onChange={(event) => update(line.key, { mode: event.target.value as DraftLine["mode"] })}>
                    <option value="price">{tSafe("customers.contracts.form.byPrice", "An agreed price")}</option>
                    <option value="percent">{tSafe("customers.contracts.form.byPercent", "A percent off the list price")}</option>
                  </NativeSelect>
                </div>
                {line.mode === "price" ? (
                  <div className="space-y-1">
                    <Label htmlFor={`${line.key}-price`}>{line.packUnitId ? tSafe("customers.contracts.form.packPrice", "Price per pack") : tSafe("customers.contracts.form.price", "Price")}</Label>
                    <NumberInput id={`${line.key}-price`} className="tabular-nums" value={line.price} min={0} step={0.01} onValueChange={(value) => update(line.key, { price: value ?? null })} />
                  </div>
                ) : (
                  <div className="space-y-1">
                    <Label htmlFor={`${line.key}-percent`}>{tSafe("customers.contracts.form.percentOff", "Percent off")}</Label>
                    <NumberInput id={`${line.key}-percent`} className="tabular-nums" value={line.percentOff} min={0} max={100} step={0.01} onValueChange={(value) => update(line.key, { percentOff: value ?? null })} />
                  </div>
                )}
                <div className="space-y-1">
                  <Label htmlFor={`${line.key}-min`}>{line.packUnitId ? tSafe("customers.contracts.form.minPacks", "From packs") : tSafe("customers.contracts.form.minQty", "From quantity")}</Label>
                  <NumberInput id={`${line.key}-min`} className="tabular-nums" value={line.minQty} min={0} step={1} onValueChange={(value) => update(line.key, { minQty: value ?? null })} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`${line.key}-from`}>{tSafe("customers.contracts.form.validFrom", "From")}</Label>
                  <Input id={`${line.key}-from`} type="date" value={line.validFrom} onChange={(event) => update(line.key, { validFrom: event.target.value })} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`${line.key}-to`}>{tSafe("customers.contracts.form.validTo", "To (empty: no end)")}</Label>
                  <Input id={`${line.key}-to`} type="date" value={line.validTo} min={line.validFrom || undefined} onChange={(event) => update(line.key, { validTo: event.target.value })} />
                </div>
                <div className="flex items-end justify-end sm:col-span-2 lg:col-span-4">
                  <Button type="button" variant="ghost" size="sm" onClick={() => setLines((current) => current.filter((entry) => entry.key !== line.key))}>
                    <Trash2 className="me-1.5 h-4 w-4" />
                    {tSafe("customers.contracts.form.removeLine", "Remove line")}
                  </Button>
                </div>
              </div>
            );
          })}
          <Button type="button" variant="secondary" size="sm" onClick={() => setLines((current) => [...current, newLine(current.at(-1)?.validFrom || todayDay())])} data-testid="contract-add-line">
            <Plus className="me-1.5 h-4 w-4" />
            {tSafe("customers.contracts.form.addLine", "Add a line")}
          </Button>
        </FormSection>
      </FormLayout>
    </form>
  );
}
