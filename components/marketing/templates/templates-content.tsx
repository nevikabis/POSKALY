"use client";

import { useCallback, useEffect, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Archive } from "@/components/icons/i/archive";
import { ArchiveRestore } from "@/components/icons/i/archive-restore";
import { Mail } from "@/components/icons/i/mail";
import { Megaphone } from "@/components/icons/i/megaphone";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { Smartphone } from "@/components/icons/i/smartphone";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Zap } from "@/components/icons/i/zap";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { PageHeader } from "@/components/common/page-header";
import { TableFrame } from "@/components/common/table-frame";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { DataTable, type DataTableAction, type DataTableColumn } from "@/components/ui/data-table";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { localeConfig, type Locale } from "@/config/i18n.config";
import { apiClient, describeApiError } from "@/lib/api/client";
import {
  AUTOMATIC_TEMPLATES,
  type AutomaticTemplateEvent,
  type MessageTemplateContent,
  type TemplateChannel,
} from "@/lib/marketing/template-catalog";
import type { AutomaticTemplateRow, PromotionalTemplateRow } from "@/lib/marketing/templates";
import { TemplateEditor, type EditorBusiness, type EditorTarget } from "./template-editor";

/**
 * Marketing → Templates (docs/CRM_PLAN.md §4.4, P12–P14): two tabs.
 *
 * - "Sent automatically": the messages posify sends on an event (a receipt,
 *   a reminder), each with today's words until the owner changes them, and
 *   which languages they changed.
 * - "Offers": the business's own offer templates, for campaigns (Phase 3),
 *   a list like the app's others: each row's ⋮ menu edits, archives or
 *   deletes it.
 *
 * Whoever holds marketing.view reads them; marketing.manage changes them.
 */

interface TemplatesData {
  locales: string[];
  defaultLocale: string;
  automatic: AutomaticTemplateRow[];
  promotional: PromotionalTemplateRow[];
}

const CHANNEL_ICON: Record<TemplateChannel, typeof Mail> = { sms: Smartphone, email: Mail };

function channelsOfContent(content: MessageTemplateContent): TemplateChannel[] {
  const texts = Object.values(content);
  return [
    ...(texts.some((text) => text.sms) ? (["sms"] as const) : []),
    ...(texts.some((text) => text.emailSubject) ? (["email"] as const) : []),
  ];
}

