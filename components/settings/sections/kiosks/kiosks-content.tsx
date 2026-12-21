"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { QrCode } from "@/components/icons/i/qr-code";
import { ShieldOff } from "@/components/icons/i/shield-off";
import { TabletSmartphone } from "@/components/icons/i/tablet-smartphone";
import { Trash2 } from "@/components/icons/i/trash-2";
import { localeConfig, locales } from "@/config/i18n.config";
import { IconTile } from "@/components/common/icon-tile";
import { DataTable, StatusCell, type DataTableAction, type DataTableColumn } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { KioskCategoryOption, KioskRow } from "@/lib/kiosk/kiosks";
import type { LocationRow } from "@/lib/locations/locations";

type Draft = {
  locationId: string;
  name: string;
  kind: "order" | "board";
  categoryIds: string[];
  defaultLocale: string;
  active: boolean;
};

const emptyDraft = (): Draft => ({ locationId: "", name: "", kind: "order", categoryIds: [], defaultLocale: "en", active: true });

/**
 * The management surface deliberately never receives token or pairing-code
 * hashes. A code is shown exactly after create/reissue, then disappears from
 * state when the dialog closes.
 */
export function KiosksContent() {
  const tSafe = useFallbackTranslator(useTranslations());
  const [kiosks, setKiosks] = useState<KioskRow[]>([]);
  const [categories, setCategories] = useState<KioskCategoryOption[]>([]);
  const [branches, setBranches] = useState<LocationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<KioskRow | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [pairing, setPairing] = useState<{ code: string; expiresAt: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiClient.get<{ kiosks: KioskRow[]; categories: KioskCategoryOption[]; locations: LocationRow[] }>("/api/kiosks");
      setKiosks(data.kiosks);
      setCategories(data.categories);
      setBranches(data.locations.filter((location) => location.isActive));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("common.error", "Something went wrong")));
    } finally {
      setLoading(false);
    }
  }, [tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  const beginAdd = () => {
    setEditing(null);
    setDraft(emptyDraft());
    setEditorOpen(true);
  };

  const beginEdit = (kiosk: KioskRow) => {
    setEditing(kiosk);
    setDraft({
      locationId: kiosk.locationId,
      name: kiosk.name,
      kind: kiosk.kind,
      categoryIds: kiosk.categoryIds,
      defaultLocale: kiosk.defaultLocale,
      active: kiosk.isActive,
    });
    setEditorOpen(true);
  };

  const save = async () => {
    if (!draft.name.trim() || (!editing && !draft.locationId)) return;
    setSaving(true);
    try {
      const body = { ...draft, name: draft.name.trim() };
      if (editing) {
        await apiClient.patch(`/api/kiosks/${editing.id}`, { ...body, locationId: undefined });
      } else {
        const result = await apiClient.post<{ pairingCode: string; pairingExpiresAt: string }>("/api/kiosks", body);
        setPairing({ code: result.pairingCode, expiresAt: result.pairingExpiresAt });
      }
      setEditorOpen(false);
      await load();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("common.error", "Something went wrong")));
    } finally {
      setSaving(false);
    }
  };

  const reissueCode = async (kiosk: KioskRow) => {
    try {
      const result = await apiClient.post<{ pairingCode: string; pairingExpiresAt: string }>(`/api/kiosks/${kiosk.id}/pairing-code`, {});
      setPairing({ code: result.pairingCode, expiresAt: result.pairingExpiresAt });
      await load();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("common.error", "Something went wrong")));
    }
  };

  const revoke = async (kiosk: KioskRow) => {
    try {
      await apiClient.post(`/api/kiosks/${kiosk.id}/revoke`, {});
      await load();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("common.error", "Something went wrong")));
    }
  };

  const remove = async (kiosk: KioskRow) => {
    try {
      await apiClient.delete(`/api/kiosks/${kiosk.id}`);
      await load();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("common.error", "Something went wrong")));
    }
  };

  const columns = useMemo<DataTableColumn<KioskRow>[]>(
    () => [
      {
        id: "name",
        header: tSafe("kiosks.name", "Name"),
        cell: (row) => (
          <div className="flex min-w-0 items-center gap-2.5">
            <IconTile icon={<TabletSmartphone />} size="sm" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-medium">{row.name}</span>
                <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                  {row.kind === "order" ? tSafe("kiosks.order", "Order") : tSafe("kiosks.board", "Board")}
                </Badge>
              </div>
              <span className="text-muted-foreground text-xs">{row.locationName}</span>
            </div>
          </div>
        ),
      },
      {
        id: "pairing",
        header: tSafe("kiosks.pairing", "Pairing"),
        cell: (row) => (
          <Badge variant={row.isPaired ? "default" : "secondary"} className="px-1.5 py-0 text-[10px]">
            {row.isPaired ? tSafe("kiosks.paired", "Paired") : row.pairingReady ? tSafe("kiosks.codeReady", "Code ready") : tSafe("kiosks.unpaired", "Unpaired")}
          </Badge>
        ),
      },
      {
        id: "status",
        header: tSafe("common.status", "Status"),
        className: "w-[120px]",
        cell: (row) => <StatusCell status={row.isActive ? "active" : "inactive"} statusMap={{ active: { label: tSafe("registers.active", "Active"), variant: "default" }, inactive: { label: tSafe("registers.inactive", "Inactive"), variant: "secondary" } }} />,
      },
    ],
    [tSafe],
  );

  const actions = useMemo<DataTableAction[]>(
    () => [{ id: "add", label: tSafe("kiosks.add", "Add kiosk"), icon: <Plus className="h-4 w-4" />, onClick: beginAdd }],
    [tSafe],
  );

  const rowActions = useCallback(
    (row: KioskRow): DataTableAction[] => [
      { id: "edit", label: tSafe("common.edit", "Edit"), icon: <Pencil className="h-4 w-4" />, onClick: () => beginEdit(row) },
      !row.isPaired
        ? { id: "pair", label: tSafe("kiosks.pair", "Show pairing code"), icon: <QrCode className="h-4 w-4" />, disabled: !row.isActive, onClick: () => void reissueCode(row) }
        : { id: "revoke", label: tSafe("kiosks.revoke", "Revoke device"), icon: <ShieldOff className="h-4 w-4" />, variant: "destructive", onClick: () => void revoke(row) },
      { id: "delete", label: tSafe("common.delete", "Delete"), icon: <Trash2 className="h-4 w-4" />, variant: "destructive", onClick: () => void remove(row) },
    ],
    [tSafe],
  );

  return (
    <div className="space-y-4">
      <DataTable
        data={kiosks}
        columns={columns}
        keyField="id"
        isLoading={loading}
        title={tSafe("kiosks.title", "Kiosks")}
        description={tSafe("kiosks.description", "Customer-facing devices at a branch. Pairing codes expire after 15 minutes and device tokens can be revoked at any time.")}
        actions={actions}
        rowActions={rowActions}
        rowActionsHeader={tSafe("common.actions", "Actions")}
        emptyMessage={tSafe("kiosks.empty", "No kiosks yet")}
        emptyIcon={<TabletSmartphone className="h-10 w-10" />}
        dense
      />
      <KioskEditor
        open={editorOpen}
        editing={editing}
        draft={draft}
        categories={categories}
        branches={branches}
        saving={saving}
        t={tSafe}
        onOpenChange={setEditorOpen}
        onDraftChange={setDraft}
        onSave={() => void save()}
      />
      <Dialog open={Boolean(pairing)} onOpenChange={(open) => !open && setPairing(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{tSafe("kiosks.pairingTitle", "Pair this kiosk")}</DialogTitle>
            <DialogDescription>{tSafe("kiosks.description", "Customer-facing devices at a branch. Pairing codes expire after 15 minutes and device tokens can be revoked at any time.")}</DialogDescription>
          </DialogHeader>
          <p className="rounded-md border bg-muted px-4 py-3 text-center font-mono text-2xl font-semibold tracking-[0.2em]">{pairing?.code}</p>
          <DialogFooter>
            <Button type="button" onClick={() => setPairing(null)}>{tSafe("common.done", "Done")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function KioskEditor(props: {
  open: boolean;
  editing: KioskRow | null;
  draft: Draft;
  categories: KioskCategoryOption[];
  branches: LocationRow[];
  saving: boolean;
  t: (key: string, fallback: string, values?: Record<string, string | number>) => string;
  onOpenChange: (open: boolean) => void;
  onDraftChange: (draft: Draft) => void;
  onSave: () => void;
}) {
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => props.onDraftChange({ ...props.draft, [key]: value });
  const toggleCategory = (id: string) => set("categoryIds", props.draft.categoryIds.includes(id) ? props.draft.categoryIds.filter((entry) => entry !== id) : [...props.draft.categoryIds, id]);
  const canSave = Boolean(props.draft.name.trim() && (props.editing || props.draft.locationId));
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="scrollbar-visible max-h-[85dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{props.editing ? props.t("kiosks.edit", "Edit kiosk") : props.t("kiosks.add", "Add kiosk")}</DialogTitle>
          <DialogDescription>{props.t("kiosks.description", "Customer-facing devices at a branch. Pairing codes expire after 15 minutes and device tokens can be revoked at any time.")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 py-2">
          <div className="grid gap-2">
            <Label htmlFor="kiosk-name">{props.t("kiosks.name", "Name")}</Label>
            <Input id="kiosk-name" value={props.draft.name} maxLength={100} onChange={(event) => set("name", event.target.value)} autoFocus />
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor="kiosk-kind">{props.t("kiosks.kind", "Kind")}</Label>
              <Select value={props.draft.kind} onValueChange={(value) => set("kind", value as Draft["kind"])}>
                <SelectTrigger id="kiosk-kind"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="order">{props.t("kiosks.order", "Order")}</SelectItem><SelectItem value="board">{props.t("kiosks.board", "Board")}</SelectItem></SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="kiosk-language">{props.t("kiosks.language", "Default language")}</Label>
              <Select value={props.draft.defaultLocale} onValueChange={(value) => set("defaultLocale", value)}>
                <SelectTrigger id="kiosk-language"><SelectValue /></SelectTrigger>
                <SelectContent>{locales.map((locale) => <SelectItem key={locale} value={locale}>{localeConfig[locale].nativeName}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>
          {props.editing ? <p className="text-muted-foreground text-sm">{props.t("registers.branch", "Branch")}: {props.editing.locationName}</p> : <div className="grid gap-2"><Label htmlFor="kiosk-branch">{props.t("registers.branch", "Branch")}</Label><Select value={props.draft.locationId} onValueChange={(value) => set("locationId", value)}><SelectTrigger id="kiosk-branch"><SelectValue placeholder={props.t("registers.pickBranch", "Pick a branch")} /></SelectTrigger><SelectContent>{props.branches.map((branch) => <SelectItem key={branch.id} value={branch.id}>{branch.name}</SelectItem>)}</SelectContent></Select></div>}
          <div className="grid gap-2">
            <Label>{props.t("kiosks.categories", "Categories")}</Label>
            <p className="text-muted-foreground text-xs">{props.t("kiosks.allCategories", "Leave all unchecked to show every eligible category.")}</p>
            <div className="grid max-h-44 gap-2 overflow-y-auto rounded-md border p-3 sm:grid-cols-2">
              {props.categories.map((category) => <label key={category.id} className="flex items-center gap-2 text-sm"><Checkbox checked={props.draft.categoryIds.includes(category.id)} onCheckedChange={() => toggleCategory(category.id)} />{category.name}</label>)}
            </div>
          </div>
          <div className="flex items-center justify-between rounded-md border p-3">
            <Label htmlFor="kiosk-active">{props.t("registers.active", "Active")}</Label>
            <Switch id="kiosk-active" checked={props.draft.active} onCheckedChange={(value) => set("active", value)} />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)} disabled={props.saving}>{props.t("common.cancel", "Cancel")}</Button>
          <Button type="button" onClick={props.onSave} disabled={props.saving || !canSave}>{props.t("common.save", "Save")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
