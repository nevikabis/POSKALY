"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { PagePrimary } from "@/components/common/section-page";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { Plug } from "@/components/icons/i/plug";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { hGet, hPost, hPut, type RatePlan, type RoomType } from "@/lib/hotel/hotel-api";
import { cn } from "@/lib/utils";
import type { Channel, ChannelBranch } from "./channel-view";

interface ConnectionDraft {
  id: string | null;
  provider: string;
  name: string;
  propertyId: string;
  locationId: string;
  enabled: boolean;
  apiKey: string;
  webhookSecret: string;
  version: number | null;
}

/**
 * BT Wave 3 Lane H4 (D-788): channel manager connections: add or change one (the provider, the hotel's property id, the
 * branch, on/off; the API key and webhook secret are typed in and never shown again, only their last four), the webhook address
 * to give the provider, room-type and rate-plan mappings to the channel's codes, what waits to be pushed and a push now.
 */
export function ConnectionsSection({ branches, workingBranchId }: { branches: ChannelBranch[]; workingBranchId: string | null }) {
  const t = useFallbackTranslator(useTranslations());
  const [channels, setChannels] = useState<Channel[]>([]);
  const [providers, setProviders] = useState<Array<{ id: string; label: string }>>([]);
  const [draft, setDraft] = useState<ConnectionDraft | null>(null);
  const [open, setOpen] = useState<Channel | null>(null);
  const [types, setTypes] = useState<RoomType[]>([]);
  const [plans, setPlans] = useState<RatePlan[]>([]);
  const [mapping, setMapping] = useState({ kind: "room_type" as "room_type" | "rate_plan", roomTypeId: "", ratePlanId: "", channelCode: "" });

  const load = useCallback(async () => {
    try {
      setChannels((await hGet<{ channels: Channel[] }>("/channels")).channels);
    } catch (error) {
      toast.error(describeApiError(error, t("hotelChannels.loadFailed", "It could not be loaded")));
    }
  }, [t]);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    hGet<{ providers: Array<{ id: string; label: string }> }>("/channels/providers").then((answer) => setProviders(answer.providers)).catch(() => setProviders([]));
    hGet<{ roomTypes: RoomType[] }>("/room-types").then((answer) => setTypes(answer.roomTypes)).catch(() => setTypes([]));
    hGet<{ ratePlans: RatePlan[] }>("/rate-plans").then((answer) => setPlans(answer.ratePlans)).catch(() => setPlans([]));
  }, []);

  const show = async (id: string) => {
    try {
      setOpen(await hGet<Channel>(`/channels/${id}`));
    } catch (error) {
      toast.error(describeApiError(error, t("hotelChannels.loadFailed", "It could not be loaded")));
    }
  };

  const run = async (work: () => Promise<Channel | unknown>, after?: () => void) => {
    try {
      const answer = await work();
      after?.();
      await load();
      if (open) await show(open.id);
      return answer;
    } catch (error) {
      toast.error(describeApiError(error, t("hotelChannels.saveFailed", "It could not be saved")));
      return null;
    }
  };

  const save = (value: ConnectionDraft) => {
    const body = {
      provider: value.provider,
      name: value.name.trim(),
      propertyId: value.propertyId.trim(),
      locationId: value.locationId,
      enabled: value.enabled,
      ...(value.apiKey ? { apiKey: value.apiKey } : {}),
      ...(value.webhookSecret ? { webhookSecret: value.webhookSecret } : {}),
      ...(value.version ? { version: value.version } : {}),
    };
    return run(() => (value.id ? hPut(`/channels/${value.id}`, body) : hPost("/channels", body)), () => setDraft(null));
  };

  const edit = (channel: Channel): ConnectionDraft => ({ id: channel.id, provider: channel.provider, name: channel.name, propertyId: channel.propertyId, locationId: channel.locationId, enabled: channel.enabled, apiKey: "", webhookSecret: "", version: channel.version });

  const columns: RecordColumn[] = [
    { key: "name", head: t("hotelChannels.channels.name", "Name"), width: "minmax(0,1fr)" },
    { key: "provider", head: t("hotelChannels.channels.provider", "Channel manager"), width: "minmax(0,16rem)" },
    { key: "mappings", head: t("hotelChannels.channels.mappingsHead", "Mappings"), width: "9rem" },
    { key: "status", width: "6rem" },
    { key: "actions", width: "11rem" },
  ];
  const close = () => setOpen(null);

  return (
    <div className="space-y-4">
      <PagePrimary>
        <Button onClick={() => setDraft({ id: null, provider: providers[0]?.id ?? "", name: "", propertyId: "", locationId: workingBranchId ?? branches[0]?.id ?? "", enabled: false, apiKey: "", webhookSecret: "", version: null })}>
          {t("hotelChannels.channels.add", "Connect a channel manager")}
        </Button>
      </PagePrimary>

      {channels.length === 0 ? (
        <EmptyState kind="empty" icon={<Plug />} title={t("hotelChannels.channels.emptyTitle", "No channel manager connected")} description={t("hotelChannels.channels.emptyText", "Connect a channel manager to take bookings from the online travel sites and push your rooms and rates to them.")} />
      ) : (
        <RecordList columns={columns}>
          <RecordRows>
            {channels.map((channel) => (
              <li key={channel.id}>
                <div className={cn(RECORD_ROW, "hover:bg-card")}>
                  <RecordLead>
                    <span className="block truncate text-body font-semibold text-ink">{channel.name}</span>
                    <RecordFold className="text-caption">{channel.providerLabel ?? channel.provider} · {channel.propertyId}</RecordFold>
                  </RecordLead>
                  <RecordCell className="text-ink-2">
                    {channel.providerLabel ?? channel.provider} · {channel.propertyId}
                    {channel.lastPushError ? <span className="block truncate text-status-danger-ink">{channel.lastPushError}</span> : null}
                  </RecordCell>
                  <RecordCell className="text-ink-2">{t("hotelChannels.channels.mappings", "{count} mappings", { count: channel.mappings.length })}</RecordCell>
                  <RecordCell><Badge variant={channel.enabled ? "success" : "neutral"}>{channel.enabled ? t("hotelChannels.channels.on", "On") : t("hotelChannels.channels.off", "Off")}</Badge></RecordCell>
                  <RecordEnd>
                    <span className="flex gap-1">
                      <Button variant="secondary" onClick={() => void show(channel.id)}>{t("hotelChannels.open", "Open")}</Button>
                      <Button variant="ghost" onClick={() => setDraft(edit(channel))}>{t("hotelChannels.edit", "Edit")}</Button>
                    </span>
                  </RecordEnd>
                </div>
              </li>
            ))}
          </RecordRows>
        </RecordList>
      )}

      {draft ? (
        <FormDialog
          size="lg"
          title={draft.id ? t("hotelChannels.edit", "Edit") : t("hotelChannels.channels.add", "Connect a channel manager")}
          onClose={() => setDraft(null)}
          testId="channel-form"
          foot={
            <>
              <Button variant="secondary" onClick={() => setDraft(null)}>{t("hotelChannels.cancel", "Cancel")}</Button>
              <Button onClick={() => void save(draft)} disabled={!draft.name.trim() || !draft.propertyId.trim() || !draft.provider || !draft.locationId}>{t("hotelChannels.save", "Save")}</Button>
            </>
          }
        >
          <FormSection>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="channel-provider" label={t("hotelChannels.channels.provider", "Channel manager")}>
                <NativeSelect id="channel-provider" value={draft.provider} onChange={(event) => setDraft({ ...draft, provider: event.target.value })}>
                  {providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.label}</option>)}
                </NativeSelect>
              </FormField>
              <FormField id="channel-name" label={t("hotelChannels.channels.name", "Name")}>
                <Input id="channel-name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
              </FormField>
              <FormField id="channel-property" label={t("hotelChannels.channels.propertyId", "Property id at the channel manager")}>
                <Input id="channel-property" value={draft.propertyId} onChange={(event) => setDraft({ ...draft, propertyId: event.target.value })} />
              </FormField>
              {branches.length > 1 ? (
                <FormField id="channel-branch" label={t("hotelChannels.branch", "Branch")}>
                  <NativeSelect id="channel-branch" value={draft.locationId} onChange={(event) => setDraft({ ...draft, locationId: event.target.value })}>
                    {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                  </NativeSelect>
                </FormField>
              ) : null}
              <FormField id="channel-api-key" label={t("hotelChannels.channels.apiKey", "API key (kept sealed)")}>
                <Input id="channel-api-key" type="password" autoComplete="off" value={draft.apiKey} onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })} />
              </FormField>
              <FormField id="channel-webhook-secret" label={t("hotelChannels.channels.webhookSecret", "Webhook secret (kept sealed)")}>
                <Input id="channel-webhook-secret" type="password" autoComplete="off" value={draft.webhookSecret} onChange={(event) => setDraft({ ...draft, webhookSecret: event.target.value })} />
              </FormField>
            </div>
            <label className="flex items-center gap-2 text-small">
              <Checkbox checked={draft.enabled} onCheckedChange={(checked) => setDraft({ ...draft, enabled: checked })} />
              {t("hotelChannels.channels.enabled", "On: take bookings and push availability")}
            </label>
          </FormSection>
        </FormDialog>
      ) : null}

      {open ? (
        <FormDialog
          size="lg"
          title={open.name}
          onClose={close}
          testId="channel-detail"
          foot={
            <>
              <Button variant="ghost" onClick={close}>{t("hotelChannels.close", "Close")}</Button>
              <Button variant="secondary" onClick={() => void run(() => hPost(`/channels/${open.id}/webhook`, {}))}>{t("hotelChannels.channels.renew", "New webhook address")}</Button>
              <Button onClick={() => void run(() => hPost(`/channels/${open.id}/push`, {}))}>{t("hotelChannels.channels.pushNow", "Push now")}</Button>
            </>
          }
        >
          <FormSection>
            <div className="space-y-1 text-small">
              <div>{t("hotelChannels.channels.webhook", "Webhook address")}: <code className="break-all">{open.webhookPath ? `${typeof window === "undefined" ? "" : window.location.origin}${open.webhookPath}` : "—"}</code></div>
              <div>{t("hotelChannels.channels.keys", "Keys")}: {open.apiKeyLast4 ? `••••${open.apiKeyLast4}` : "—"} / {open.webhookSecretLast4 ? `••••${open.webhookSecretLast4}` : "—"}</div>
              {open.backlog ? <div>{t("hotelChannels.channels.backlog", "{waiting} nights wait to be pushed, {failing} failing", { waiting: open.backlog.waiting, failing: open.backlog.failing })}</div> : null}
            </div>
          </FormSection>
          <FormSection title={t("hotelChannels.channels.mappingsHead", "Mappings")}>
            {open.mappings.length === 0 ? (
              <EmptyState kind="empty" variant="inline" title={t("hotelChannels.channels.noMappings", "No room type or rate plan is mapped yet")} />
            ) : (
              <ul className="divide-y divide-border rounded-card border border-border bg-card text-small">
                {open.mappings.map((row) => (
                  <li key={row.id} className="flex items-center justify-between gap-3 px-3 py-2">
                    <span className="min-w-0 truncate">
                      <span className="text-ink-2">{row.kind === "room_type" ? t("hotelChannels.channels.roomType", "Room type") : t("hotelChannels.channels.ratePlan", "Rate plan")}</span> · {row.roomTypeName}{row.ratePlanName ? ` · ${row.ratePlanName}` : ""} · <span className="font-mono">{row.channelCode}</span>
                    </span>
                    <Button variant="ghost" onClick={() => void run(() => hPost(`/channels/${open.id}/mappings/${row.id}/remove`, {}))}>{t("hotelChannels.remove", "Remove")}</Button>
                  </li>
                ))}
              </ul>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField id="mapping-kind" label={t("hotelChannels.channels.kind", "Map")}>
                <NativeSelect id="mapping-kind" value={mapping.kind} onChange={(event) => setMapping({ ...mapping, kind: event.target.value as "room_type" | "rate_plan" })}>
                  <option value="room_type">{t("hotelChannels.channels.roomType", "Room type")}</option>
                  <option value="rate_plan">{t("hotelChannels.channels.ratePlan", "Rate plan")}</option>
                </NativeSelect>
              </FormField>
              <FormField id="mapping-room-type" label={t("hotelChannels.channels.roomType", "Room type")}>
                <NativeSelect id="mapping-room-type" value={mapping.roomTypeId} onChange={(event) => setMapping({ ...mapping, roomTypeId: event.target.value, ratePlanId: "" })}>
                  <option value="">—</option>
                  {types.map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}
                </NativeSelect>
              </FormField>
              {mapping.kind === "rate_plan" ? (
                <FormField id="mapping-rate-plan" label={t("hotelChannels.channels.ratePlan", "Rate plan")}>
                  <NativeSelect id="mapping-rate-plan" value={mapping.ratePlanId} onChange={(event) => setMapping({ ...mapping, ratePlanId: event.target.value })}>
                    <option value="">—</option>
                    {plans.filter((plan) => plan.roomType.id === mapping.roomTypeId).map((plan) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
                  </NativeSelect>
                </FormField>
              ) : null}
              <FormField id="mapping-code" label={t("hotelChannels.channels.code", "Channel's code")}>
                <Input id="mapping-code" value={mapping.channelCode} onChange={(event) => setMapping({ ...mapping, channelCode: event.target.value })} />
              </FormField>
            </div>
            <div className="flex justify-end">
              <Button
                variant="secondary"
                disabled={!mapping.roomTypeId || !mapping.channelCode.trim() || (mapping.kind === "rate_plan" && !mapping.ratePlanId)}
                onClick={() => void run(() => hPost(`/channels/${open.id}/mappings`, { kind: mapping.kind, roomTypeId: mapping.roomTypeId, ratePlanId: mapping.kind === "rate_plan" ? mapping.ratePlanId : null, channelCode: mapping.channelCode.trim() }), () => setMapping({ ...mapping, channelCode: "" }))}
              >
                {t("hotelChannels.channels.map", "Map")}
              </Button>
            </div>
          </FormSection>
        </FormDialog>
      ) : null}
    </div>
  );
}