export function TemplatesContent({
  canManage,
  openEvent,
  business,
}: {
  canManage: boolean;
  openEvent: AutomaticTemplateEvent | null;
  business: EditorBusiness;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const { confirm } = useConfirmation();
  const [data, setData] = useState<TemplatesData | null>(null);
  const [editing, setEditing] = useState<EditorTarget | null>(null);
  const [opened, setOpened] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await apiClient.get<TemplatesData>("/api/marketing/templates"));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("marketing.templates.loadFailed", "The templates could not be loaded")));
    }
  }, [tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  const editAutomatic = useCallback((row: AutomaticTemplateRow) => {
    setEditing({ kind: "automatic", event: row.event, content: row.content, defaults: row.defaults });
  }, []);

  // ?event= (Settings → Notifications "Edit the words"): that message's editor, once.
  useEffect(() => {
    if (!data || opened || !openEvent) return;
    const row = data.automatic.find((candidate) => candidate.event === openEvent);
    if (row) editAutomatic(row);
    setOpened(true);
  }, [data, editAutomatic, openEvent, opened]);

  const languageName = (code: string) => localeConfig[code as Locale]?.nativeName ?? code;
  const channelLabel = (channel: TemplateChannel) =>
    channel === "sms" ? tSafe("marketing.templates.channel.sms", "SMS") : tSafe("marketing.templates.channel.email", "Email");
  const channelBadges = (channels: readonly TemplateChannel[]) => (
    <div className="flex flex-wrap gap-1">
      {channels.map((channel) => {
        const Icon = CHANNEL_ICON[channel];
        return (
          <Badge key={channel} variant="outline">
            <Icon aria-hidden />
            {channelLabel(channel)}
          </Badge>
        );
      })}
    </div>
  );
  const when = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium" });

  const setArchived = async (row: PromotionalTemplateRow, isActive: boolean) => {
    try {
      await apiClient.patch(`/api/marketing/templates/${row.id}`, { isActive }, { headers: { "Idempotency-Key": `template-${crypto.randomUUID()}` } });
      toast.success(
        isActive ? tSafe("marketing.templates.offers.restored", "Offer restored") : tSafe("marketing.templates.offers.archived", "Offer archived"),
      );
      await load();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("marketing.templates.saveFailed", "The template was not saved")));
    }
  };

  const remove = async (row: PromotionalTemplateRow) => {
    const ok = await confirm({
      title: tSafe("marketing.templates.offers.deleteTitle", "Delete this offer?"),
      description: tSafe("marketing.templates.offers.deleteHint", "\"{name}\" will be gone. Campaigns already sent keep their words.", { name: row.name }),
      confirmText: tSafe("marketing.templates.offers.delete", "Delete"),
      variant: "destructive",
    });
    if (!ok) return;
    try {
      await apiClient.delete(`/api/marketing/templates/${row.id}`);
      toast.success(tSafe("marketing.templates.offers.deleted", "Offer deleted"));
      await load();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("marketing.templates.offers.deleteFailed", "The offer was not deleted")));
    }
  };

  const openOffer = (row: PromotionalTemplateRow) =>
    setEditing({ kind: "promotional", id: row.id, name: row.name, content: row.content });

  const offerColumns: DataTableColumn<PromotionalTemplateRow>[] = [
    {
      id: "name",
      header: tSafe("marketing.templates.offers.name", "Name"),
      className: "min-w-[12rem]",
      cell: (row) => (
        <span data-testid={`template-offer-${row.id}`}>
          <span className="font-medium text-ink">{row.name}</span>
          {!row.isActive ? (
            <Badge variant="neutral" className="ms-2">
              {tSafe("marketing.templates.offers.archivedBadge", "Archived")}
            </Badge>
          ) : null}
        </span>
      ),
    },
    {
      id: "channels",
      header: tSafe("marketing.templates.columns.channels", "Channels"),
      cell: (row) => channelBadges(channelsOfContent(row.content)),
    },
    {
      id: "languages",
      header: tSafe("marketing.templates.offers.languages", "Languages"),
      cell: (row) => <span className="text-sm">{Object.keys(row.content).map(languageName).join(", ")}</span>,
    },
    {
      id: "updated",
      header: tSafe("marketing.templates.offers.updated", "Changed"),
      cell: (row) => <span className="text-sm whitespace-nowrap">{when(row.updatedAt)}</span>,
    },
  ];

  const offerActions = (row: PromotionalTemplateRow): DataTableAction[] => [
    {
      id: "edit",
      label: canManage ? tSafe("marketing.templates.action.edit", "Edit words") : tSafe("marketing.templates.action.view", "View"),
      icon: <Pencil className="h-4 w-4" />,
      onClick: () => openOffer(row),
    },
    ...(canManage
      ? [
          row.isActive
            ? {
                id: "archive",
                label: tSafe("marketing.templates.offers.archive", "Archive"),
                icon: <Archive className="h-4 w-4" />,
                onClick: () => void setArchived(row, false),
              }
            : {
                id: "restore",
                label: tSafe("marketing.templates.offers.restore", "Restore"),
                icon: <ArchiveRestore className="h-4 w-4" />,
                onClick: () => void setArchived(row, true),
              },
          {
            id: "delete",
            label: tSafe("marketing.templates.offers.delete", "Delete"),
            icon: <Trash2 className="h-4 w-4" />,
            variant: "destructive" as const,
            onClick: () => void remove(row),
          },
        ]
      : []),
  ];

  // The list's buttons as on the other lists; the tab bar above names it, so no title.
  const offersHeader = buildAdminCommerceTableHeader({
    title: "",
    addAction: canManage
      ? {
          id: "new-offer",
          label: tSafe("marketing.templates.offers.new", "New offer"),
          icon: <Plus className="h-4 w-4" />,
          onClick: () => setEditing({ kind: "promotional", id: null, name: "", content: {} }),
        }
      : undefined,
  });

  const loading = (
    <div className="grid gap-2">
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-10 w-full" />
    </div>
  );

  return (
    <div className="space-y-6" data-testid="marketing-templates">
      <PageHeader
        title={tSafe("marketing.templates.title", "Message templates")}
        description={tSafe(
          "marketing.templates.description",
          "The words of the messages your customers get from you, and of your offers. Until you change one, it goes out in the standard words, translated into each language.",
        )}
      />

      <Tabs defaultValue="automatic">
        <UnderlineTabsList>
          <UnderlineTabsTrigger value="automatic" icon={Zap}>
            {tSafe("marketing.templates.tabs.automatic", "Sent automatically")}
          </UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="offers" icon={Megaphone} count={data?.promotional.length}>
            {tSafe("marketing.templates.tabs.offers", "Offers")}
          </UnderlineTabsTrigger>
        </UnderlineTabsList>

        <TabsContent value="automatic" className="mt-4">
          {!data ? (
            loading
          ) : (
            <TableFrame>
              <TableHeader>
                <TableRow>
                  <TableHead>{tSafe("marketing.templates.columns.message", "Message")}</TableHead>
                  <TableHead>{tSafe("marketing.templates.columns.channels", "Channels")}</TableHead>
                  <TableHead>{tSafe("marketing.templates.columns.words", "Words")}</TableHead>
                  <TableHead className="text-right">{tSafe("marketing.templates.columns.actions", "Actions")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.automatic.map((row) => {
                  const changed = Object.keys(row.content);
                  return (
                    <TableRow key={row.event} data-testid={`template-row-${row.event}`}>
                      <TableCell className="min-w-[14rem]">
                        <p className="font-medium">{tSafe(`marketing.templates.events.${row.event}.name`, row.event)}</p>
                        <p className="text-muted-foreground text-xs">{tSafe(`marketing.templates.events.${row.event}.when`, "")}</p>
                      </TableCell>
                      <TableCell>{channelBadges(AUTOMATIC_TEMPLATES[row.event].channels)}</TableCell>
                      <TableCell className="min-w-[10rem] text-sm">
                        {changed.length === 0 ? (
                          <span className="text-muted-foreground">{tSafe("marketing.templates.status.default", "Default text")}</span>
                        ) : (
                          <span>
                            {tSafe("marketing.templates.status.changedIn", "Changed in {languages}", { languages: changed.map(languageName).join(", ") })}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button type="button" variant="outline" size="sm" onClick={() => editAutomatic(row)}>
                          <Pencil className="size-4" aria-hidden />
                          {canManage ? tSafe("marketing.templates.action.edit", "Edit words") : tSafe("marketing.templates.action.view", "View")}
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </TableFrame>
          )}
        </TabsContent>

        {/* The offers are records that come and go: a list like the others (docs/CRM_PLAN.md §14 U3). */}
        <TabsContent value="offers" className="mt-4">
          <DataTable
            data={data?.promotional ?? []}
            columns={offerColumns}
            keyField="id"
            isLoading={!data}
            loadingMode="rows"
            // Someone who may only read them has no button, and so no empty bar above the list.
            actions={offersHeader.actions.length > 0 ? offersHeader.actions : undefined}
            appearance={offersHeader.appearance}
            onRowClick={openOffer}
            rowActions={offerActions}
            rowActionsHeader={tSafe("marketing.templates.columns.actions", "Actions")}
            emptyIcon={<Megaphone className="h-10 w-10" />}
            emptyMessage={tSafe("marketing.templates.offers.empty", "No offers yet. Write one here, then send it from Campaigns.")}
          />
        </TabsContent>
      </Tabs>

      {editing && data ? (
        <TemplateEditor
          key={editing.kind === "automatic" ? editing.event : (editing.id ?? "new")}
          target={editing}
          locales={data.locales}
          defaultLocale={data.defaultLocale}
          business={business}
          canManage={canManage}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      ) : null}
    </div>
  );
}
