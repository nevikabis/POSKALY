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
import { Switch } from "@/components/ui/switch";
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
import { previewDocumentNumber, type DocumentNumbering } from "@/lib/settings/sections/numbering";
import type { LocationRow } from "@/lib/locations/locations";
import type { RegisterRow } from "@/lib/locations/registers";

type Draft = {
  locationId: string;
  name: string;
  code: string;
  receiptPrefix: string;
  printerProfile: string;
  drawerKick: boolean;
  isActive: boolean;
};

const codeOnly = (value: string) => value.toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 10);

/**
 * Add or edit a register: the till a device stands at. A register stays at
 * the branch it was made for (its sessions and sales are that branch's), so
 * the branch is chosen once, when it is added.
 */
export function RegisterFormDialog({
  open,
  onOpenChange,
  register,
  branches,
  saleNumbering,
  defaultLocationId,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  register: RegisterRow | null;
  /** Branches a register may be added at: active and selling over a counter. */
  branches: LocationRow[];
  /** Settings → Numbering's sale entry, for the receipt number preview. */
  saleNumbering: DocumentNumbering;
  defaultLocationId?: string;
  onSaved: (register: RegisterRow) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const isEditing = Boolean(register);
  const [draft, setDraft] = useState<Draft>({
    locationId: "",
    name: "",
    code: "",
    receiptPrefix: "",
    printerProfile: "",
    drawerKick: true,
    isActive: true,
  });
  const [isSaving, setIsSaving] = useState(false);

  useApplyOnChange([open, register], () => {
    if (!open) return;
    setDraft(
      register
        ? {
            locationId: register.locationId,
            name: register.name,
            code: register.code,
            receiptPrefix: register.receiptPrefix,
            printerProfile: register.printerProfile,
            drawerKick: register.drawerKick,
            isActive: register.isActive,
          }
        : {
            locationId: defaultLocationId ?? branches[0]?.id ?? "",
            name: "",
            code: "",
            receiptPrefix: "",
            printerProfile: "",
            drawerKick: true,
            isActive: true,
          },
    );
  });

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const canSave = Boolean(draft.locationId && draft.name.trim() && draft.code.trim());

  const submit = async () => {
    if (!canSave) return;
    setIsSaving(true);
    try {
      const body: Record<string, unknown> = {
        name: draft.name.trim(),
        code: draft.code,
        receiptPrefix: draft.receiptPrefix,
        printerProfile: draft.printerProfile.trim(),
        drawerKick: draft.drawerKick,
      };
      if (isEditing) body.isActive = draft.isActive;
      else body.locationId = draft.locationId;
      const saved = isEditing
        ? (await apiClient.patch<{ register: RegisterRow }>(`/api/registers/${register!.id}`, body)).register
        : (await apiClient.post<{ register: RegisterRow }>("/api/registers", body)).register;
      toast.success(
        isEditing
          ? tSafe("registers.updated", "Register saved")
          : tSafe("registers.created", "Register added"),
      );
      onSaved(saved);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("registers.saveError", "The register was not saved")));
    } finally {
      setIsSaving(false);
    }
  };

  const example = previewDocumentNumber(
    { prefix: draft.receiptPrefix || saleNumbering.prefix, padding: saleNumbering.padding },
    1,
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="scrollbar-visible max-h-[85dvh] overflow-y-auto sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>
            {isEditing
              ? tSafe("registers.editRegister", "Edit register")
              : tSafe("registers.addRegister", "Add register")}
          </DialogTitle>
          <DialogDescription>
            {tSafe("registers.formDescription", "A POS at a branch. Each device picks the register it stands at.")}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          <div className="grid gap-2">
            <Label htmlFor="register-branch" required>{tSafe("registers.branch", "Branch")}</Label>
            {isEditing ? (
              <p id="register-branch" className="text-sm">
                {register?.locationName}
                <span className="text-muted-foreground ms-2 text-xs">
                  {tSafe("registers.branchFixed", "A register stays at its branch.")}
                </span>
              </p>
            ) : (
              <Select value={draft.locationId} onValueChange={(value) => set("locationId", value)}>
                <SelectTrigger id="register-branch" className="w-full">
                  <SelectValue placeholder={tSafe("registers.pickBranch", "Pick a branch")} />
                </SelectTrigger>
                <SelectContent>
                  {branches.map((branch) => (
                    <SelectItem key={branch.id} value={branch.id}>
                      {branch.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {!isEditing && branches.length === 0 ? (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                {tSafe("registers.noSellingBranch", "No active branch sells over a counter. Switch that on for a branch first.")}
              </p>
            ) : null}
          </div>

          <div className="grid gap-4 sm:grid-cols-[1fr_7rem]">
            <div className="grid gap-2">
              <Label htmlFor="register-name" required>{tSafe("registers.name", "Name")}</Label>
              <Input
                id="register-name"
                value={draft.name}
                maxLength={100}
                onChange={(event) => set("name", event.target.value)}
                placeholder={tSafe("registers.namePlaceholder", "e.g. Front POS")}
                autoFocus
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="register-code" required>{tSafe("registers.code", "Code")}</Label>
              <Input
                id="register-code"
                className="uppercase"
                value={draft.code}
                onChange={(event) => set("code", codeOnly(event.target.value))}
                placeholder="T1"
              />
            </div>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="register-prefix">{tSafe("registers.receiptPrefix", "Receipt prefix")}</Label>
            <Input
              id="register-prefix"
              className="w-40 uppercase"
              value={draft.receiptPrefix}
              onChange={(event) => set("receiptPrefix", codeOnly(event.target.value))}
              placeholder={saleNumbering.prefix}
            />
            <p className="text-muted-foreground text-xs">
              {tSafe("registers.receiptPrefixHint", "Sales here are numbered like {example}. Empty uses the sale prefix of Settings → Numbering.", {
                example,
              })}
            </p>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="register-printer">{tSafe("registers.printer", "Receipt printer")}</Label>
            <Input
              id="register-printer"
              value={draft.printerProfile}
              maxLength={100}
              onChange={(event) => set("printerProfile", event.target.value)}
              placeholder={tSafe("registers.printerPlaceholder", "e.g. EPSON TM-T20III")}
            />
            <p className="text-muted-foreground text-xs">
              {tSafe("registers.printerHint", "The printer's name in QZ Tray. Empty prints through the browser's print dialog.")}
            </p>
          </div>

          <div className="space-y-3 rounded-lg border p-3">
            <div className="flex items-start justify-between gap-4">
              <div>
                <Label htmlFor="register-drawer" className="text-sm font-medium">
                  {tSafe("registers.drawerKick", "Cash drawer")}
                </Label>
                <p className="text-muted-foreground mt-0.5 text-xs">
                  {tSafe("registers.drawerKickHint", "A drawer is wired to this register's printer. It opens on cash when Settings → Point of sale says so.")}
                </p>
              </div>
              <Switch id="register-drawer" checked={draft.drawerKick} onCheckedChange={(next) => set("drawerKick", next)} />
            </div>
            {isEditing ? (
              <div className="flex items-start justify-between gap-4 border-t pt-3">
                <div>
                  <Label htmlFor="register-active" className="text-sm font-medium">
                    {tSafe("registers.active", "Active")}
                  </Label>
                  <p className="text-muted-foreground mt-0.5 text-xs">
                    {tSafe("registers.activeHint", "A switched-off register keeps its sessions and sales, and no device can pick it.")}
                  </p>
                </div>
                <Switch id="register-active" checked={draft.isActive} onCheckedChange={(next) => set("isActive", next)} />
              </div>
            ) : null}
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={isSaving}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" onClick={() => void submit()} disabled={isSaving || !canSave}>
            {isSaving ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {isEditing ? tSafe("common.save", "Save") : tSafe("registers.addRegister", "Add register")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
