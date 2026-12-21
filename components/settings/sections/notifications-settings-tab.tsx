"use client";

import { useTranslations } from "next-intl";
import Link from "@/components/language/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import type { Settings } from "@/components/settings/types";
import { SettingList, SettingRow, SettingUnit } from "@/components/settings/fields/setting-row";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { templateEventOfNotice } from "@/lib/marketing/template-catalog";
import { NOTIFICATION_EVENTS } from "@/lib/notifications/notification-events";
import {
  BILL_DUE_DAYS_BOUNDS,
  CUSTOMER_DUE_REPEAT_DAYS_BOUNDS,
  CUSTOMER_NOTICE_KEYS,
  DIGEST_HOUR_BOUNDS,
  STORE_CREDIT_NOTICE_DAYS_BOUNDS,
  BATCH_EXPIRY_NOTICE_DAYS_BOUNDS,
  MEMBER_ABSENT_DAYS_BOUNDS,
  shownNotificationEvents,
  normalizeNotificationSettings,
  type NotificationChannel,
} from "@/lib/settings/sections/notifications";
import { hrSwitchedOn } from "@/lib/settings/sections/hr";
import { DueStepsEditor } from "./due-steps-editor";
import { SettingsTabHeader } from "./settings-tab-header";
import { StickySaveFooter } from "./sticky-save-footer";

/**
 * Settings → Notifications (N1): for each event, whether the people it
 * concerns get it in the bell, by email and by text; what customers are sent
 * about their own account; and when the daily checks run. SMS needs Settings
 * → SMS switched on and a test sent first, and the page says so while it is
 * not. Each customer notice links to its words in Marketing → Templates
 * (docs/CRM_PLAN.md P14) for whoever may read them.
 */
