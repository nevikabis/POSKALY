"use client";

import { useState, type ReactNode } from "react";
import { BellRing } from "@/components/icons/i/bell-ring";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Mail } from "@/components/icons/i/mail";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { useReceivablesLabels } from "@/components/receivables/receivables-ui";
import { ApiClientError, apiClient, describeApiError } from "@/lib/api/client";
import {
  CUSTOMER_SEND_BLOCKED,
  CUSTOMER_SEND_LIMITED,
  reminderBlock,
  statementBlock,
  type CustomerContactFacts,
  type CustomerDeliveryReady,
  type CustomerSendBlock,
} from "@/lib/receivables/customer-send-rules";

/**
 * Money review, C2 item 4: "Send reminder" and "Send statement" — on a
 * Receivables row and on the customer's Statement tab. Disabled, with the
 * reason as its hint, when it cannot work (customer-send-rules.ts, the
 * routes' own reasons); a refusal from the route is worded here.
 */

function useSendWords() {
  const { tSafe } = useReceivablesLabels();
  const blockText = (reason: CustomerSendBlock) =>
    ({
      nothing_owed: tSafe("receivables.send.nothingOwed", "This customer owes nothing."),
      no_channel: tSafe("receivables.send.noChannel", "Set up email or SMS in Settings first."),
      no_contact: tSafe("receivables.send.noContact", "This customer has no email address or phone number."),
      no_email_setup: tSafe("receivables.send.noEmailSetup", "Email is not set up for this business."),
      no_email: tSafe("receivables.send.noEmail", "This customer has no email address."),
    })[reason];
  const failure = (error: unknown) => {
    if (error instanceof ApiClientError) {
      if (error.code === CUSTOMER_SEND_LIMITED) return tSafe("receivables.send.limited", "A message was already sent to this customer a short while ago. Try again later.");
      if (error.code === CUSTOMER_SEND_BLOCKED && typeof error.details?.reason === "string") return blockText(error.details.reason as CustomerSendBlock);
      if (error.code === "PDF_UNAVAILABLE") return tSafe("receivables.send.pdfUnavailable", "The statement PDF cannot be made on this server.");
    }
    return describeApiError(error, tSafe("receivables.send.failed", "It could not be sent. Try again later."));
  };
  return { tSafe, blockText, failure };
}

/** The button, wrapped so a disabled one still shows its reason on hover. */
function SendButton({
  label,
  hint,
  icon,
  busy,
  disabled,
  onClick,
  iconOnly,
  testId,
}: {
  label: string;
  hint: string | null;
  icon: ReactNode;
  busy: boolean;
  disabled: boolean;
  onClick: () => void;
  iconOnly: boolean;
  testId: string;
}) {
  return (
    <span title={hint ?? label} className="inline-flex">
      <Button
        type="button"
        size={iconOnly ? "icon-sm" : "sm"}
        variant={iconOnly ? "ghost" : "outline"}
        disabled={disabled || busy}
        onClick={onClick}
        aria-label={iconOnly ? label : undefined}
        data-testid={testId}
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : icon}
        {iconOnly ? null : <span className="ml-1.5">{label}</span>}
      </Button>
    </span>
  );
}

export function SendReminderButton({
  customer,
  ready,
  contact,
  owed,
  iconOnly = false,
}: {
  customer: { id: string; name: string };
  ready: CustomerDeliveryReady;
  contact: CustomerContactFacts;
  /** What they owe after their advance, as the screen shows it. */
  owed: number;
  iconOnly?: boolean;
}) {
  const { tSafe, blockText, failure } = useSendWords();
  const [busy, setBusy] = useState(false);
  const block = reminderBlock(ready, contact, owed);
  const label = iconOnly
    ? tSafe("receivables.send.reminderTo", "Send a payment reminder to {name}", { name: customer.name })
    : tSafe("receivables.send.reminder", "Send reminder");
  const send = async () => {
    setBusy(true);
    try {
      await apiClient.post(`/api/accounting/receivables/customers/${customer.id}/reminder`);
      toast.success(tSafe("receivables.send.reminderSent", "Reminder sent to {name}", { name: customer.name }));
    } catch (error) {
      toast.error(failure(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SendButton
      label={label}
      hint={block ? blockText(block) : null}
      icon={<BellRing className="h-4 w-4" />}
      busy={busy}
      disabled={block !== null}
      onClick={() => void send()}
      iconOnly={iconOnly}
      testId="send-reminder"
    />
  );
}

export function SendStatementButton({
  customer,
  ready,
  contact,
  period,
}: {
  customer: { id: string; name: string };
  ready: CustomerDeliveryReady;
  contact: Pick<CustomerContactFacts, "hasEmail">;
  /** The days on screen ("" for none). */
  period: { from: string; to: string };
}) {
  const { tSafe, blockText, failure } = useSendWords();
  const [busy, setBusy] = useState(false);
  const block = statementBlock(ready, contact);
  const send = async () => {
    setBusy(true);
    try {
      await apiClient.post(`/api/accounting/receivables/customers/${customer.id}/statement`, {
        ...(period.from ? { from: period.from } : {}),
        ...(period.to ? { to: period.to } : {}),
      });
      toast.success(tSafe("receivables.send.statementSent", "Statement emailed to {name}", { name: customer.name }));
    } catch (error) {
      toast.error(failure(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SendButton
      label={tSafe("receivables.send.statement", "Send statement")}
      hint={block ? blockText(block) : null}
      icon={<Mail className="h-4 w-4" />}
      busy={busy}
      disabled={block !== null}
      onClick={() => void send()}
      iconOnly={false}
      testId="send-statement"
    />
  );
}
