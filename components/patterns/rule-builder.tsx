"use client";

import * as React from "react";
import { ArrowDown } from "@/components/icons/i/arrow-down";
import { ChevronDown } from "@/components/icons/i/chevron-down";
import { ChevronUp } from "@/components/icons/i/chevron-up";
import { Filter } from "@/components/icons/i/filter";
import { GripVertical } from "@/components/icons/i/grip-vertical";
import { Play } from "@/components/icons/i/play";
import { Plus } from "@/components/icons/i/plus";
import { X } from "@/components/icons/i/x";
import { Zap } from "@/components/icons/i/zap";
import { cn } from "@/lib/utils";
import { Button, PlainButton } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { CurrencyInput } from "@/components/ui/currency-input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { IconTile } from "@/components/common/icon-tile";
import { useKitText, type KitT } from "./kit-text";
import type { PatternState } from "./types";

export type RuleFieldType = "text" | "number" | "money" | "date" | "relative_date" | "choice" | "choices";

export interface RuleField {
  id: string;
  label: string;
  type: RuleFieldType;
  operators: { id: string; label: string }[];
  options?: { value: string; label: string }[];
  /** Currency symbol for a money field. */
  symbol?: string;
}

export interface RuleActionSchema {
  id: string;
  label: string;
  /** Settings shown inline under the action's row (a message action: the template and a preview). */
  renderSettings?: (settings: Record<string, unknown>, onChange: (next: Record<string, unknown>) => void) => React.ReactNode;
}

export interface RuleSchema {
  triggers: { id: string; label: string }[];
  fields: RuleField[];
  actions: RuleActionSchema[];
}

export interface RuleCondition {
  id: string;
  field: string;
  operator: string;
  /** A string; several choices are joined by a comma. */
  value: string;
}

export interface RuleAction {
  id: string;
  actionId: string;
  settings?: Record<string, unknown>;
}

export interface RuleLimits {
  enabled: boolean;
  count: string;
  scope: string;
  period: string;
}

export interface RuleValue {
  trigger: string | null;
  match: "all" | "any";
  conditions: RuleCondition[];
  actions: RuleAction[];
  limits?: RuleLimits;
}

/** Errors by row index, as the server answers them. */
export interface RuleErrors {
  trigger?: string;
  conditions?: Record<number, string>;
  actions?: Record<number, string>;
}

const lowerFirst = (text: string) => (text ? text[0]!.toLowerCase() + text.slice(1) : text);

/** The rule in words: "When a sale is completed, if the total is more than Br 5,000, send a WhatsApp message." */
export function describeRule(value: RuleValue, schema: RuleSchema, t: KitT): string {
  const trigger = schema.triggers.find((item) => item.id === value.trigger);
  const parts: string[] = [];
  parts.push(trigger ? t("rule.describeWhen", { trigger: lowerFirst(trigger.label) }) : t("rule.describeNoTrigger"));
  const conditions = value.conditions
    .map((condition) => {
      const field = schema.fields.find((item) => item.id === condition.field);
      const operator = field?.operators.find((item) => item.id === condition.operator);
      if (!field || !operator || condition.value === "") return null;
      const shown = field.options ? condition.value.split(",").map((one) => field.options?.find((option) => option.value === one)?.label ?? one).join(", ") : condition.value;
      return `${lowerFirst(field.label)} ${lowerFirst(operator.label)} ${shown}`;
    })
    .filter((text): text is string => Boolean(text));
  if (conditions.length > 0) parts.push(t("rule.describeIf", { conditions: conditions.join(value.match === "all" ? ` ${t("rule.and")} ` : ` ${t("rule.or")} `) }));
  const actions = value.actions.map((action) => schema.actions.find((item) => item.id === action.actionId)?.label).filter((label): label is string => Boolean(label));
  if (actions.length > 0) parts.push(t("rule.describeThen", { actions: actions.map(lowerFirst).join(", ") }));
  return `${parts.join(", ")}.`;
}

const uid = () => Math.random().toString(36).slice(2, 10);

function SectionCard({ icon, title, hint, children }: { icon: React.ReactNode; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-card border border-border bg-card shadow-card">
      <header className="flex items-center gap-3 border-b border-border p-4">
        <IconTile size="md" icon={icon} />
        <div className="min-w-0">
          <h3 className="text-title-3">{title}</h3>
          {hint ? <p className="text-small text-ink-2">{hint}</p> : null}
        </div>
      </header>
      {children}
    </section>
  );
}

function Connector() {
  return (
    <div aria-hidden className="flex h-6 justify-center">
      <div className="relative w-px bg-border">
        <ArrowDown className="absolute -bottom-1 start-1/2 size-4 -translate-x-1/2 bg-background text-ink-3" />
      </div>
    </div>
  );
}

