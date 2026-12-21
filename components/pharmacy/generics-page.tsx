"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Ellipsis } from "@/components/icons/i/ellipsis";
import { Pill } from "@/components/icons/i/pill";
import { Search } from "@/components/icons/i/search";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar, SearchField } from "@/components/common/filters-bar";
import { FormDialog, FormField } from "@/components/common/form-dialog";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { IconTile } from "@/components/common/icon-tile";
import { RecordCell, RecordEnd, RecordLead, RecordList, RecordLoading, RecordRows, RECORD_ROW, type RecordColumn } from "@/components/common/record-list";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import type { MedicineGeneric } from "@/lib/pharmacy/medicine-view";

type Shown = "active" | "archived";
type Load = { state: "loading" } | { state: "error"; message: string; failure: unknown } | { state: "ready"; items: MedicineGeneric[] };
type Asking = { kind: "add" } | { kind: "rename"; generic: MedicineGeneric } | { kind: "archive"; generic: MedicineGeneric };

/**
 * BT T1 Pharmacy (D-757): Products → Generics, at `/products/generics` (a pharmacy's alone, `products.view`): the shop's generic
 * index, each active ingredient once, with how many products' medicines name it. `products.edit` adds, renames, archives and
 * restores (an archived generic stays on the medicines that have it and is offered for no new one). A medicine's generics
 * are set on its product page; a name typed there joins this index.
 *
 * POS-107 1D: a `RecordList` under a `FiltersBar`, "Add generic" in the header, add and rename in a small dialog, archive asks first.
 */
