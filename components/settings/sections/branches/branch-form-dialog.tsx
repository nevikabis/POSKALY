"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { timeZoneOptions } from "@/components/settings/general/constants";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "@/components/ui/toast-notification";
import { useApplyOnChange } from "@/hooks/use-apply-on-change";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { LocationRow } from "@/lib/locations/locations";

/** The select's value for "no default tax group"; the field itself is then null. */
const NO_TAX_GROUP = "none";
const NO_STOCK_SOURCE = "none";

type Draft = {
  name: string;
  code: string;
  address: string;
  phone: string;
  email: string;
  receiptHeader: string;
  receiptFooter: string;
  /** Roles review 12: "" is the business's clock. */
  timezone: string;
  notes: string;
  isDefault: boolean;
  isActive: boolean;
  sellsAtCounter: boolean;
  stocksInventory: boolean;
  /** Kiosk mode: the branch it sells from while it holds no stock. */
  stockFromLocationId: string | null;
  acceptsReturns: boolean;
  defaultTaxGroupId: string | null;
  /** G1: the branch's own tax registration number; "" prints the business's. */
  taxRegistrationNumber: string;
};

/** The picker's entry for "no zone of its own". */
const BUSINESS_ZONE = "__business__";

const EMPTY: Draft = {
  name: "",
  code: "",
  address: "",
  phone: "",
  email: "",
  receiptHeader: "",
  receiptFooter: "",
  timezone: "",
  notes: "",
  isDefault: false,
  isActive: true,
  sellsAtCounter: true,
  stocksInventory: true,
  stockFromLocationId: null,
  acceptsReturns: true,
  defaultTaxGroupId: null,
  taxRegistrationNumber: "",
};

function draftOf(branch: LocationRow): Draft {
  return {
    name: branch.name,
    code: branch.code,
    address: branch.address,
    phone: branch.phone,
    email: branch.email,
    receiptHeader: branch.receiptHeader,
    receiptFooter: branch.receiptFooter,
    timezone: branch.timezone ?? "",
    notes: branch.notes,
    isDefault: branch.isDefault,
    isActive: branch.isActive,
    sellsAtCounter: branch.sellsAtCounter,
    stocksInventory: branch.stocksInventory,
    stockFromLocationId: branch.stockFromLocationId,
    acceptsReturns: branch.acceptsReturns,
    defaultTaxGroupId: branch.defaultTaxGroupId,
    taxRegistrationNumber: branch.taxRegistrationNumber ?? "",
  };
}

/**
 * Add or edit a branch (ported from main-app's location form, re-homed on the
 * ERP's Location: no pickup, hours or map pin; the three capabilities, the
 * receipt identity and the default tax group instead).
 *
 * The default switch is offered only where it can move: a branch that is the
 * default stays it until another is made the default, and only an account
 * that works at every branch moves it.
 */