export function NotificationsSettingsTab(props: {
  settings: Settings;
  isSaving: boolean;
  isDirty: boolean;
  updateField: (path: string, value: unknown) => void;
  onSave: () => void | Promise<unknown>;
  /** marketing.view: the "Edit the words" link on each customer notice. */
  canOpenTemplates?: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { settings, updateField } = props;
  const config = normalizeNotificationSettings(settings.notifications);
  const smsReady = settings._meta?.smsReady === true;
  const emailOn = settings.email?.enabled === true;
  // HRM: the HR events only while HR is on (P37).
  const hrOn = hrSwitchedOn(settings.hr);
  // Gym & Club fixes (D20): a gym lists its own two digests and leaves out the stock and buying rows (their code still runs).
  const businessType = (settings as { businessType?: string | null }).businessType;
  const gym = businessType === "gym";
  const events = shownNotificationEvents({ hrOn, businessType });

  const channelLabel: Record<NotificationChannel, string> = {
    inApp: tSafe("notifications.settings.inApp", "In app"),
    email: tSafe("notifications.settings.email", "Email"),
    sms: tSafe("notifications.settings.sms", "Text"),
    push: tSafe("notifications.push.channel", "Browser push"),
  };
  const cadence = {
    instant: tSafe("notifications.settings.cadence.instant", "When it happens"),
    daily: tSafe("notifications.settings.cadence.daily", "Once a day"),
    hourly: tSafe("notifications.settings.cadence.hourly", "Checked every hour"),
  } as const;

  const numberRow = (
    key: "billDueDays" | "customerDueAfterDays" | "customerDueRepeatDays" | "storeCreditNoticeDays" | "batchExpiryNoticeDays" | "memberAbsentDays",
    bounds: { min: number; max: number },
    label: string,
    hint: string,
  ) => (
    <SettingRow inputId={`notifications-${key}`} label={label} hint={hint}>
      <NumberInput
        id={`notifications-${key}`}
        className="w-24 tabular-nums"
        min={bounds.min}
        max={bounds.max}
        step={1}
        value={config[key]}
        whenEmpty="keep"
        onValueChange={(next) => {
          if (next !== undefined) updateField(`notifications.${key}`, next);
        }}
      />
      <SettingUnit>{tSafe("notifications.settings.days", "days")}</SettingUnit>
    </SettingRow>
  );

  return (
    <div className="space-y-4" data-testid="notifications-settings">
      <SettingsTabHeader
        title={tSafe("notifications.settings.title", "Notifications")}
        description={tSafe(
          "notifications.settings.description",
          "Who hears of what, and how: in the bell at the top of the page, by email, or by text message.",
        )}
      />

      {!smsReady ? (
        <p className="text-muted-foreground rounded-lg border border-dashed p-3 text-sm" data-testid="sms-not-ready">
          {tSafe(
            "notifications.settings.smsNotReady",
            "Text messages stay off until SMS is switched on in Settings → SMS and a test message has been sent. Choices ticked here wait for that.",
          )}
        </p>
      ) : null}
      {!emailOn ? (
        <p className="text-muted-foreground rounded-lg border border-dashed p-3 text-sm">
          {tSafe("notifications.settings.emailNotReady", "Email goes out once Settings → Email is set up.")}
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("notifications.settings.staff", "For the team")}</CardTitle>
          <CardDescription>
            {tSafe(
              "notifications.settings.staffDesc",
              "Each goes to the people whose role covers it, at their own branches. A text goes to the number on their profile; browser push reaches only devices each person has enabled.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <div className="divide-y" role="table" aria-label={tSafe("notifications.settings.staff", "For the team")}>
            {events.map((event) => (
              <div key={event} role="row" className="flex flex-col gap-3 p-4 @xl:flex-row @xl:items-center" data-testid={`event-${event}`}>
                <div role="rowheader" className="min-w-0 flex-1 space-y-0.5">
                  <div className="text-sm font-medium">{tSafe(`notifications.settings.events.${event}.label`, event)}</div>
                  <div className="text-muted-foreground text-sm">
                    {tSafe(`notifications.settings.events.${event}.hint`, "")}{" "}
                    <span className="whitespace-nowrap">· {cadence[NOTIFICATION_EVENTS[event].cadence]}</span>
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap gap-4">
                  {(["inApp", "email", "sms", "push"] as const).map((channel) => {
                    const id = `notify-${event}-${channel}`;
                    return (
                      <label key={channel} htmlFor={id} role="cell" className="flex items-center gap-2 text-sm">
                        <Checkbox
                          id={id}
                          checked={config.events[event][channel]}
                          onCheckedChange={(on) => updateField(`notifications.events.${event}.${channel}`, on === true)}
                        />
                        {channelLabel[channel]}
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("notifications.settings.customers", "For customers")}</CardTitle>
          <CardDescription>
            {tSafe(
              "notifications.settings.customersDesc",
              "Sent to the customer's own email or phone, in the business's language. Off until you switch them on.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <div className="divide-y">
            {CUSTOMER_NOTICE_KEYS.map((notice) => (
              <div key={notice}>
                <div className="flex flex-col gap-3 p-4 @xl:flex-row @xl:items-center" data-testid={`customer-${notice}`}>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="text-sm font-medium">{tSafe(`notifications.settings.customerNotices.${notice}.label`, notice)}</div>
                    <div className="text-muted-foreground text-sm">{tSafe(`notifications.settings.customerNotices.${notice}.hint`, "")}</div>
                    {props.canOpenTemplates ? (
                      <Link
                        href={`/marketing/templates?event=${templateEventOfNotice(notice)}`}
                        className="text-action-ink text-sm font-medium hover:underline"
                        data-testid={`customer-${notice}-words`}
                      >
                        {tSafe("marketing.templates.editWords", "Edit the words →")}
                      </Link>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-4">
                    {(["email", "sms"] as const).map((channel) => {
                      const id = `customer-${notice}-${channel}`;
                      return (
                        <label key={channel} htmlFor={id} className="flex items-center gap-2 text-sm">
                          <Checkbox
                            id={id}
                            checked={config.customers[notice][channel]}
                            onCheckedChange={(on) => updateField(`notifications.customers.${notice}.${channel}`, on === true)}
                          />
                          {channelLabel[channel]}
                        </label>
                      );
                    })}
                  </div>
                </div>
                {/* CRM 2 P24–P26: the due reminder's steps, smallest due and follow-up task. */}
                {notice === "dueReminder" ? (
                  <div className="px-4 pb-4">
                    <DueStepsEditor config={config} updateField={updateField} canOpenTemplates={props.canOpenTemplates} />
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("notifications.settings.timing", "Timing")}</CardTitle>
        </CardHeader>
        <CardContent>
          <SettingList>
            {numberRow(
              "billDueDays",
              BILL_DUE_DAYS_BOUNDS,
              tSafe("notifications.settings.billDueDays", "Supplier bills due within"),
              tSafe("notifications.settings.billDueDaysHint", "A bill is mentioned this many days before it falls due, and again once it is past due."),
            )}
            {/* "Remind about dues older than" is the first due step now (For customers → due reminder). */}
            {numberRow(
              "customerDueRepeatDays",
              CUSTOMER_DUE_REPEAT_DAYS_BOUNDS,
              tSafe("notifications.settings.customerDueRepeatDays", "Remind again every"),
              tSafe("notifications.settings.customerDueRepeatDaysHint", "While a due stays unpaid, the reminder goes out again after this many days."),
            )}
            {numberRow(
              "storeCreditNoticeDays",
              STORE_CREDIT_NOTICE_DAYS_BOUNDS,
              tSafe("notifications.settings.storeCreditNoticeDays", "Store credit expiring within"),
              tSafe("notifications.settings.storeCreditNoticeDaysHint", "Credit that expires within this many days is announced once."),
            )}
            {gym
              ? numberRow(
                  "memberAbsentDays",
                  MEMBER_ABSENT_DAYS_BOUNDS,
                  tSafe("notifications.settings.memberAbsentDays", "Members not coming for"),
                  tSafe("notifications.settings.memberAbsentDaysHint", "A member with a live membership and no visit for this many days is in the morning digest."),
                )
              : numberRow(
                  "batchExpiryNoticeDays",
                  BATCH_EXPIRY_NOTICE_DAYS_BOUNDS,
                  tSafe("notifications.settings.batchExpiryNoticeDays", "Batches expiring within"),
                  tSafe("notifications.settings.batchExpiryNoticeDaysHint", "Batches with stock that expire within this many days, or have expired, are in the morning digest."),
                )}
            <SettingRow
              inputId="notifications-registerCloseTime"
              label={tSafe("notifications.settings.registerCloseTime", "Registers closed by")}
              hint={tSafe(
                "notifications.settings.registerCloseTimeHint",
                "A register still open after this time (the business's clock) is reported to the managers of its branch and to the cashier who opened it.",
              )}
            >
              <Input
                id="notifications-registerCloseTime"
                type="time"
                className="w-32 tabular-nums"
                value={config.registerCloseTime}
                onChange={(event) => {
                  if (/^\d{2}:\d{2}$/.test(event.target.value)) updateField("notifications.registerCloseTime", event.target.value);
                }}
              />
            </SettingRow>
            <SettingRow
              inputId="notifications-digestHour"
              label={tSafe("notifications.settings.digestHour", "Daily digests from")}
              hint={tSafe(
                "notifications.settings.digestHourHint",
                "Low stock, late orders, bills, dues and expiring credit are checked once a day, from this hour on.",
              )}
            >
              <NativeSelect
                id="notifications-digestHour"
                className="w-32"
                value={String(config.digestHour)}
                onChange={(event) => updateField("notifications.digestHour", Number(event.target.value))}
              >
                {Array.from({ length: DIGEST_HOUR_BOUNDS.max + 1 }, (_, hour) => (
                  <option key={hour} value={hour}>
                    {`${String(hour).padStart(2, "0")}:00`}
                  </option>
                ))}
              </NativeSelect>
            </SettingRow>
          </SettingList>
        </CardContent>
      </Card>

      <StickySaveFooter
        label={tSafe("admin.settings.general.save", "Save changes")}
        isSaving={props.isSaving}
        isDirty={props.isDirty}
        onSave={props.onSave}
      />
    </div>
  );
}
