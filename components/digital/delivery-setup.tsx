"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Coins } from "@/components/icons/i/coins";
import { FileDown } from "@/components/icons/i/file-down";
import { KeyRound } from "@/components/icons/i/key-round";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Send } from "@/components/icons/i/send";
import { Webhook } from "@/components/icons/i/webhook";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { PageHeader } from "@/components/common/page-header";
import { FormActionBar } from "@/components/common/action-bar";
import { FormLayout } from "@/components/common/form-layout";
import { EmptyState } from "@/components/common/empty-state";
import { OptionCard, OptionCardGroup } from "@/components/common/option-card";
import { DELIVERY_STATES } from "@/components/patterns/delivery-log";
import { MaskedSecret, SecretRevealDialog } from "@/components/patterns/secret-reveal";
import { StatusMark } from "@/components/patterns/status-mark";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { ApiClientError, describeApiError } from "@/lib/api/client";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { getDigitalProduct, listPools, createPool, rollSecret, saveDigitalProduct, testProvider, uploadDigitalFile, type DeliveryKind, type DigitalItem, type ItemBody } from "./digital-client";
import { ErrorView, LoadingRows, PAGE_CLASS } from "./parts";
import { SETUP_STATES } from "./statuses";
import { formatBytes, num, useLoad } from "./use-load";
import { DIGITAL_REGIONS, MAX_DAILY_LIMIT, REGION_NAMES, REGION_NOTE_MAX, regionLineOf, regionWarns, type DigitalRegion } from "@/lib/digital/region-words";

/** BT T3 (D-773): the daily limit as typed (pure): blank is no limit; null when it is not a whole number from 1 to 1,000. */
export function dailyLimitOf(text: string): { value: number | null } | null {
  const trimmed = text.trim();
  if (!trimmed) return { value: null };
  const value = Number(trimmed);
  return Number.isInteger(value) && value >= 1 && value <= MAX_DAILY_LIMIT ? { value } : null;
}

const LINK_CHOICES = [
  { hours: 24, key: "cg3Dg.link.24h", fallback: "24 hours" },
  { hours: 72, key: "cg3Dg.link.3d", fallback: "3 days" },
  { hours: 168, key: "cg3Dg.link.7d", fallback: "7 days" },
  { hours: 720, key: "cg3Dg.link.30d", fallback: "30 days" },
] as const;

/**
 * DG2 Delivery setup (`/products/digital/[productId]`), archetype A3 (main 760, side 320, sticky action bar): how one digital
 * product reaches the customer, as four option cards (a code from a pool, a file download, a provider call, a service credit),
 * each with its own fields, and the channels it may use. A change applies to new sales only. Needs `digital.manage`
 * (`canManage` false: the page reads, it does not change). A provider's signing secret is shown once when made or rolled.
 *
 * BT T3 Digital Goods (D-773): a digital goods shop (`limitsOn`, the type-only `digital.review`) also sets how many units one
 * customer may buy in a day (the till refuses more; an offline sale over it waits for review) and where the item works (the till
 * warns before adding it; the receipt, the message and the link page say it). Another type's page neither shows nor sends them.
 */