export function GenericsPage({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations("pharmacy.generics");
  const [shown, setShown] = useState<Shown>("active");
  const [search, setSearch] = useState("");
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [asking, setAsking] = useState<Asking | null>(null);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const read = useCallback(async () => {
    try {
      const answer = await native(api.GET("/api/v1/pharmacy/generics", { params: { query: { status: shown, ...(search.trim() ? { search: search.trim() } : {}) } } }));
      setLoad({ state: "ready", items: answer.items });
    } catch (error) {
      setLoad({ state: "error", message: describeApiError(error, t("loadFailed")), failure: error });
    }
  }, [shown, search, t]);

  useEffect(() => {
    const timer = setTimeout(() => void read(), search ? 250 : 0);
    return () => clearTimeout(timer);
  }, [read, search]);

  const items = load.state === "ready" ? load.items : [];
  const filtered = search.trim() !== "";

  const close = () => {
    setAsking(null);
    setName("");
    setProblem(null);
  };

  /** One write at a time; the dialog stays open with what was typed when it fails. */
  async function act(work: () => Promise<unknown>, done: string) {
    if (busy) return;
    setBusy(true);
    try {
      await work();
      toast.success(done);
      close();
      await read();
    } catch (error) {
      setProblem(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  const add = () => act(() => native(api.POST("/api/v1/pharmacy/generics", { body: { name: name.trim() } })), t("added"));
  const rename = (generic: MedicineGeneric) => act(() => native(api.PATCH("/api/v1/pharmacy/generics/{id}", { params: { path: { id: generic.id } }, body: { name: name.trim() } })), t("renamed"));
  const setStatus = (generic: MedicineGeneric, status: Shown) =>
    act(() => native(api.PATCH("/api/v1/pharmacy/generics/{id}", { params: { path: { id: generic.id } }, body: { status } })), status === "archived" ? t("archivedDone") : t("restored"));

  const columns: RecordColumn[] = [
    { key: "generic", head: t("columnGeneric"), icon: Pill, width: "minmax(0,1fr)" },
    { key: "medicines", head: t("columnMedicines"), width: "9rem", end: true },
    ...(canEdit ? [{ key: "menu", width: "3.5rem" }] : []),
  ];

  const dialog = asking && asking.kind !== "archive" ? asking : null;

  return (
    <PageShell data-testid="medicine-generics">
      <PageHeader
        title={t("title")}
        count={load.state === "ready" ? items.length : undefined}
        description={t("description")}
        primary={canEdit ? <Button onClick={() => { setName(""); setAsking({ kind: "add" }); }} data-add-generic="">{t("add")}</Button> : undefined}
      />

      <FiltersBar onClear={filtered ? () => setSearch("") : undefined}>
        <SearchField label={t("search")} value={search} onChange={setSearch} />
        <NativeSelect value={shown} onChange={(event) => setShown(event.target.value as Shown)} aria-label={t("show")}>
          <option value="active">{t("active")}</option>
          <option value="archived">{t("archived")}</option>
        </NativeSelect>
      </FiltersBar>

      {load.state === "error" ? (
        <EmptyState kind="error" title={load.message} failure={load.failure} onRetry={() => void read()} retryLabel={t("retry")} />
      ) : load.state === "loading" ? (
        <RecordList columns={columns} aria-busy="true">
          <RecordLoading rows={6} face />
        </RecordList>
      ) : items.length === 0 ? (
        filtered ? (
          <EmptyState kind="filtered" icon={<Search />} title={t("noMatch")} primary={<Button variant="secondary" onClick={() => setSearch("")}>{t("clearSearch")}</Button>} />
        ) : shown === "active" ? (
          <EmptyState kind="empty" icon={<Pill />} title={t("emptyTitle")} description={t("emptyHelp")} />
        ) : (
          <EmptyState kind="empty" icon={<Pill />} title={t("noneArchived")} />
        )
      ) : (
        <RecordList columns={columns}>
          <RecordRows>
            {items.map((generic) => (
              <li key={generic.id} className={RECORD_ROW} data-generic={generic.name}>
                <RecordLead mark={<IconTile icon={<Pill />} size="sm" />}>
                  <span className="block truncate text-body font-semibold text-ink">{generic.name}</span>
                  <span className="block truncate text-caption text-ink-3 @3xl/records:hidden">{t("products", { count: generic.productCount })}</span>
                </RecordLead>
                <RecordCell end className="text-ink-2">{t("products", { count: generic.productCount })}</RecordCell>
                {canEdit ? (
                  <RecordEnd className="@3xl/records:justify-center @3xl/records:px-1">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <IconButton label={t("actionsFor", { name: generic.name })} disabled={busy}>
                          <Ellipsis aria-hidden />
                        </IconButton>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => { setName(generic.name); setAsking({ kind: "rename", generic }); }}>{t("rename")}</DropdownMenuItem>
                        {generic.status === "active" ? (
                          <DropdownMenuItem onSelect={() => setAsking({ kind: "archive", generic })}>{t("archive")}</DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem onSelect={() => void setStatus(generic, "active")}>{t("restore")}</DropdownMenuItem>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </RecordEnd>
                ) : null}
              </li>
            ))}
          </RecordRows>
        </RecordList>
      )}

      {dialog ? (
        <FormDialog
          size="sm"
          title={dialog.kind === "add" ? t("addTitle") : t("renameTitle")}
          onClose={close}
          foot={
            <>
              <Button type="button" variant="secondary" onClick={close} disabled={busy}>{t("cancel")}</Button>
              <Button type="submit" form="generic-form" loading={busy} disabled={!name.trim()}>{dialog.kind === "add" ? t("add") : t("save")}</Button>
            </>
          }
        >
          <form
            id="generic-form"
            className="py-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!name.trim()) return;
              void (dialog.kind === "add" ? add() : rename(dialog.generic));
            }}
          >
            <FormField id="generic-name" label={t("nameLabel")} error={problem}>
              <Input id="generic-name" value={name} maxLength={120} placeholder={t("newPlaceholder")} autoFocus onChange={(event) => setName(event.target.value)} />
            </FormField>
          </form>
        </FormDialog>
      ) : null}

      <ConfirmDialog
        open={asking?.kind === "archive"}
        onOpenChange={(open) => (open ? undefined : close())}
        title={asking?.kind === "archive" ? t("archiveAsk", { name: asking.generic.name }) : ""}
        description={t("archiveAskHelp")}
        confirmText={t("archive")}
        cancelText={t("cancel")}
        loading={busy}
        onConfirm={() => asking?.kind === "archive" && void setStatus(asking.generic, "archived")}
      />
    </PageShell>
  );
}