/** K4 RuleBuilder: When / If / Then rows, schema driven; the page owns the value and every server error. */
export function RuleBuilder({
  schema,
  value,
  onChange,
  errors,
  readOnly = false,
  state = "ready",
  limitScopes,
  limitPeriods,
  className,
}: {
  schema: RuleSchema;
  value: RuleValue;
  onChange: (next: RuleValue) => void;
  errors?: RuleErrors;
  readOnly?: boolean;
  state?: PatternState;
  /** Choices for "per [customer]" and "per [day]" when `value.limits` is used. */
  limitScopes?: { value: string; label: string }[];
  limitPeriods?: { value: string; label: string }[];
  className?: string;
}) {
  const k = useKitText();
  const [lastAdded, setLastAdded] = React.useState<string | null>(null);

  if (state === "loading") {
    return (
      <div data-slot="rule-builder" data-state="loading" className="mx-auto w-full max-w-[760px] space-y-6">
        {[0, 1, 2].map((row) => (
          <Skeleton key={row} className="h-32 w-full rounded-card" />
        ))}
      </div>
    );
  }

  const incomplete = value.conditions.filter((condition) => condition.value === "").length + (value.trigger ? 0 : 1);
  const set = (patch: Partial<RuleValue>) => onChange({ ...value, ...patch });
  const fieldOf = (id: string) => schema.fields.find((field) => field.id === id);

  const updateCondition = (id: string, patch: Partial<RuleCondition>) => set({ conditions: value.conditions.map((condition) => (condition.id === id ? { ...condition, ...patch } : condition)) });
  const addCondition = () => {
    const field = schema.fields[0];
    if (!field) return;
    const id = uid();
    setLastAdded(id);
    set({ conditions: [...value.conditions, { id, field: field.id, operator: field.operators[0]?.id ?? "", value: "" }] });
  };
  const addAction = () => {
    const action = schema.actions[0];
    if (!action) return;
    const id = uid();
    setLastAdded(id);
    set({ actions: [...value.actions, { id, actionId: action.id, settings: {} }] });
  };
  const moveAction = (position: number, direction: -1 | 1) => {
    const target = position + direction;
    if (target < 0 || target >= value.actions.length) return;
    const next = [...value.actions];
    [next[position], next[target]] = [next[target]!, next[position]!];
    set({ actions: next });
  };

  const sentence = describeRule(value, schema, k);

  return (
    <div data-slot="rule-builder" data-readonly={readOnly || undefined} className={cn("mx-auto w-full max-w-[760px]", className)}>
      <p className="mb-2 text-body text-ink-2" aria-live="polite">
        {sentence}
      </p>
      {!readOnly && (incomplete > 0 || errors?.trigger) ? (
        <p role="alert" className="mb-4 text-small text-status-danger-ink">
          {errors?.trigger ?? k("rule.incomplete", { n: incomplete })}
        </p>
      ) : null}

      <SectionCard icon={<Zap aria-hidden />} title={k("rule.when")}>
        <div className="p-4">
          {readOnly ? (
            <p className="text-body">{schema.triggers.find((trigger) => trigger.id === value.trigger)?.label}</p>
          ) : (
            <NativeSelect aria-label={k("rule.when")} aria-invalid={!value.trigger || undefined} value={value.trigger ?? ""} onChange={(event) => set({ trigger: event.target.value || null })}>
              <option value="" disabled>
                {k("rule.chooseValue")}
              </option>
              {schema.triggers.map((trigger) => (
                <option key={trigger.id} value={trigger.id}>
                  {trigger.label}
                </option>
              ))}
            </NativeSelect>
          )}
        </div>
      </SectionCard>
      <Connector />

      <SectionCard icon={<Filter aria-hidden />} title={k("rule.if")}>
        {value.conditions.length > 1 && !readOnly ? (
          <div className="flex gap-2 border-b border-border px-4 py-2" role="group" aria-label={k("rule.match")}>
            {(["all", "any"] as const).map((mode) => (
              <Button key={mode} size="sm" variant={value.match === mode ? "secondary" : "quiet"} aria-pressed={value.match === mode} onClick={() => set({ match: mode })}>
                {mode === "all" ? k("rule.allOfThese") : k("rule.anyOfThese")}
              </Button>
            ))}
          </div>
        ) : null}
        {value.conditions.length === 0 ? <p className="p-4 text-small text-ink-3">{k("rule.noConditions")}</p> : null}
        <ul className="divide-y divide-border">
          {value.conditions.map((condition, position) => {
            const field = fieldOf(condition.field);
            const message = errors?.conditions?.[position] ?? (!readOnly && condition.value === "" ? k("rule.chooseValue") : undefined);
            const gone = !field;
            return (
              <li key={condition.id} data-row="condition" className="flex flex-wrap items-center gap-2 px-4 py-3 md:flex-nowrap">
                <span className="w-8 shrink-0 text-caption text-ink-3 md:text-center">{position === 0 ? "" : value.match === "all" ? k("rule.and") : k("rule.or")}</span>
                {readOnly ? (
                  <p className="text-body">{[field?.label, field?.operators.find((op) => op.id === condition.operator)?.label, condition.value].join(" ")}</p>
                ) : (
                  <>
                    <div className="w-full md:w-[220px]">
                      <NativeSelect
                        aria-label={k("rule.field")}
                        value={condition.field}
                        autoFocus={condition.id === lastAdded}
                        onChange={(event) => {
                          const next = fieldOf(event.target.value);
                          updateCondition(condition.id, { field: event.target.value, operator: next?.operators[0]?.id ?? "", value: "" });
                        }}
                      >
                        {gone ? <option value={condition.field}>{k("rule.fieldGone")}</option> : null}
                        {schema.fields.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.label}
                          </option>
                        ))}
                      </NativeSelect>
                    </div>
                    <div className="w-full md:w-[160px]">
                      <NativeSelect aria-label={k("rule.operator")} value={condition.operator} onChange={(event) => updateCondition(condition.id, { operator: event.target.value })}>
                        {(field?.operators ?? []).map((operator) => (
                          <option key={operator.id} value={operator.id}>
                            {operator.label}
                          </option>
                        ))}
                      </NativeSelect>
                    </div>
                    <div className="min-w-[160px] flex-1">
                      <ConditionValue field={field} value={condition.value} invalid={Boolean(message)} onChange={(next) => updateCondition(condition.id, { value: next })} />
                      {message ? <p className="mt-1 text-caption text-status-danger-ink">{gone ? k("rule.fieldGone") : message}</p> : null}
                    </div>
                    <IconButton label={k("rule.removeCondition")} onClick={() => set({ conditions: value.conditions.filter((item) => item.id !== condition.id) })}>
                      <X aria-hidden />
                    </IconButton>
                  </>
                )}
              </li>
            );
          })}
        </ul>
        {!readOnly ? (
          <div className="border-t border-border p-2">
            <Button variant="quiet" size="sm" onClick={addCondition}>
              <Plus aria-hidden /> {k("rule.addCondition")}
            </Button>
          </div>
        ) : null}
      </SectionCard>
      <Connector />

      <SectionCard icon={<Play aria-hidden />} title={k("rule.then")}>
        <ol className="divide-y divide-border">
          {value.actions.map((action, position) => {
            const schemaAction = schema.actions.find((item) => item.id === action.actionId);
            const message = errors?.actions?.[position];
            const settings = action.settings ?? {};
            return (
              <li key={action.id} data-row="action" className="px-4 py-3">
                <div className="flex items-center gap-2">
                  {!readOnly ? <GripVertical aria-hidden className="size-4 shrink-0 text-ink-3" /> : null}
                  <span className="w-5 shrink-0 text-caption tabular-nums text-ink-3">{position + 1}</span>
                  {readOnly ? (
                    <p className="flex-1 text-body">{schemaAction?.label}</p>
                  ) : (
                    <>
                      <div className="min-w-0 flex-1">
                        <NativeSelect
                          aria-label={k("rule.action")}
                          value={action.actionId}
                          autoFocus={action.id === lastAdded}
                          onKeyDown={(event) => {
                            if (event.ctrlKey && event.shiftKey && event.key === "ArrowUp") {
                              event.preventDefault();
                              moveAction(position, -1);
                            } else if (event.ctrlKey && event.shiftKey && event.key === "ArrowDown") {
                              event.preventDefault();
                              moveAction(position, 1);
                            }
                          }}
                          onChange={(event) => set({ actions: value.actions.map((item) => (item.id === action.id ? { ...item, actionId: event.target.value, settings: {} } : item)) })}
                        >
                          {schema.actions.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.label}
                            </option>
                          ))}
                        </NativeSelect>
                      </div>
                      <IconButton label={k("rule.moveUp")} size="sm" disabled={position === 0} onClick={() => moveAction(position, -1)}>
                        <ChevronUp aria-hidden />
                      </IconButton>
                      <IconButton label={k("rule.moveDown")} size="sm" disabled={position === value.actions.length - 1} onClick={() => moveAction(position, 1)}>
                        <ChevronDown aria-hidden />
                      </IconButton>
                      <IconButton label={k("rule.removeAction")} disabled={value.actions.length === 1} onClick={() => set({ actions: value.actions.filter((item) => item.id !== action.id) })}>
                        <X aria-hidden />
                      </IconButton>
                    </>
                  )}
                </div>
                {message ? <p className="ms-7 mt-1 text-caption text-status-danger-ink">{message}</p> : null}
                {schemaAction?.renderSettings ? (
                  <div className="ms-8 mt-3 border-s border-border ps-4">
                    {schemaAction.renderSettings(settings, (next) => set({ actions: value.actions.map((item) => (item.id === action.id ? { ...item, settings: next } : item)) }))}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
        {!readOnly ? (
          <div className="border-t border-border p-2">
            <Button variant="quiet" size="sm" onClick={addAction}>
              <Plus aria-hidden /> {k("rule.addAction")}
            </Button>
          </div>
        ) : null}
      </SectionCard>

      {value.limits ? (
        <>
          <Connector />
          <section className="rounded-card border border-border bg-card p-4 shadow-card">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-title-3">{k("rule.limits")}</h3>
                <p className="text-small text-ink-2">{k("rule.limitToggle")}</p>
              </div>
              <Switch aria-label={k("rule.limitToggle")} checked={value.limits.enabled} disabled={readOnly} onCheckedChange={(enabled) => set({ limits: { ...value.limits!, enabled } })} />
            </div>
            {value.limits.enabled ? (
              <div className="mt-3 flex flex-wrap items-center gap-2 text-small">
                {k("rule.atMost")}
                <Input aria-label={k("rule.limitCount")} className="w-20 tabular-nums" inputMode="numeric" value={value.limits.count} disabled={readOnly} onChange={(event) => set({ limits: { ...value.limits!, count: event.target.value } })} />
                {k("rule.timesPer")}
                <NativeSelect aria-label={k("rule.limitScope")} value={value.limits.scope} disabled={readOnly} onChange={(event) => set({ limits: { ...value.limits!, scope: event.target.value } })}>
                  {(limitScopes ?? []).map((scope) => (
                    <option key={scope.value} value={scope.value}>
                      {scope.label}
                    </option>
                  ))}
                </NativeSelect>
                {k("rule.per")}
                <NativeSelect aria-label={k("rule.limitPeriod")} value={value.limits.period} disabled={readOnly} onChange={(event) => set({ limits: { ...value.limits!, period: event.target.value } })}>
                  {(limitPeriods ?? []).map((period) => (
                    <option key={period.value} value={period.value}>
                      {period.label}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            ) : null}
          </section>
        </>
      ) : null}
    </div>
  );
}

/** The value control that fits the field type. */
function ConditionValue({ field, value, invalid, onChange }: { field: RuleField | undefined; value: string; invalid: boolean; onChange: (next: string) => void }) {
  const k = useKitText();
  if (!field) return <Input aria-label={k("rule.value")} disabled value={value} readOnly />;
  if (field.type === "choice") {
    return (
      <NativeSelect aria-label={k("rule.value")} aria-invalid={invalid || undefined} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="" disabled>
          {k("rule.chooseValue")}
        </option>
        {(field.options ?? []).map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </NativeSelect>
    );
  }
  if (field.type === "choices") {
    const chosen = new Set(value ? value.split(",") : []);
    return (
      <div role="group" aria-label={k("rule.value")} className="flex flex-wrap gap-1.5">
        {(field.options ?? []).map((option) => {
          const on = chosen.has(option.value);
          return (
            <PlainButton
              key={option.value}
              type="button"
              aria-pressed={on}
              onClick={() => {
                const next = new Set(chosen);
                if (on) next.delete(option.value);
                else next.add(option.value);
                onChange([...next].join(","));
              }}
              className={cn("rounded-full border px-2.5 py-1 text-small outline-none focus-visible:ring-[3px] focus-visible:ring-ring-soft", on ? "border-action/40 bg-action-soft text-action-ink" : "border-border-strong bg-card text-ink-2")}
            >
              {option.label}
            </PlainButton>
          );
        })}
      </div>
    );
  }
  if (field.type === "money") {
    return <CurrencyInput aria-label={k("rule.value")} aria-invalid={invalid || undefined} currencySymbol={field.symbol ?? ""} type="text" inputMode="decimal" className="text-end tabular-nums" value={value} onChange={(event) => onChange(event.target.value)} />;
  }
  return (
    <Input
      aria-label={k("rule.value")}
      aria-invalid={invalid || undefined}
      type={field.type === "date" ? "date" : "text"}
      inputMode={field.type === "number" ? "decimal" : undefined}
      className={field.type === "number" ? "tabular-nums" : undefined}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}
