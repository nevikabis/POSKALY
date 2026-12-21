"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Users } from "@/components/icons/i/users";
// The campaign wizard's chips too (docs/CRM_PLAN.md §14 U5).
import { ChoiceChips as Chips, ChoiceField as Field } from "@/components/common/choice-chips";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { localeConfig, type Locale } from "@/config/i18n.config";
import { CONSENT_STATES, type ConsentState } from "@/lib/marketing/marketing-values";
import {
  compactRules,
  isEmptyRules,
  MAX_SEGMENT_DAYS,
  SEGMENT_NAME_MAX,
  SegmentRulesSchema,
  type LastPurchaseWhen,
  type SegmentRange,
  type SegmentRules,
} from "@/lib/marketing/segment-rules";
import type { SegmentPresetKey, SegmentPresetList } from "@/lib/marketing/segment-presets";
import type { SegmentRow } from "@/lib/marketing/segments";
import { cn } from "@/lib/utils";
import { consentLabel, type SegmentOptions, type Translate } from "./segment-summary";

/** What the builder may offer the viewer (docs/CRM_PLAN.md P11, P20). */
export interface SegmentViewerFlags {
  /** Limited to some branches: counts and purchase figures are their branches'. */
  limited: boolean;
  /** May read sales: the purchase rules. */
  sales: boolean;
  /** May read every customer's dues: the dues rule. */
  dues: boolean;
}

/** How long typing settles before the live count asks again. */
const COUNT_DELAY_MS = 400;

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <fieldset className="grid gap-4 rounded-lg border p-4">
      <legend className="px-1 text-sm font-semibold">{title}</legend>
      {note ? <p className="text-muted-foreground -mt-2 text-xs">{note}</p> : null}
      {children}
    </fieldset>
  );
}

/** "" for "any", else yes or no: a rule that may be left out. */
function yesNo(value: boolean | undefined): string {
  return value === undefined ? "" : value ? "yes" : "no";
}

function fromYesNo(value: string): boolean | undefined {
  return value === "" ? undefined : value === "yes";
}

const PRESET_TEXT: Record<SegmentPresetKey, { name: string; description: string }> = {
  champions: { name: "Best customers", description: "Bought in the last 30 days, and among your top 20% for visits and spending" },
  loyal: { name: "Regulars", description: "Bought in the last 60 days, and come more often than most" },
  new: { name: "New customers", description: "First bought in the last 30 days" },
  oneTime: { name: "Bought once, never came back", description: "One purchase, more than 60 days ago" },
  atRisk: { name: "About to lose", description: "Spent more than most, but last bought more than 90 days ago" },
  asleep: { name: "Gone quiet", description: "Last bought more than 180 days ago" },
  owingAway: { name: "Owe money, not coming", description: "Owe something, and last bought more than 30 days ago" },
};

// i18n-prefix: marketing.segments.presets.
function presetText(t: Translate, key: SegmentPresetKey): { name: string; description: string } {
  return {
    name: t(`marketing.segments.presets.${key}.name`, PRESET_TEXT[key].name),
    description: t(`marketing.segments.presets.${key}.description`, PRESET_TEXT[key].description),
  };
}

/**
 * "Start from a ready-made group" (docs/CRM_PLAN.md §13.4 P28, P29): the
 * groups with their rules filled from the shop's own figures. Picking one
 * replaces the builder's rules; every rule can still be changed.
 */
