"use client";

import { useEffect, useMemo, useState } from "react";
import { Building2 } from "@/components/icons/i/building-2";
import { ChevronDown } from "@/components/icons/i/chevron-down";
import { Gift } from "@/components/icons/i/gift";
import { Globe } from "@/components/icons/i/globe";
import { Tags } from "@/components/icons/i/tags";
import { Users } from "@/components/icons/i/users";
import { Wallet } from "@/components/icons/i/wallet";
import Link from "@/components/language/link";
import { ActionBar } from "@/components/common/action-bar";
import { FormSection } from "@/components/common/form-layout";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { Button } from "@/components/restaurant/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/restaurant/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { OptionCard, OptionCardGroup } from "@/components/common/option-card";
import { toast } from "@/components/ui/toast-notification";
import { useShell } from "@/components/shell/shell-provider";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { newRequestKey, pl, type Page, type PriceListDetail, type PriceListKind, type PriceListRow } from "./pl-api";
import { usePlText } from "./pl-text";
import { ScheduleFields, scheduleInvalid, type ScheduleValue } from "./schedule-fields";

type Start = "rule" | "copy" | "empty";

/**
 * CG3 W3-T12 (COM-PL2, A3): a price list in under a minute: what it is, its currency (only with `multi_currency`) and
 * its starting prices. Main column 760 and the sticky action bar. After: the record (COM-PL3).
 */
