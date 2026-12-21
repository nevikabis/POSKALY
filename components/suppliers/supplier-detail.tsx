"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Archive } from "@/components/icons/i/archive";
import { ArchiveRestore } from "@/components/icons/i/archive-restore";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";
import { RecordHeader } from "@/components/common/record-header";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { StatusBadge } from "@/components/common/status-badge";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { useRouter } from "@/hooks/use-locale-navigation";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useCurrency } from "@/providers/currency-provider";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import { formatPartyPhone } from "@/lib/parties/contact";
import type { SupplierDetail } from "@/lib/suppliers/supplier-types";
import type { PartyNoteRow } from "@/lib/parties/party-notes";
import { SUPPLIER_DETAIL_TABS } from "./supplier-tabs";

/** One supplier: who they are, what the business owes them, then the tabs the viewer may see. */
export function SupplierDetailView({ supplierId, permissions }: { supplierId: string; permissions: string[] }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const router = useRouter();
  const { confirm } = useConfirmation();
  const { formatPrice } = useCurrency();
  const [supplier, setSupplier] = useState<SupplierDetail | null>(null);
  const [notes, setNotes] = useState<PartyNoteRow[]>([]);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("details");

  const refresh = useCallback(async () => {
    const data = await apiClient.get<{ supplier: SupplierDetail; notes: PartyNoteRow[] }>(`/api/suppliers/${supplierId}`);
    setSupplier(data.supplier);
    setNotes(data.notes);
  }, [supplierId]);

  useEffect(() => {
    refresh().catch((error) => {
      setFailed(true);
      toast.error(describeApiError(error, tSafe("suppliers.loadFailed", "The supplier could not be loaded")));
    });
  }, [refresh, tSafe]);

  const tabs = useMemo(
    () => SUPPLIER_DETAIL_TABS.filter((entry) => !entry.permission || hasPermission(permissions, entry.permission)),
    [permissions],
  );

  if (failed) {
    return <p className="text-muted-foreground py-12 text-center">{tSafe("suppliers.notFound", "This supplier was not found.")}</p>;
  }
  if (!supplier) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-28 w-full rounded-xl" />
        <DetailFormSkeleton cards={3} />
      </div>
    );
  }

  const setArchived = async (archived: boolean) => {
    setBusy(true);
    try {
      const { supplier: updated } = await apiClient.patch<{ supplier: SupplierDetail }>(`/api/suppliers/${supplier.id}`, { isActive: !archived });
      setSupplier(updated);
      toast.success(archived ? tSafe("suppliers.archived", "Supplier archived") : tSafe("suppliers.restored", "Supplier restored"));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("suppliers.form.saveFailed", "The supplier was not saved")));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const confirmed = await confirm({
      title: tSafe("suppliers.deleteTitle", "Delete {name}?", { name: supplier.name }),
      description: tSafe("suppliers.deleteDescription", "Only a supplier with no history can be deleted. Anyone with purchases or notes is archived instead."),
      confirmText: tSafe("customers.delete", "Delete"),
      cancelText: tSafe("common.cancel", "Cancel"),
      variant: "destructive",
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      await apiClient.delete(`/api/suppliers/${supplier.id}`);
      toast.success(tSafe("suppliers.deleted", "{name} was deleted", { name: supplier.name }));
      router.push("/suppliers");
    } catch (error) {
      toast.error(describeApiError(error, tSafe("suppliers.deleteFailed", "The supplier was not deleted")));
    } finally {
      setBusy(false);
    }
  };

  const contact = [supplier.contactName, formatPartyPhone(supplier.phone), supplier.email].filter(Boolean).join(" · ");

  return (
    <div className="space-y-6" data-testid="supplier-detail">
      <RecordHeader
        title={supplier.name}
        avatar={{ name: supplier.name }}
        status={!supplier.isActive ? <StatusBadge domain="customer" state="archived" label={tSafe("customers.status.archived", "Archived")} /> : null}
        meta={[supplier.code, contact].filter(Boolean).join(" · ") || undefined}
        more={
          hasPermission(permissions, "suppliers.edit") || hasPermission(permissions, "suppliers.delete") ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="secondary" size="icon" aria-label={tSafe("common.moreActions", "More actions")} disabled={busy}>
                  <MoreHorizontal className="size-4" aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {hasPermission(permissions, "suppliers.edit") ? (
                  <DropdownMenuItem onSelect={() => void setArchived(supplier.isActive)}>
                    {supplier.isActive ? <Archive className="size-4" /> : <ArchiveRestore className="size-4" />}
                    {supplier.isActive ? tSafe("customers.archive", "Archive") : tSafe("customers.restore", "Restore")}
                  </DropdownMenuItem>
                ) : null}
                {hasPermission(permissions, "suppliers.delete") ? (
                  <>
                    {hasPermission(permissions, "suppliers.edit") ? <DropdownMenuSeparator /> : null}
                    <DropdownMenuItem variant="destructive" onSelect={() => void remove()}>
                      <Trash2 className="size-4" />
                      {tSafe("customers.delete", "Delete")}
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null
        }
      >
        {supplier.payable !== null ? (
          <StatStrip>
            <StatStripCell label={tSafe("suppliers.kpi.payableAllBranches", "We owe (all branches)")} value={formatPrice(supplier.payable)} tone={supplier.payable > 0 ? "rose" : undefined} strong />
          </StatStrip>
        ) : null}
      </RecordHeader>

      <Tabs value={tab} onValueChange={setTab}>
        <UnderlineTabsList>
          {tabs.map((entry) => (
            <UnderlineTabsTrigger key={entry.key} value={entry.key} icon={entry.icon}>
              {tSafe(`suppliers.tabs.${entry.key}`, entry.label)}
            </UnderlineTabsTrigger>
          ))}
        </UnderlineTabsList>
        {tabs.map((entry) => (
          <TabsContent key={entry.key} value={entry.key} className="pt-4">
            {entry.render({
              supplier,
              notes,
              permissions,
              refresh,
              onSupplierChange: setSupplier,
              onNoteAdded: (note) => setNotes((current) => [note, ...current]),
            })}
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}