function PresetPicker({ picked, onPick }: { picked: SegmentPresetKey | null; onPick: (key: SegmentPresetKey, rules: SegmentRules) => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [loaded, setLoaded] = useState<{ state: "loading" | "done" | "error"; list?: SegmentPresetList; message?: string }>({ state: "loading" });

  useEffect(() => {
    let stale = false;
    apiClient
      .get<SegmentPresetList>("/api/marketing/segments/presets")
      .then((list) => {
        if (!stale) setLoaded({ state: "done", list });
      })
      .catch((error) => {
        if (!stale) setLoaded({ state: "error", message: describeApiError(error, tSafe("marketing.segments.presets.loadFailed", "Ready-made groups could not be loaded")) });
      });
    return () => {
      stale = true;
    };
  }, [tSafe]);

  const list = loaded.list;
  return (
    <Section
      title={tSafe("marketing.segments.presets.title", "Start from a ready-made group")}
      note={tSafe("marketing.segments.presets.hint", "Pick one to fill in the rules from your shop's own figures. You can change any rule before you save.")}
    >
      {loaded.state === "loading" ? (
        <Loader2 className="size-4 animate-spin" aria-label={tSafe("marketing.segments.presets.loading", "Loading ready-made groups")} />
      ) : loaded.state === "error" || !list ? (
        <p className="text-status-danger-ink text-xs">{loaded.message}</p>
      ) : (
        <>
          <div className="grid gap-2 sm:grid-cols-2" role="group" aria-label={tSafe("marketing.segments.presets.title", "Start from a ready-made group")}>
            {list.presets.map((preset) => {
              const text = presetText(tSafe, preset.key);
              return (
                <button
                  key={preset.key}
                  type="button"
                  aria-pressed={picked === preset.key}
                  data-testid={`segment-preset-${preset.key}`}
                  className={cn(
                    "hover:bg-muted/60 rounded-md border p-3 text-left transition-colors",
                    picked === preset.key && "border-primary bg-primary/5",
                  )}
                  onClick={() => onPick(preset.key, preset.rules)}
                >
                  <span className="block text-sm font-medium">{text.name}</span>
                  <span className="text-muted-foreground block text-xs">{text.description}</span>
                </button>
              );
            })}
          </div>
          {list.thresholds.fixed ? (
            <p className="text-muted-foreground text-xs">
              {tSafe(
                "marketing.segments.presets.fixed",
                "Fewer than 20 customers have bought yet, so the figures are fixed starting points. Change them to suit your shop.",
              )}
            </p>
          ) : null}
        </>
      )}
    </Section>
  );
}

/**
 * The segment builder (docs/CRM_PLAN.md §4.7): a name and the rules, all
 * ANDed, with a live count of who they match today beside the save button.
 */
export function SegmentBuilder({
  segment,
  viewer,
  options,
  onClose,
  onSaved,
}: {
  segment: SegmentRow | null;
  viewer: SegmentViewerFlags;
  options: SegmentOptions;
  onClose: () => void;
  onSaved: () => void | Promise<void>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [name, setName] = useState(segment?.name ?? "");
  const [rules, setRules] = useState<SegmentRules>(segment?.rules ?? {});
  const [saving, setSaving] = useState(false);
  const [picked, setPicked] = useState<SegmentPresetKey | null>(null);
  const [nameFromPreset, setNameFromPreset] = useState(false);
  const [counted, setCounted] = useState<{ state: "idle" | "loading" | "done" | "error"; count?: number; message?: string }>({ state: "idle" });

  const set = <K extends keyof SegmentRules>(key: K, value: SegmentRules[K]) => setRules((current) => ({ ...current, [key]: value }));
  const setRange = (key: "spent" | "purchases", bound: keyof SegmentRange, value: number | undefined) =>
    setRules((current) => ({ ...current, [key]: { ...current[key], [bound]: value } }));

  const parsed = useMemo(() => SegmentRulesSchema.safeParse(compactRules(rules)), [rules]);
  // The builder's own controls keep every other bound; what is left is an empty set of rules or a range upside down.
  const empty = isEmptyRules(rules);
  const sendable = parsed.success ? parsed.data : null;
  const sendKey = sendable ? JSON.stringify(sendable) : null;

  // The live count: asked again once the rules settle.
  useEffect(() => {
    if (!sendKey) {
      setCounted({ state: "idle" });
      return;
    }
    let stale = false;
    setCounted((current) => ({ ...current, state: "loading" }));
    const timer = setTimeout(() => {
      apiClient
        .post<{ count: number }>("/api/marketing/segments/count", { rules: JSON.parse(sendKey) })
        .then((result) => {
          if (!stale) setCounted({ state: "done", count: result.count });
        })
        .catch((error) => {
          if (!stale) setCounted({ state: "error", message: describeApiError(error, tSafe("marketing.segments.countFailed", "Could not count")) });
        });
    }, COUNT_DELAY_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [sendKey, tSafe]);

  const save = async () => {
    if (!sendable || !name.trim()) return;
    setSaving(true);
    try {
      const body = { name: name.trim(), rules: sendable };
      if (segment) await apiClient.patch(`/api/marketing/segments/${segment.id}`, body);
      else await apiClient.post("/api/marketing/segments", body);
      toast.success(tSafe("marketing.segments.saved", "Segment saved"));
      await onSaved();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("marketing.segments.saveFailed", "The segment was not saved")));
    } finally {
      setSaving(false);
    }
  };

  const months = useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" });
    return Array.from({ length: 12 }, (_, index) => ({ value: index + 1, label: format.format(new Date(Date.UTC(2000, index, 1))) }));
  }, [locale]);
  const consentChoices = CONSENT_STATES.map((state) => ({ value: state, label: consentLabel(tSafe, state) }));
  const boughtAtBranches = options.myBranchIds === null ? options.branches : options.branches.filter((branch) => options.myBranchIds!.includes(branch.id));
  const lastWhen = rules.lastPurchase?.when ?? "";

  return (
    <Dialog open onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent className="max-h-[90vh] grid-cols-1 overflow-y-auto sm:max-w-3xl" data-testid="segment-builder">
        <DialogHeader>
          <DialogTitle>{segment ? tSafe("marketing.segments.editTitle", "Edit segment") : tSafe("marketing.segments.add", "New segment")}</DialogTitle>
          <DialogDescription>
            {tSafe("marketing.segments.builderHint", "A customer is in the segment when every rule you fill in holds. Leave a rule empty to skip it.")}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          {/* Ready-made groups are a start for a new segment; they read what customers bought (P11). */}
          {!segment && viewer.sales ? (
            <PresetPicker
              picked={picked}
              onPick={(key, presetRules) => {
                setPicked(key);
                setRules(presetRules);
                // The name follows the group picked until the owner types their own.
                if (!name.trim() || nameFromPreset) {
                  setName(presetText(tSafe, key).name);
                  setNameFromPreset(true);
                }
              }}
            />
          ) : null}
          <div className="grid gap-1.5">
            <Label htmlFor="segment-name" required>{tSafe("marketing.segments.name", "Segment")}</Label>
            <Input
              id="segment-name"
              value={name}
              maxLength={SEGMENT_NAME_MAX}
              placeholder={tSafe("marketing.segments.namePlaceholder", "Sleeping Gold and up")}
              onChange={(event) => {
                setName(event.target.value);
                setNameFromPreset(false);
              }}
            />
          </div>

          <Section title={tSafe("marketing.segments.sections.who", "Who they are")}>
            <Field
              label={tSafe("marketing.segments.rules.tiers", "Tier")}
              hint={
                options.loyaltyEnabled
                  ? undefined
                  : tSafe("marketing.segments.rules.tiersOff", "Loyalty is switched off: a tier rule matches nobody until it is on again.")
              }
            >
              {options.tiers.length > 0 ? (
                <Chips
                  label={tSafe("marketing.segments.rules.tiers", "Tier")}
                  choices={options.tiers.map((tier) => ({ value: tier, label: tier }))}
                  value={rules.tiers}
                  onChange={(next) => set("tiers", next)}
                />
              ) : (
                <p className="text-muted-foreground text-xs">{tSafe("marketing.segments.rules.noTiers", "No tiers in Settings → Loyalty.")}</p>
              )}
            </Field>
            {options.groups.length > 0 ? (
              <Field label={tSafe("marketing.segments.rules.groups", "Group")}>
                <Chips
                  label={tSafe("marketing.segments.rules.groups", "Group")}
                  choices={options.groups.map((group) => ({ value: group.id, label: group.name }))}
                  value={rules.groupIds}
                  onChange={(next) => set("groupIds", next)}
                />
              </Field>
            ) : null}
            {options.tags.length > 0 ? (
              <Field label={tSafe("marketing.segments.rules.tags", "Has any of these tags")}>
                <div className="max-h-28 overflow-y-auto">
                  <Chips
                    label={tSafe("marketing.segments.rules.tags", "Has any of these tags")}
                    choices={options.tags.map((tag) => ({ value: tag, label: tag }))}
                    value={rules.tags}
                    onChange={(next) => set("tags", next)}
                  />
                </div>
              </Field>
            ) : null}
            <Field label={tSafe("marketing.segments.rules.birthday", "Birthday month")}>
              <Chips
                label={tSafe("marketing.segments.rules.birthday", "Birthday month")}
                choices={months}
                value={rules.birthdayMonths}
                onChange={(next) => set("birthdayMonths", next)}
              />
            </Field>
            {options.branches.length > 1 ? (
              <Field label={tSafe("marketing.segments.rules.createdAt", "First added at")}>
                <Chips
                  label={tSafe("marketing.segments.rules.createdAt", "First added at")}
                  choices={options.branches.map((branch) => ({ value: branch.id, label: branch.name }))}
                  value={rules.createdLocationIds}
                  onChange={(next) => set("createdLocationIds", next)}
                />
              </Field>
            ) : null}
            {options.languages.length > 1 ? (
              <Field
                label={tSafe("marketing.segments.rules.languages", "Language")}
                hint={tSafe("marketing.segments.rules.languagesHint", "Customers with no language of their own get messages in the business's language, and are not matched here.")}
              >
                <Chips
                  label={tSafe("marketing.segments.rules.languages", "Language")}
                  choices={options.languages.map((code) => ({ value: code, label: localeConfig[code as Locale]?.nativeName ?? code }))}
                  value={rules.languages}
                  onChange={(next) => set("languages", next)}
                />
              </Field>
            ) : null}
          </Section>

          <Section
            title={tSafe("marketing.segments.sections.purchases", "What they bought")}
            note={
              !viewer.sales
                ? tSafe("marketing.segments.purchasesLocked", "Only someone who may view sales can use these rules.")
                : viewer.limited
                  ? tSafe("marketing.segments.purchasesLimited", "Counted at your branches only.")
                  : undefined
            }
          >
            {boughtAtBranches.length > 1 ? (
              <Field label={tSafe("marketing.segments.rules.boughtAt", "Bought at")}>
                <Chips
                  label={tSafe("marketing.segments.rules.boughtAt", "Bought at")}
                  choices={boughtAtBranches.map((branch) => ({ value: branch.id, label: branch.name }))}
                  value={rules.boughtAtLocationIds}
                  onChange={(next) => set("boughtAtLocationIds", next)}
                  disabled={!viewer.sales}
                />
              </Field>
            ) : null}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={tSafe("marketing.segments.rules.spent", "Spent in total")}>
                <div className="flex items-center gap-2">
                  <NumberInput
                    aria-label={tSafe("marketing.segments.rules.from", "From")}
                    placeholder={tSafe("marketing.segments.rules.from", "From")}
                    value={rules.spent?.min}
                    min={0}
                    disabled={!viewer.sales}
                    onValueChange={(value) => setRange("spent", "min", value)}
                  />
                  <span className="text-muted-foreground">–</span>
                  <NumberInput
                    aria-label={tSafe("marketing.segments.rules.to", "To")}
                    placeholder={tSafe("marketing.segments.rules.to", "To")}
                    value={rules.spent?.max}
                    min={0}
                    disabled={!viewer.sales}
                    onValueChange={(value) => setRange("spent", "max", value)}
                  />
                </div>
              </Field>
              <Field label={tSafe("marketing.segments.rules.purchases", "Times bought")}>
                <div className="flex items-center gap-2">
                  <NumberInput
                    aria-label={tSafe("marketing.segments.rules.from", "From")}
                    placeholder={tSafe("marketing.segments.rules.from", "From")}
                    value={rules.purchases?.min}
                    min={0}
                    step={1}
                    normalize={Math.round}
                    disabled={!viewer.sales}
                    onValueChange={(value) => setRange("purchases", "min", value)}
                  />
                  <span className="text-muted-foreground">–</span>
                  <NumberInput
                    aria-label={tSafe("marketing.segments.rules.to", "To")}
                    placeholder={tSafe("marketing.segments.rules.to", "To")}
                    value={rules.purchases?.max}
                    min={0}
                    step={1}
                    normalize={Math.round}
                    disabled={!viewer.sales}
                    onValueChange={(value) => setRange("purchases", "max", value)}
                  />
                </div>
              </Field>
              <Field label={tSafe("marketing.segments.rules.lastPurchase", "Last purchase")}>
                <div className="flex items-center gap-2">
                  <NativeSelect
                    value={lastWhen}
                    disabled={!viewer.sales}
                    onChange={(event) => {
                      const when = event.target.value as LastPurchaseWhen | "";
                      set("lastPurchase", when ? { when, days: rules.lastPurchase?.days ?? 60 } : undefined);
                    }}
                  >
                    <option value="">{tSafe("marketing.segments.rules.any", "Any")}</option>
                    <option value="more_than">{tSafe("marketing.segments.rules.moreThan", "More than … days ago")}</option>
                    <option value="within">{tSafe("marketing.segments.rules.within", "In the last … days")}</option>
                  </NativeSelect>
                  {rules.lastPurchase ? (
                    <NumberInput
                      aria-label={tSafe("marketing.segments.rules.days", "Days")}
                      className="w-24"
                      value={rules.lastPurchase.days}
                      min={1}
                      max={MAX_SEGMENT_DAYS}
                      whenEmpty="keep"
                      normalize={Math.round}
                      disabled={!viewer.sales}
                      onValueChange={(value) => set("lastPurchase", { when: rules.lastPurchase!.when, days: value ?? 1 })}
                    />
                  ) : null}
                </div>
              </Field>
              <Field label={tSafe("marketing.segments.rules.firstWithin", "First purchase in the last … days")}>
                <NumberInput
                  className="w-32"
                  value={rules.firstPurchaseWithinDays}
                  min={1}
                  max={MAX_SEGMENT_DAYS}
                  normalize={Math.round}
                  disabled={!viewer.sales}
                  onValueChange={(value) => set("firstPurchaseWithinDays", value)}
                />
              </Field>
            </div>
          </Section>

          <Section title={tSafe("marketing.segments.sections.balances", "Balances")}>
            <div className="grid gap-4 sm:grid-cols-3">
              {viewer.dues ? (
                <Field label={tSafe("marketing.segments.rules.hasDue", "Owes money")}>
                  <NativeSelect value={yesNo(rules.hasDue)} onChange={(event) => set("hasDue", fromYesNo(event.target.value))}>
                    <option value="">{tSafe("marketing.segments.rules.any", "Any")}</option>
                    <option value="yes">{tSafe("marketing.segments.rules.yes", "Yes")}</option>
                    <option value="no">{tSafe("marketing.segments.rules.no", "No")}</option>
                  </NativeSelect>
                </Field>
              ) : null}
              <Field label={tSafe("marketing.segments.rules.hasStoreCredit", "Has store credit")}>
                <NativeSelect value={yesNo(rules.hasStoreCredit)} onChange={(event) => set("hasStoreCredit", fromYesNo(event.target.value))}>
                  <option value="">{tSafe("marketing.segments.rules.any", "Any")}</option>
                  <option value="yes">{tSafe("marketing.segments.rules.yes", "Yes")}</option>
                  <option value="no">{tSafe("marketing.segments.rules.no", "No")}</option>
                </NativeSelect>
              </Field>
              <Field label={tSafe("marketing.segments.rules.minPoints", "Points, at least")}>
                <NumberInput value={rules.minPoints} min={0} normalize={Math.round} onValueChange={(value) => set("minPoints", value)} />
              </Field>
            </div>
          </Section>

          <Section title={tSafe("marketing.segments.sections.consent", "Agreed to offers")}>
            <Field label={tSafe("marketing.segments.rules.smsConsent", "SMS")}>
              <Chips<ConsentState>
                label={tSafe("marketing.segments.rules.smsConsent", "SMS")}
                choices={consentChoices}
                value={rules.smsConsent}
                onChange={(next) => set("smsConsent", next)}
              />
            </Field>
            <Field label={tSafe("marketing.segments.rules.emailConsent", "Email")}>
              <Chips<ConsentState>
                label={tSafe("marketing.segments.rules.emailConsent", "Email")}
                choices={consentChoices}
                value={rules.emailConsent}
                onChange={(next) => set("emailConsent", next)}
              />
            </Field>
          </Section>
        </div>

        <DialogFooter className="flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="flex items-center gap-2 text-sm" aria-live="polite" data-testid="segment-live-count">
            <Users className="text-muted-foreground size-4" aria-hidden />
            {!sendable ? (
              <span className="text-muted-foreground">
                {empty
                  ? tSafe("marketing.segments.needRule", "Add at least one rule")
                  : tSafe("marketing.segments.fixRule", "A rule is not right yet: a \"from\" figure is above its \"to\".")}
              </span>
            ) : counted.state === "done" ? (
              <span className="font-medium">
                {tSafe("marketing.segments.liveCount", "{count} customers match today", { count: (counted.count ?? 0).toLocaleString(locale) })}
              </span>
            ) : counted.state === "error" ? (
              <span className="text-status-danger-ink">{counted.message}</span>
            ) : (
              <Loader2 className="size-4 animate-spin" aria-label={tSafe("marketing.segments.counting", "Counting")} />
            )}
          </p>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              {tSafe("common.cancel", "Cancel")}
            </Button>
            <Button type="button" disabled={saving || !sendable || !name.trim()} onClick={() => void save()}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {tSafe("common.save", "Save")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