export function BranchFormDialog({
  open,
  onOpenChange,
  branch,
  taxGroups,
  stockBranches,
  canAdminister,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  branch: LocationRow | null;
  taxGroups: Array<{ id: string; name: string }>;
  /** Kiosk mode: the active branches that hold stock, one of which a branch without stock may sell from. */
  stockBranches: Array<{ id: string; name: string }>;
  canAdminister: boolean;
  onSaved: (branch: LocationRow) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const isEditing = Boolean(branch);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [isSaving, setIsSaving] = useState(false);

  useApplyOnChange([open, branch], () => {
    if (open) setDraft(branch ? draftOf(branch) : EMPTY);
  });

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const submit = async () => {
    if (!draft.name.trim()) {
      toast.error(tSafe("branches.nameRequired", "Branch name is required"));
      return;
    }
    setIsSaving(true);
    try {
      const body: Record<string, unknown> = {
        name: draft.name.trim(),
        code: draft.code.trim(),
        address: draft.address.trim(),
        phone: draft.phone.trim(),
        email: draft.email.trim(),
        receiptHeader: draft.receiptHeader.trim(),
        receiptFooter: draft.receiptFooter.trim(),
        timezone: draft.timezone,
        notes: draft.notes.trim(),
        sellsAtCounter: draft.sellsAtCounter,
        stocksInventory: draft.stocksInventory,
        stockFromLocationId: draft.stocksInventory ? null : draft.stockFromLocationId,
        acceptsReturns: draft.acceptsReturns,
        taxRegistrationNumber: draft.taxRegistrationNumber.trim(),
      };
      if (taxGroups.length > 0) body.defaultTaxGroupId = draft.defaultTaxGroupId;
      // Only what may change: the default moves here, it is never unset here.
      if (draft.isDefault && !branch?.isDefault) body.isDefault = true;
      if (isEditing && !branch?.isDefault) body.isActive = draft.isActive;
      const saved = isEditing
        ? (await apiClient.patch<{ location: LocationRow }>(`/api/locations/${branch!.id}`, body)).location
        : (await apiClient.post<{ location: LocationRow }>("/api/locations", body)).location;
      toast.success(
        isEditing
          ? tSafe("branches.updated", "Branch saved")
          : tSafe("branches.created", "Branch added"),
      );
      onSaved(saved);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("branches.saveError", "The branch was not saved")));
    } finally {
      setIsSaving(false);
    }
  };

  const switchRow = (
    id: string,
    label: string,
    hint: string,
    checked: boolean,
    onChange: (next: boolean) => void,
    disabled = false,
  ) => (
    <div className="flex items-start justify-between gap-4 border-t pt-3 first:border-t-0 first:pt-0">
      <div>
        <Label htmlFor={id} className="text-sm font-medium">
          {label}
        </Label>
        <p className="text-muted-foreground mt-0.5 text-xs">{hint}</p>
      </div>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="scrollbar-visible max-h-[85dvh] overflow-y-auto sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>
            {isEditing
              ? tSafe("branches.editBranch", "Edit branch")
              : tSafe("branches.addBranch", "Add branch")}
          </DialogTitle>
          <DialogDescription>
            {isEditing
              ? tSafe("branches.editDescription", "Where it is, what it does, and what its receipts say.")
              : tSafe("branches.addDescription", "A shop, a kiosk or a warehouse of this business.")}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
            <div className="grid gap-2">
              <Label htmlFor="branch-name" required>{tSafe("branches.name", "Name")}</Label>
              <Input
                id="branch-name"
                value={draft.name}
                maxLength={100}
                onChange={(event) => set("name", event.target.value)}
                placeholder={tSafe("branches.namePlaceholder", "e.g. Main shop")}
                autoFocus
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="branch-code">{tSafe("branches.code", "Code")}</Label>
              <Input
                id="branch-code"
                className="uppercase"
                value={draft.code}
                maxLength={10}
                onChange={(event) =>
                  set("code", event.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ""))
                }
                placeholder="HQ"
              />
            </div>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="branch-address">{tSafe("branches.address", "Address")}</Label>
            <Textarea
              id="branch-address"
              rows={2}
              maxLength={500}
              value={draft.address}
              onChange={(event) => set("address", event.target.value)}
              placeholder={tSafe("branches.addressPlaceholder", "Street, area, city")}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor="branch-phone">{tSafe("branches.phone", "Phone")}</Label>
              <Input
                id="branch-phone"
                type="tel"
                maxLength={40}
                value={draft.phone}
                onChange={(event) => set("phone", event.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="branch-email">{tSafe("branches.email", "Email")}</Label>
              <Input
                id="branch-email"
                type="email"
                maxLength={254}
                value={draft.email}
                onChange={(event) => set("email", event.target.value)}
              />
            </div>
          </div>
          <p className="text-muted-foreground -mt-2 text-xs">
            {tSafe(
              "branches.identityHint",
              "Receipts from this branch print its own address, phone and email. Left empty, they print the business's.",
            )}
          </p>

          <div className="space-y-3 rounded-lg border p-3">
            {switchRow(
              "branch-sells",
              tSafe("branches.sellsAtCounter", "Sell over a counter here"),
              tSafe("branches.sellsAtCounterHint", "Registers may stand here. Off for a warehouse."),
              draft.sellsAtCounter,
              (next) => set("sellsAtCounter", next),
            )}
            {switchRow(
              "branch-stocks",
              tSafe("branches.stocksInventory", "Hold stock here"),
              tSafe("branches.stocksInventoryHint", "Keeps stock levels of its own. Off for a kiosk that sells from another branch's shelves."),
              draft.stocksInventory,
              (next) => set("stocksInventory", next),
            )}
            {/* Kiosk mode: a branch without stock sells from another branch's shelves. */}
            {!draft.stocksInventory ? (
              <div className="grid gap-2 border-t pt-3">
                <Label htmlFor="branch-stock-from">{tSafe("branches.stockFrom", "Sells stock from")}</Label>
                <Select
                  value={draft.stockFromLocationId ?? NO_STOCK_SOURCE}
                  onValueChange={(value) => set("stockFromLocationId", value === NO_STOCK_SOURCE ? null : value)}
                >
                  <SelectTrigger id="branch-stock-from" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_STOCK_SOURCE}>{tSafe("branches.stockFromNone", "No branch: services and untracked items only")}</SelectItem>
                    {stockBranches
                      .filter((option) => option.id !== branch?.id)
                      .map((option) => (
                        <SelectItem key={option.id} value={option.id}>
                          {option.name}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
                <p className="text-muted-foreground text-xs">
                  {tSafe(
                    "branches.stockFromHint",
                    "Its sales, returns and voids take stock from that branch's shelves, and its tills show that branch's stock. Its takings stay its own.",
                  )}
                </p>
              </div>
            ) : null}
            {switchRow(
              "branch-returns",
              tSafe("branches.acceptsReturns", "Take returns here"),
              tSafe("branches.acceptsReturnsHint", "A POS here may take goods back and refund them."),
              draft.acceptsReturns,
              (next) => set("acceptsReturns", next),
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor="branch-header">{tSafe("branches.receiptHeader", "Receipt header")}</Label>
              <Textarea
                id="branch-header"
                rows={2}
                maxLength={500}
                value={draft.receiptHeader}
                onChange={(event) => set("receiptHeader", event.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="branch-footer">{tSafe("branches.receiptFooter", "Receipt footer")}</Label>
              <Textarea
                id="branch-footer"
                rows={2}
                maxLength={500}
                value={draft.receiptFooter}
                onChange={(event) => set("receiptFooter", event.target.value)}
              />
            </div>
          </div>
          <p className="text-muted-foreground -mt-2 text-xs">
            {tSafe("branches.receiptTextHint", "Replace the lines set in Settings → Receipt for sales at this branch. Empty uses those.")}
          </p>

          {taxGroups.length > 0 ? (
            <div className="grid gap-2">
              <Label htmlFor="branch-tax">{tSafe("branches.defaultTaxGroup", "Default tax group")}</Label>
              <Select
                value={draft.defaultTaxGroupId ?? NO_TAX_GROUP}
                onValueChange={(value) => set("defaultTaxGroupId", value === NO_TAX_GROUP ? null : value)}
              >
                <SelectTrigger id="branch-tax" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_TAX_GROUP}>
                    {tSafe("branches.noTaxGroup", "The business default")}
                  </SelectItem>
                  {taxGroups.map((group) => (
                    <SelectItem key={group.id} value={group.id}>
                      {group.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-muted-foreground text-xs">
                {tSafe("branches.defaultTaxGroupHint", "Charged on a sale here when neither the product nor its category names a tax group.")}
              </p>
            </div>
          ) : null}

          {/* G1: a branch registered on its own (a GSTIN per state) prints its number instead of the business's. */}
          <div className="grid gap-2">
            <Label htmlFor="branch-tax-registration">{tSafe("branches.taxRegistrationNumber", "Tax registration number")}</Label>
            <Input
              id="branch-tax-registration"
              value={draft.taxRegistrationNumber}
              maxLength={50}
              placeholder={tSafe("branches.taxRegistrationPlaceholder", "Optional: empty prints the business's")}
              onChange={(event) => set("taxRegistrationNumber", event.target.value)}
            />
            <p className="text-muted-foreground text-xs">
              {tSafe(
                "branches.taxRegistrationHint",
                "When this branch is registered on its own (a GSTIN per state), its receipts print this number instead of the one in Settings → Tax.",
              )}
            </p>
          </div>

          {/* Roles review 12: the clock staff sign-in hours are read on here. */}
          <div className="grid gap-2">
            <Label htmlFor="branch-timezone">{tSafe("branches.timezone", "Time zone")}</Label>
            <SearchableSelect
              id="branch-timezone"
              modal
              value={draft.timezone || BUSINESS_ZONE}
              onValueChange={(value) => set("timezone", value === BUSINESS_ZONE ? "" : value)}
              options={[{ value: BUSINESS_ZONE, label: tSafe("branches.timezoneBusiness", "The business's time zone") }, ...timeZoneOptions(draft.timezone || undefined)]}
              searchPlaceholder={tSafe("admin.settings.general.searchTimezone", "Search time zones")}
            />
            <p className="text-muted-foreground text-xs">
              {tSafe("branches.timezoneHint", "The clock for the sign-in hours and access end dates of the people who work here. Reports and the books keep the business's time zone.")}
            </p>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="branch-notes">{tSafe("branches.notes", "Notes")}</Label>
            <Textarea
              id="branch-notes"
              rows={2}
              maxLength={1000}
              value={draft.notes}
              onChange={(event) => set("notes", event.target.value)}
            />
          </div>

          <div className="space-y-3 rounded-lg border p-3">
            {switchRow(
              "branch-default",
              tSafe("branches.defaultBranch", "Default branch"),
              branch?.isDefault
                ? tSafe("branches.defaultLocked", "This is the default. Make another branch the default to change it.")
                : canAdminister
                  ? tSafe("branches.defaultHint", "New records fall back to the default branch. There is always exactly one.")
                  : tSafe("branches.defaultNeedsAll", "Only someone who works at every branch can move the default."),
              draft.isDefault,
              (next) => set("isDefault", next),
              Boolean(branch?.isDefault) || !canAdminister || !draft.isActive,
            )}
            {isEditing
              ? switchRow(
                  "branch-active",
                  tSafe("branches.activeBranch", "Active"),
                  branch?.isDefault
                    ? tSafe("branches.activeDefault", "The default branch stays active.")
                    : tSafe("branches.activeHint", "A switched-off branch keeps its history but takes no new sales, stock or staff."),
                  draft.isActive,
                  (next) => set("isActive", next),
                  Boolean(branch?.isDefault) || draft.isDefault,
                )
              : null}
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={isSaving}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" onClick={() => void submit()} disabled={isSaving}>
            {isSaving ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {isEditing ? tSafe("common.save", "Save") : tSafe("branches.addBranch", "Add branch")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
