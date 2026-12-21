"use client";

import { useTranslations } from "next-intl";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CurrencyNumberInput } from "@/components/ui/currency-input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useCurrency } from "@/providers/currency-provider";
import {
  CUSTOMER_DUE_AFTER_DAYS_BOUNDS,
  CUSTOMER_DUE_MIN_AMOUNT_BOUNDS,
  DUE_STEP_TEMPLATE_EVENTS,
  MAX_CUSTOMER_DUE_STEPS,
  type CustomerDueStep,
  type DueStepTemplateEvent,
  type NotificationSettings,
} from "@/lib/settings/sections/notifications";

/** A step added after `last`: two weeks on, in the next firmer words. */
function nextStep(last: CustomerDueStep, index: number): CustomerDueStep {
  return {
    afterDays: Math.min(last.afterDays + 14, CUSTOMER_DUE_AFTER_DAYS_BOUNDS.max),
    templateEvent: DUE_STEP_TEMPLATE_EVENTS[Math.min(index, DUE_STEP_TEMPLATE_EVENTS.length - 1)]!,
  };
}

/** Each step later than the one before (the server refuses the list otherwise). */
function inOrder(steps: readonly CustomerDueStep[]): boolean {
  return steps.every((step, index) => index === 0 || step.afterDays > steps[index - 1]!.afterDays);
}

// i18n-prefix: admin.settings.notifications.dueSteps.
/**
 * Settings → Notifications → Customers → due reminder (docs/CRM_PLAN.md
 * P24–P26): up to three steps, each a number of days past the due date and
 * its words (gentle, firm, final), the smallest due reminded of, and the
 * follow-up task past the last step. The first step is what "Remind about
 * dues older than" was; a business that never changes them keeps the one.
 */