export function DeliverySetup({ productId, canManage, limitsOn = false }: { productId: string; canManage: boolean; limitsOn?: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const fp = useCurrencyFormatter();
  const [load, reload] = useLoad(() => getDigitalProduct(productId), [productId], tSafe("cg3Dg.errorTitle", "Could not load this"));
  const [pools, reloadPools] = useLoad(() => listPools(), [], tSafe("cg3Dg.errorTitle", "Could not load this"));
  const [draft, setDraft] = useState<ItemBody | null>(null);
  // The draft as it was loaded or last saved, so the save bar shows only after a change (B3).
  const [baseline, setBaseline] = useState("");
  const [fileInfo, setFileInfo] = useState<DigitalItem["file"]>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; response: string } | null>(null);
  const [newPool, setNewPool] = useState("");
  const [limitText, setLimitText] = useState("");
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (load.state !== "ready") return;
    const item = load.data;
    setFileInfo(item.file);
    const loaded: ItemBody = {
      delivery: item.delivery ?? "code",
      poolId: item.poolId,
      printOnReceipt: item.printOnReceipt,
      instructions: item.instructions ?? "",
      linkHours: (item.linkHours as 24 | 72 | 168 | 720) ?? 168,
      maxDownloads: item.maxDownloads,
      provider: item.provider ? { url: item.provider.url, undoOnRefund: item.provider.undoOnRefund } : { url: "", undoOnRefund: false },
      credit: item.credit ? { amount: num(item.credit.amount), unit: item.credit.unit, expiresDays: item.credit.expiresDays } : { amount: 0, unit: "minutes", expiresDays: null },
      channels: item.channels,
      ...(limitsOn ? { dailyLimit: item.dailyLimit, region: item.region, regionNote: item.regionNote ?? "" } : {}),
      version: item.version,
    };
    setLimitText(item.dailyLimit === null ? "" : String(item.dailyLimit));
    setDraft(loaded);
    setBaseline(JSON.stringify(loaded));
  }, [load, limitsOn]);

  if (load.state === "loading" || !draft) return load.state === "error" ? <div className={PAGE_CLASS}><ErrorView message={load.message} onRetry={reload} /></div> : <div className={PAGE_CLASS}><LoadingRows rows={5} /></div>;
  if (load.state === "error") return <div className={PAGE_CLASS}><ErrorView message={load.message} onRetry={reload} /></div>;
  const item = load.data;

  if (!item.isDigitalKind) {
    return (
      <div className={PAGE_CLASS} data-testid="delivery-setup">
        <EmptyState kind="empty" title={item.name} description={tSafe("cg3Dg.notDigital", "This product is not digital. Change its kind on the product page.")} primary={<Button asChild><Link href={`/products/${item.productId}/edit`}>{tSafe("cg3Dg.openProduct", "Open the product")}</Link></Button>} />
      </div>
    );
  }

  const dirty = JSON.stringify(draft) !== baseline;
  const patch = (change: Partial<ItemBody>) => setDraft((current) => (current ? { ...current, ...change } : current));
  const channels = draft.channels ?? item.channels;
  const poolRows = pools.state === "ready" ? pools.data.items : [];

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    try {
      const stored = await uploadDigitalFile(productId, file);
      patch({ file: stored });
      setFileInfo({ name: stored.name, size: stored.size, contentType: stored.contentType });
    } catch (error) {
      toast.error(describeApiError(error, tSafe("cg3Dg.uploadFailed", "The file was not uploaded")));
    } finally {
      setUploading(false);
    }
  };

  const makePool = async () => {
    if (!newPool.trim()) return;
    try {
      const pool = await createPool({ name: newPool.trim() });
      reloadPools();
      patch({ poolId: pool.id });
      setNewPool("");
    } catch (error) {
      toast.error(describeApiError(error, tSafe("cg3Dg.poolFailed", "The pool was not made")));
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      const body: ItemBody = { ...draft };
      if (draft.delivery !== "provider") body.provider = null;
      if (limitsOn) {
        const limit = dailyLimitOf(limitText);
        if (!limit) {
          toast.error(tSafe("digitalLimits.limitInvalid", "The daily limit is a whole number from 1 to 1,000, or blank"));
          return;
        }
        body.dailyLimit = limit.value;
        body.regionNote = regionWarns(draft.region) ? draft.regionNote?.trim() || null : null;
      }
      const result = await saveDigitalProduct(productId, body);
      if (result.secret) setSecret(result.secret);
      toast.success(tSafe("cg3Dg.saved", "Delivery saved"));
      reload();
    } catch (error) {
      toast.error(error instanceof ApiClientError && error.status === 412 ? tSafe("cg3Dg.changedSinceRead", "This setup changed since you opened it. Reload and try again.") : describeApiError(error, tSafe("cg3Dg.saveFailed", "The delivery was not saved")));
    } finally {
      setSaving(false);
    }
  };

  const sendTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      setTest(await testProvider(productId));
      reload();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("cg3Dg.testFailed", "The test call could not be sent")));
    } finally {
      setTesting(false);
    }
  };

  const roll = async () => {
    try {
      setSecret((await rollSecret(productId)).secret);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("cg3Dg.rollFailed", "The secret was not rolled")));
    }
  };

  const channelRow = (id: "receipt" | "sms" | "email" | "portal", label: string) => (
    <div key={id} className="flex items-center justify-between gap-3 py-2">
      <Label htmlFor={`channel-${id}`} className="font-normal">{label}</Label>
      <Switch id={`channel-${id}`} checked={id === "receipt" ? true : Boolean(channels[id])} disabled={id === "receipt" || !canManage} onCheckedChange={(checked) => patch({ channels: { ...channels, [id]: checked } })} />
    </div>
  );

  const sideColumn = (
    <>
          <Card>
            <CardContent className="flex items-center gap-3 pt-6">
              {item.imageUrl ? <img src={item.imageUrl} alt="" className="size-14 rounded-control object-cover" /> : <span aria-hidden className="size-14 rounded-control bg-subtle" />}
              <div className="min-w-0">
                <p className="truncate text-body font-medium">{item.name}</p>
                <p className="text-small text-ink-2 tabular-nums">{fp(num(item.price))}</p>
                <span className="text-caption text-ink-3">{tSafe("cg3Dg.chipDigital", "Digital")}</span>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>{tSafe("cg3Dg.last30", "Last 30 days")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-small">
              <p className="flex justify-between"><span className="text-ink-2">{tSafe("cg3Dg.stat.sent", "Sent")}</span><span className="tabular-nums">{item.sent30}</span></p>
              <p className="flex justify-between"><span className="text-ink-2">{tSafe("cg3Dg.stat.failed", "Failed")}</span><span className="tabular-nums">{item.failed30}</span></p>
              <p className="flex justify-between"><span className="text-ink-2">{tSafe("cg3Dg.stat.revoked", "Revoked")}</span><span className="tabular-nums">{item.revoked30}</span></p>
              <Link href="/products/digital/fulfilments" className="inline-block pt-1 text-action-ink underline-offset-4 hover:underline">
                {tSafe("cg3Dg.openLog", "Open fulfilment log")}
              </Link>
            </CardContent>
          </Card>
    </>
  );

  return (
    <form onSubmit={submit} className={PAGE_CLASS} data-testid="delivery-setup">
      <PageHeader
        title={item.name}
        status={<StatusMark entry={item.ready ? SETUP_STATES.ready : SETUP_STATES.not_set_up} label={item.ready ? tSafe("cg3Dg.setup.ready", "Ready") : tSafe("cg3Dg.setup.notSetUp", "Not set up")} />}
      />
      {!canManage ? <p className="text-small text-ink-2">{tSafe("cg3Dg.readOnly", "You can look at this setup. Ask an owner to change it.")}</p> : null}

      <FormLayout
        side={sideColumn}
        actionBar={
          canManage ? (
            <FormActionBar
              mode="edit"
              dirty={dirty}
              saving={saving || uploading}
              note={tSafe("admin.settings.saveBar.unsaved", "Unsaved changes")}
              saveLabel={tSafe("cg3Dg.save", "Save")}
              cancelLabel={tSafe("admin.settings.saveBar.discard", "Discard")}
              onCancel={() => setDraft(JSON.parse(baseline) as ItemBody)}
              saveTestId="delivery-save"
            />
          ) : undefined
        }
      >
          <Card>
            <CardHeader>
              <CardTitle>{tSafe("cg3Dg.how", "How it is delivered")}</CardTitle>
              <CardDescription>{tSafe("cg3Dg.howHelp", "A change applies to new sales only.")}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <OptionCardGroup value={draft.delivery} onValueChange={(value) => patch({ delivery: value as DeliveryKind })} disabled={!canManage} className="gap-2">
                <OptionCard value="code" icon={<KeyRound />} title={tSafe("cg3Dg.delivery.code", "Code from a pool")} description={tSafe("cg3Dg.delivery.codeHelp", "A key, voucher or PIN from a pool you upload.")} />
                <OptionCard value="file" icon={<FileDown />} title={tSafe("cg3Dg.delivery.file", "File download")} description={tSafe("cg3Dg.delivery.fileHelp", "A private link that expires.")} />
                <OptionCard value="provider" icon={<Webhook />} title={tSafe("cg3Dg.delivery.provider", "Provider call")} description={tSafe("cg3Dg.delivery.providerHelp", "We ask your provider to create it: a top-up or an account.")} />
                <OptionCard value="credit" icon={<Coins />} title={tSafe("cg3Dg.delivery.credit", "Service credit")} description={tSafe("cg3Dg.delivery.creditHelp", "Credit the customer spends on a service.")} />
              </OptionCardGroup>

              {draft.delivery === "code" ? (
                <div className="space-y-4" data-testid="setup-code">
                  <div className="space-y-1.5">
                    <Label htmlFor="pool">{tSafe("cg3Dg.poolLabel", "Pool")}</Label>
                    <NativeSelect id="pool" value={draft.poolId ?? ""} onChange={(event) => patch({ poolId: event.target.value || null })} disabled={!canManage}>
                      <option value="">{tSafe("cg3Dg.choosePool", "Choose a pool")}</option>
                      {poolRows.map((pool) => (
                        <option key={pool.id} value={pool.id}>
                          {pool.name} ({pool.available})
                        </option>
                      ))}
                    </NativeSelect>
                    {canManage ? (
                      <div className="flex gap-2 pt-1">
                        <Input value={newPool} onChange={(event) => setNewPool(event.target.value)} placeholder={tSafe("cg3Dg.newPoolName", "New pool name")} aria-label={tSafe("cg3Dg.newPoolName", "New pool name")} />
                        <Button type="button" variant="outline" onClick={() => void makePool()} disabled={!newPool.trim()}>
                          {tSafe("cg3Dg.newPool", "+ New pool")}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <Label htmlFor="print">{tSafe("cg3Dg.printCode", "Print the code on the receipt")}</Label>
                    <Switch id="print" checked={Boolean(draft.printOnReceipt)} onCheckedChange={(checked) => patch({ printOnReceipt: checked })} disabled={!canManage} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="instructions">{tSafe("cg3Dg.instructions", "Instructions")}</Label>
                    <Textarea id="instructions" rows={3} maxLength={1000} value={draft.instructions ?? ""} onChange={(event) => patch({ instructions: event.target.value })} disabled={!canManage} />
                    <p className="text-caption text-ink-3">{tSafe("cg3Dg.instructionsHelp", "Shown with the code.")}</p>
                  </div>
                </div>
              ) : null}

              {draft.delivery === "file" ? (
                <div className="space-y-4" data-testid="setup-file">
                  <div className="space-y-1.5">
                    <Label>{tSafe("cg3Dg.file", "File")}</Label>
                    <div className="flex flex-wrap items-center gap-3 rounded-card border border-border p-3">
                      <span className="min-w-0 flex-1 truncate text-body">{fileInfo ? `${fileInfo.name} · ${formatBytes(fileInfo.size)}` : tSafe("cg3Dg.noFile", "No file yet")}</span>
                      {canManage ? (
                        <>
                          <input ref={picker} type="file" className="sr-only" onChange={(event) => void choose(event.target.files?.[0])} data-testid="setup-file-input" />
                          <Button type="button" variant="outline" disabled={uploading} onClick={() => picker.current?.click()}>
                            {uploading ? <Loader2 className="me-1.5 size-4 animate-spin" aria-hidden /> : null}
                            {fileInfo ? tSafe("cg3Dg.replaceFile", "Replace file") : tSafe("cg3Dg.chooseFile", "Choose a file")}
                          </Button>
                        </>
                      ) : null}
                    </div>
                    <p className="text-caption text-ink-3">{tSafe("cg3Dg.fileHelp", "Up to 25 MB. Only people with a link can download it.")}</p>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="link-hours">{tSafe("cg3Dg.linkLasts", "Link lasts")}</Label>
                      <NativeSelect id="link-hours" value={String(draft.linkHours)} onChange={(event) => patch({ linkHours: Number(event.target.value) as 24 | 72 | 168 | 720 })} disabled={!canManage}>
                        {LINK_CHOICES.map((choice) => (
                          <option key={choice.hours} value={choice.hours}>
                            {tSafe(choice.key, choice.fallback)}
                          </option>
                        ))}
                      </NativeSelect>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="max-downloads">{tSafe("cg3Dg.downloadsAllowed", "Downloads allowed")}</Label>
                      <Input id="max-downloads" type="number" inputMode="numeric" min={1} max={100} value={draft.maxDownloads ?? 5} onChange={(event) => patch({ maxDownloads: Math.max(1, Math.min(100, Number(event.target.value) || 1)) })} disabled={!canManage} />
                    </div>
                  </div>
                </div>
              ) : null}

              {draft.delivery === "provider" ? (
                <div className="space-y-4" data-testid="setup-provider">
                  <div className="space-y-1.5">
                    <Label htmlFor="endpoint">{tSafe("cg3Dg.endpoint", "Endpoint URL")}</Label>
                    <Input id="endpoint" type="url" inputMode="url" placeholder="https://" value={draft.provider?.url ?? ""} onChange={(event) => patch({ provider: { url: event.target.value, undoOnRefund: draft.provider?.undoOnRefund ?? false } })} disabled={!canManage} />
                    <p className="text-caption text-ink-3">{tSafe("cg3Dg.endpointHelp", "Must start with https://")}</p>
                  </div>
                  <div className="space-y-1.5">
                    <Label>{tSafe("cg3Dg.signingSecret", "Signing secret")}</Label>
                    <div className="flex items-center gap-3">
                      {item.provider?.hasSecret ? <MaskedSecret prefix="whsec_" last4="••••" /> : <span className="text-small text-ink-2">{tSafe("cg3Dg.secretOnSave", "Made when you save")}</span>}
                      {item.provider?.hasSecret && canManage ? (
                        <Button type="button" variant="outline" size="sm" onClick={() => void roll()}>
                          {tSafe("cg3Dg.rollSecret", "Roll secret")}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <Label htmlFor="undo">{tSafe("cg3Dg.undoOnRefund", "Undo on refund")}</Label>
                    <Switch id="undo" checked={Boolean(draft.provider?.undoOnRefund)} onCheckedChange={(checked) => patch({ provider: { url: draft.provider?.url ?? "", undoOnRefund: checked } })} disabled={!canManage} />
                  </div>
                  <p className="text-caption text-ink-3">{tSafe("cg3Dg.retries", "Retried up to 6 times over 24 hours")}</p>
                  {item.provider && canManage ? (
                    <div className="flex flex-wrap items-center gap-3">
                      <Button type="button" variant="secondary" onClick={() => void sendTest()} disabled={testing}>
                        {testing ? <Loader2 className="me-1.5 size-4 animate-spin" aria-hidden /> : <Send className="me-1.5 size-4" aria-hidden />}
                        {tSafe("cg3Dg.sendTest", "Send test")}
                      </Button>
                      {(test ?? (item.provider.lastTestAt ? { ok: Boolean(item.provider.lastTestOk), response: item.provider.lastTestResponse ?? "" } : null)) ? (
                        <StatusMark entry={(test ?? { ok: Boolean(item.provider.lastTestOk) }).ok ? DELIVERY_STATES.delivered : DELIVERY_STATES.failed} detail={`· ${(test ?? { response: item.provider.lastTestResponse ?? "" }).response}`} />
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {draft.delivery === "credit" ? (
                <div className="grid gap-4 sm:grid-cols-3" data-testid="setup-credit">
                  <div className="space-y-1.5">
                    <Label htmlFor="credit-amount">{tSafe("cg3Dg.creditAmount", "Amount")}</Label>
                    <Input id="credit-amount" type="number" inputMode="decimal" min={0} step="any" value={draft.credit?.amount || ""} onChange={(event) => patch({ credit: { amount: Number(event.target.value), unit: draft.credit?.unit ?? "minutes", expiresDays: draft.credit?.expiresDays ?? null } })} disabled={!canManage} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="credit-unit">{tSafe("cg3Dg.creditUnit", "Unit")}</Label>
                    <NativeSelect id="credit-unit" value={draft.credit?.unit ?? "minutes"} onChange={(event) => patch({ credit: { amount: draft.credit?.amount ?? 0, unit: event.target.value as "minutes" | "sessions" | "birr", expiresDays: draft.credit?.expiresDays ?? null } })} disabled={!canManage}>
                      <option value="minutes">{tSafe("cg3Dg.unit.minutes", "Minutes")}</option>
                      <option value="sessions">{tSafe("cg3Dg.unit.sessions", "Sessions")}</option>
                      <option value="birr">{tSafe("cg3Dg.unit.birr", "Birr")}</option>
                    </NativeSelect>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="credit-expiry">{tSafe("cg3Dg.expiresAfter", "Expires after (days)")}</Label>
                    <Input id="credit-expiry" type="number" inputMode="numeric" min={1} value={draft.credit?.expiresDays ?? ""} onChange={(event) => patch({ credit: { amount: draft.credit?.amount ?? 0, unit: draft.credit?.unit ?? "minutes", expiresDays: event.target.value ? Number(event.target.value) : null } })} disabled={!canManage} />
                  </div>
                </div>
              ) : null}
            </CardContent>
          </Card>

          {limitsOn ? (
            <Card data-testid="setup-limits">
              <CardHeader>
                <CardTitle>{tSafe("digitalLimits.title", "Limits and region")}</CardTitle>
                <CardDescription>{tSafe("digitalLimits.help", "Applies to new sales. The till refuses more than the limit; an offline sale over it waits for review.")}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-1.5 sm:max-w-xs">
                  <Label htmlFor="daily-limit">{tSafe("digitalLimits.dailyLimit", "Most one customer may buy in a day")}</Label>
                  <Input
                    id="daily-limit"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={MAX_DAILY_LIMIT}
                    value={limitText}
                    placeholder={tSafe("digitalLimits.noLimit", "No limit")}
                    onChange={(event) => {
                      setLimitText(event.target.value);
                      const limit = dailyLimitOf(event.target.value);
                      if (limit) patch({ dailyLimit: limit.value });
                    }}
                    disabled={!canManage}
                  />
                  <p className="text-caption text-ink-3">{tSafe("digitalLimits.walkIn", "A sale without a customer may not go over it in one sale.")}</p>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="region">{tSafe("digitalLimits.region", "Works in")}</Label>
                    <NativeSelect id="region" value={draft.region ?? ""} onChange={(event) => patch({ region: (event.target.value || null) as DigitalRegion | null })} disabled={!canManage}>
                      <option value="">{tSafe("digitalLimits.regionUnset", "Not said")}</option>
                      {DIGITAL_REGIONS.map((region) => (
                        <option key={region} value={region}>
                          {tSafe(`digitalLimits.regions.${region}`, REGION_NAMES[region])}
                        </option>
                      ))}
                    </NativeSelect>
                  </div>
                  {regionWarns(draft.region) ? (
                    <div className="space-y-1.5">
                      <Label htmlFor="region-note">{tSafe("digitalLimits.regionNote", "Note for the customer")}</Label>
                      <Input id="region-note" maxLength={REGION_NOTE_MAX} value={draft.regionNote ?? ""} placeholder={tSafe("digitalLimits.regionNoteHint", "US Steam accounts only")} onChange={(event) => patch({ regionNote: event.target.value })} disabled={!canManage} />
                    </div>
                  ) : null}
                </div>
                {regionWarns(draft.region) ? (
                  <p className="text-small text-ink-2" data-testid="region-preview">
                    {tSafe("digitalLimits.receiptSays", "The till warns before adding it, and the receipt says: {line}", { line: regionLineOf(draft.region, draft.regionNote) ?? "" })}
                  </p>
                ) : null}
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle>{tSafe("cg3Dg.channels", "Delivery channels")}</CardTitle>
              <CardDescription>{tSafe("cg3Dg.channelsHelp", "SMS, email and the portal need a customer on the sale; without one, only the receipt.")}</CardDescription>
            </CardHeader>
            <CardContent className="divide-y divide-border">
              {channelRow("receipt", tSafe("cg3Dg.channel.receipt", "Receipt"))}
              {channelRow("sms", tSafe("cg3Dg.channel.sms", "SMS"))}
              {channelRow("email", tSafe("cg3Dg.channel.email", "Email"))}
              {channelRow("portal", tSafe("cg3Dg.channel.portal", "Customer portal"))}
            </CardContent>
          </Card>
      </FormLayout>

      <SecretRevealDialog open={secret !== null} title={tSafe("cg3Dg.secretTitle", "Copy your signing secret")} thing={tSafe("cg3Dg.secretThing", "secret")} secret={secret ?? ""} onDone={() => setSecret(null)} />
    </form>
  );
}