export function NewPriceList() {
  const pt = usePlText();
  const router = useRouter();
  const multiCurrency = useShell()?.features?.includes("accounting.multi_currency") === true;
  const [name, setName] = useState("");
  const [kind, setKind] = useState<PriceListKind>("wholesale");
  const [currency, setCurrency] = useState("");
  const [currencies, setCurrencies] = useState<string[]>([]);
  const [start, setStart] = useState<Start>("rule");
  const [percent, setPercent] = useState("10");
  const [roundTo, setRoundTo] = useState("0.05");
  const [copyFrom, setCopyFrom] = useState("");
  const [lists, setLists] = useState<PriceListRow[]>([]);
  const [schedule, setSchedule] = useState<ScheduleValue>({ validFrom: null, validTo: null, windows: [] });
  const [whenOpen, setWhenOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [requestKey] = useState(newRequestKey);

  useEffect(() => {
    if (!multiCurrency) return;
    pl<{ items: Array<{ code: string; enabled: boolean; isBase: boolean }> }>("/api/v1/currencies")
      .then((data) => {
        const enabled = data.items.filter((row) => row.enabled);
        setCurrencies(enabled.map((row) => row.code));
        setCurrency(enabled.find((row) => row.isBase)?.code ?? "");
      })
      .catch(() => setCurrencies([]));
  }, [multiCurrency]);

  useEffect(() => {
    pl<Page<PriceListRow>>("/api/v1/price-lists?limit=200")
      .then((data) => setLists(data.items))
      .catch(() => setLists([]));
  }, []);

  const kinds: Array<{ id: PriceListKind; icon: React.ReactNode; title: string; hint: string }> = [
    { id: "wholesale", icon: <Building2 aria-hidden />, title: pt("kind.wholesale", "Wholesale"), hint: pt("kindHint.wholesale", "For trade buyers") },
    { id: "member", icon: <Users aria-hidden />, title: pt("kind.member", "Member"), hint: pt("kindHint.member", "For members and plans") },
    { id: "branch", icon: <Wallet aria-hidden />, title: pt("kind.branch", "Branch"), hint: pt("kindHint.branch", "For one branch") },
    { id: "promotion", icon: <Gift aria-hidden />, title: pt("kind.promotion", "Promotion"), hint: pt("kindHint.promotion", "For a season or event") },
    { id: "currency", icon: <Globe aria-hidden />, title: pt("kind.currency", "Currency"), hint: pt("kindHint.currency", "Prices in another currency") },
    { id: "retail", icon: <Tags aria-hidden />, title: pt("kind.retail", "Retail"), hint: pt("kindHint.retail", "Your shelf prices by channel") },
  ];

  const sameCurrency = useMemo(() => lists.filter((row) => !currency || row.currency === currency), [lists, currency]);
  const percentNumber = Number(percent);
  const valid = name.trim().length > 0 && !scheduleInvalid(schedule) && (start !== "rule" || (percentNumber >= 0 && percentNumber <= 100 && percent !== "")) && (start !== "copy" || copyFrom !== "");
  const whenLine = schedule.validFrom || schedule.validTo || schedule.windows.length ? pt("new.customWhen", "On certain days") : pt("new.alwaysEveryDay", "Always · every day");

  const submit = async () => {
    if (!valid || saving) return;
    setSaving(true);
    setProblem(null);
    setNameError(null);
    try {
      const body = {
        name: name.trim(),
        kind,
        ...(currency ? { currency } : {}),
        validFrom: schedule.validFrom,
        validTo: schedule.validTo,
        windows: schedule.windows,
        start: start === "rule" ? { mode: "rule", percentOff: percentNumber, roundTo: Number(roundTo) } : start === "copy" ? { mode: "copy", fromId: copyFrom } : { mode: "empty" },
      };
      const created = await pl<PriceListDetail>("/api/v1/price-lists", { method: "POST", body, idempotencyKey: requestKey });
      toast.success(pt("new.created", "Price list created · {n} products priced", { n: created.productsPriced }));
      router.push(`/products/price-lists/${created.id}`);
    } catch (error) {
      const message = describeApiError(error, pt("common.saveFailed", "This was not saved."));
      if ((error as { errors?: Record<string, unknown> } | null)?.errors && "name" in ((error as { errors: Record<string, unknown> }).errors ?? {})) setNameError(pt("new.nameTaken", "A price list with this name already exists"));
      else setProblem(message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageShell width="form" data-testid="new-price-list">
      <PageHeader title={pt("new.title", "New price list")} />
      {problem ? (
        <div role="alert" className="rounded-card border border-status-danger-line bg-status-danger-soft px-4 py-3 text-body text-status-danger-ink">
          {problem}
        </div>
      ) : null}

      <FormSection title={pt("new.details", "Details")}>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="pl-name" required>{pt("new.name", "Name")}</Label>
          <Input id="pl-name" value={name} maxLength={120} aria-invalid={nameError ? true : undefined} placeholder={pt("new.namePlaceholder", "Wholesale ETB")} onChange={(event) => setName(event.target.value)} />
          {nameError ? <p className="text-small text-status-danger-ink">{nameError}</p> : null}
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-small font-medium">{pt("new.kind", "Kind")}</span>
          <OptionCardGroup aria-label={pt("new.kind", "Kind")} value={kind} onValueChange={(value) => setKind(value as PriceListKind)} className="grid-cols-1 sm:grid-cols-2">
            {kinds.filter((entry) => multiCurrency || entry.id !== "currency").map((entry) => (
              <OptionCard key={entry.id} value={entry.id} icon={entry.icon} title={entry.title} description={entry.hint} />
            ))}
          </OptionCardGroup>
        </div>
        {multiCurrency && currencies.length > 1 ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pl-currency">{pt("new.currency", "Currency")}</Label>
            <NativeSelect id="pl-currency" value={currency} onChange={(event) => setCurrency(event.target.value)}>
              {currencies.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </NativeSelect>
          </div>
        ) : null}
      </FormSection>

      <FormSection title={pt("new.startingPrices", "Starting prices")} fullWidth>
        <OptionCardGroup aria-label={pt("new.startingPrices", "Starting prices")} value={start} onValueChange={(value) => setStart(value as Start)}>
          <OptionCard value="rule" title={pt("new.baseMinus", "Base prices minus a percent")} description={pt("new.baseMinusHint", "Every product follows the rule until you give it a price.")} />
          <OptionCard value="copy" title={pt("new.copy", "Copy another list")} description={pt("new.copyHint", "Start from a list in the same currency.")} />
          <OptionCard value="empty" title={pt("new.empty", "Empty: I will add prices")} description={pt("new.emptyHint", "Nothing is priced until you add products.")} />
        </OptionCardGroup>
        {start === "rule" ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="pl-percent" required>{pt("new.percentOff", "Percent off the base price")}</Label>
              <Input id="pl-percent" inputMode="decimal" value={percent} onChange={(event) => setPercent(event.target.value.replace(/[^0-9.]/g, ""))} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="pl-round">{pt("new.roundTo", "Round to")}</Label>
              <NativeSelect id="pl-round" value={roundTo} onChange={(event) => setRoundTo(event.target.value)}>
                <option value="0.01">0.01</option>
                <option value="0.05">0.05</option>
                <option value="1">1.00</option>
              </NativeSelect>
            </div>
          </div>
        ) : null}
        {start === "copy" ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="pl-copy" required>{pt("new.copyFrom", "List to copy")}</Label>
            <NativeSelect id="pl-copy" value={copyFrom} onChange={(event) => setCopyFrom(event.target.value)}>
              <option value="">{pt("new.pickList", "Choose a list")}</option>
              {sameCurrency.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </NativeSelect>
          </div>
        ) : null}
      </FormSection>

      <section aria-labelledby="pl-when" className="rounded-card border border-border bg-card p-5 shadow-card">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 id="pl-when" className="text-title-3 font-semibold">
              {pt("new.when", "When")}
            </h2>
            {!whenOpen ? <p className="text-small text-ink-2">{whenLine}</p> : null}
          </div>
          <Button type="button" variant="quiet" size="sm" aria-expanded={whenOpen} onClick={() => setWhenOpen((open) => !open)}>
            {whenOpen ? pt("new.done", "Done") : pt("new.change", "Change")}
            <ChevronDown aria-hidden className={`size-4 transition-transform ${whenOpen ? "rotate-180" : ""}`} />
          </Button>
        </div>
        {whenOpen ? (
          <div className="mt-4">
            <ScheduleFields value={schedule} onChange={setSchedule} idPrefix="new-sched" />
          </div>
        ) : null}
      </section>

      <ActionBar note={name.trim() === "" ? pt("new.nameToContinue", "Add a name to continue") : undefined}>
        <Button asChild variant="ghost">
          <Link href="/products/price-lists">{pt("common.cancel", "Cancel")}</Link>
        </Button>
        <Button onClick={() => void submit()} disabled={!valid} loading={saving}>
          {pt("new.create", "Create price list")}
        </Button>
      </ActionBar>
    </PageShell>
  );
}