export function DueStepsEditor({
  config,
  updateField,
  canOpenTemplates,
}: {
  config: Pick<NotificationSettings, "customerDueSteps" | "customerDueMinAmount" | "customerDueFollowUpTask" | "customerDueRepeatDays">;
  updateField: (path: string, value: unknown) => void;
  canOpenTemplates?: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { currency } = useCurrency();
  const steps = config.customerDueSteps;

  const words: Record<DueStepTemplateEvent, string> = {
    dueReminder: tSafe("admin.settings.notifications.dueSteps.words.dueReminder", "Gentle (today's reminder)"),
    dueReminderFirm: tSafe("admin.settings.notifications.dueSteps.words.dueReminderFirm", "Firm"),
    dueReminderFinal: tSafe("admin.settings.notifications.dueSteps.words.dueReminderFinal", "Final"),
  };

  const setSteps = (next: CustomerDueStep[]) => {
    updateField("notifications.customerDueSteps", next);
    // The staff's digest counts from the first step too.
    updateField("notifications.customerDueAfterDays", next[0]!.afterDays);
  };
  const change = (index: number, patch: Partial<CustomerDueStep>) => setSteps(steps.map((step, at) => (at === index ? { ...step, ...patch } : step)));

  return (
    <div className="space-y-4 rounded-lg border p-3" data-testid="due-steps">
      <div className="space-y-0.5">
        <div className="text-sm font-medium">{tSafe("admin.settings.notifications.dueSteps.title", "Steps")}</div>
        <p className="text-muted-foreground text-xs">
          {tSafe(
            "admin.settings.notifications.dueSteps.hint",
            "Each step starts this many days after the due date. Every {days} days the customer gets the words of the last step they have reached, once.",
            { days: config.customerDueRepeatDays },
          )}
        </p>
      </div>

      <ol className="space-y-2">
        {steps.map((step, index) => (
          <li key={index} className="flex flex-wrap items-center gap-2" data-testid={`due-step-${index + 1}`}>
            <span className="text-muted-foreground w-14 text-sm">
              {tSafe("admin.settings.notifications.dueSteps.step", "Step {number}", { number: index + 1 })}
            </span>
            <NumberInput
              id={`due-step-${index + 1}-days`}
              aria-label={tSafe("admin.settings.notifications.dueSteps.days", "Days after the due date")}
              className="w-20 tabular-nums"
              min={CUSTOMER_DUE_AFTER_DAYS_BOUNDS.min}
              max={CUSTOMER_DUE_AFTER_DAYS_BOUNDS.max}
              step={1}
              value={step.afterDays}
              whenEmpty="keep"
              normalize={Math.round}
              onValueChange={(next) => {
                if (next !== undefined) change(index, { afterDays: next });
              }}
            />
            <span className="text-muted-foreground text-sm">{tSafe("admin.settings.notifications.dueSteps.daysLate", "days late:")}</span>
            <NativeSelect
              id={`due-step-${index + 1}-words`}
              aria-label={tSafe("admin.settings.notifications.dueSteps.wordsLabel", "Words")}
              className="w-56"
              value={step.templateEvent}
              onChange={(event) => change(index, { templateEvent: event.target.value as DueStepTemplateEvent })}
            >
              {DUE_STEP_TEMPLATE_EVENTS.map((event) => (
                <option key={event} value={event}>
                  {words[event]}
                </option>
              ))}
            </NativeSelect>
            {canOpenTemplates ? (
              <Link href={`/marketing/templates?event=${step.templateEvent}`} className="text-action-ink text-sm font-medium hover:underline">
                {tSafe("marketing.templates.editWords", "Edit the words →")}
              </Link>
            ) : null}
            {steps.length > 1 ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={tSafe("admin.settings.notifications.dueSteps.remove", "Remove step {number}", { number: index + 1 })}
                onClick={() => setSteps(steps.filter((_, at) => at !== index))}
              >
                <Trash2 className="size-4" aria-hidden />
              </Button>
            ) : null}
          </li>
        ))}
      </ol>
      {!inOrder(steps) ? (
        <p className="text-destructive text-sm" role="alert">
          {tSafe("admin.settings.notifications.dueSteps.order", "Each step needs more days than the one before it.")}
        </p>
      ) : null}
      {steps.length < MAX_CUSTOMER_DUE_STEPS ? (
        <Button type="button" variant="outline" size="sm" onClick={() => setSteps([...steps, nextStep(steps[steps.length - 1]!, steps.length)])}>
          <Plus className="size-4" aria-hidden />
          {tSafe("admin.settings.notifications.dueSteps.add", "Add a step")}
        </Button>
      ) : null}

      <div className="grid gap-3 border-t pt-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="due-min-amount">{tSafe("admin.settings.notifications.dueSteps.minAmount", "Smallest due reminded of")}</Label>
          <CurrencyNumberInput
            id="due-min-amount"
            className="w-40"
            currencySymbol={currency.symbol}
            value={config.customerDueMinAmount}
            min={CUSTOMER_DUE_MIN_AMOUNT_BOUNDS.min}
            max={CUSTOMER_DUE_MIN_AMOUNT_BOUNDS.max}
            whenEmpty={0}
            onValueChange={(next) => updateField("notifications.customerDueMinAmount", next ?? 0)}
          />
          <p className="text-muted-foreground text-xs">
            {tSafe("admin.settings.notifications.dueSteps.minAmountHint", "A customer who owes less gets no reminder. 0: any due.")}
          </p>
        </div>
        <div className="flex items-start gap-2">
          <Checkbox
            id="due-follow-up-task"
            checked={config.customerDueFollowUpTask}
            onCheckedChange={(on) => updateField("notifications.customerDueFollowUpTask", on === true)}
            className="mt-0.5"
          />
          <div className="space-y-0.5">
            <Label htmlFor="due-follow-up-task" className="text-sm font-normal">
              {tSafe("admin.settings.notifications.dueSteps.followUp", "After the last step, a follow-up task")}
            </Label>
            <p className="text-muted-foreground text-xs">
              {tSafe(
                "admin.settings.notifications.dueSteps.followUpHint",
                "For the manager of the customer's branch: call them about the due. Once for a debt, even after the task is done.",
              )}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
