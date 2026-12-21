"use client";

import { useTranslations } from "next-intl";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Settings } from "@/components/settings/types";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import {
  HR_FEATURE_NUMBERED_DOCUMENTS,
  HR_NUMBERED_DOCUMENTS,
  MAX_NUMBER_PREFIX_LENGTH,
  NUMBERED_DOCUMENTS,
  NUMBER_PADDING,
  normalizeNumberingSettings,
  previewDocumentNumber,
  type NumberedDocument,
} from "@/lib/settings/sections/numbering";
import { giftCardsSwitchedOn } from "@/lib/settings/sections/gift-cards";
import { quotationsSwitchedOn } from "@/lib/settings/sections/quotations";
import { hrFeatureOn } from "@/lib/hr/hr-features";
import { hrSwitchedOn } from "@/lib/settings/sections/hr";
import { SettingsTabHeader } from "./settings-tab-header";
import { StickySaveFooter } from "./sticky-save-footer";

/**
 * Settings → Numbering: the prefix and width of every numbered document. A
 * changed prefix starts its own count after the highest number already
 * carrying it; documents already numbered keep their numbers.
 */
export function NumberingSettingsTab(props: {
  settings: Settings;
  isSaving: boolean;
  isDirty: boolean;
  updateField: (path: string, value: unknown) => void;
  onSave: () => void | Promise<unknown>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const numbering = normalizeNumberingSettings(props.settings.numbering);
  // Gift cards switched off (Settings → Gift cards, 2026-10-27): their numbers are left out.
  const giftCardsOn = !props.settings.giftCards || giftCardsSwitchedOn(props.settings.giftCards);
  // So are quotations' (Settings → Quotations, docs/QUOTATION_PLAN.md P15), off by default.
  const quotationsOn = quotationsSwitchedOn(props.settings.quotations);
  // HRM: the HR documents only while HR is on (P37).
  const hrOn = hrSwitchedOn(props.settings.hr);
  // HRM2: a letter and an expense claim only while their own feature is on too.
  const featureOn = (kind: NumberedDocument) => {
    const feature = HR_FEATURE_NUMBERED_DOCUMENTS[kind];
    return !feature || hrFeatureOn(props.settings.hr, feature);
  };
  // The draft as typed (an emptied prefix shows empty rather than the default).
  const draft = (props.settings.numbering ?? {}) as Partial<Record<NumberedDocument, { prefix?: string; padding?: number }>>;
  const branchCode = (props.settings.numbering as { branchCode?: unknown } | undefined)?.branchCode === true;

  const names: Record<NumberedDocument, string> = {
    sale: tSafe("admin.settings.numbering.sale", "Sale"),
    return: tSafe("admin.settings.numbering.return", "Return"),
    receipt: tSafe("admin.settings.numbering.receipt", "Customer receipt"),
    po: tSafe("admin.settings.numbering.po", "Purchase order"),
    grn: tSafe("admin.settings.numbering.grn", "Goods received"),
    bill: tSafe("admin.settings.numbering.bill", "Supplier bill"),
    payment: tSafe("admin.settings.numbering.payment", "Supplier payment"),
    journal: tSafe("admin.settings.numbering.journal", "Journal entry"),
    transfer: tSafe("admin.settings.numbering.transfer", "Stock transfer"),
    adjustment: tSafe("admin.settings.numbering.adjustment", "Stock adjustment"),
    count: tSafe("admin.settings.numbering.count", "Stock count"),
    giftCard: tSafe("admin.settings.numbering.giftCard", "Gift card"),
    purchaseReturn: tSafe("admin.settings.numbering.purchaseReturn", "Purchase return (debit note)"),
    expense: tSafe("admin.settings.numbering.expense", "Expense"),
    fundTransfer: tSafe("admin.settings.numbering.fundTransfer", "Fund transfer"),
    openingBalance: tSafe("admin.settings.numbering.openingBalance", "Opening balance"),
    openingDue: tSafe("admin.settings.numbering.openingDue", "Opening due"),
    quotation: tSafe("admin.settings.numbering.quotation", "Quotation"),
    warrantyClaim: tSafe("admin.settings.numbering.warrantyClaim", "Warranty claim"),
    employee: tSafe("admin.settings.numbering.employee", "Employee"),
    payRun: tSafe("admin.settings.numbering.payRun", "Pay run"),
    employeeAdvance: tSafe("admin.settings.numbering.employeeAdvance", "Employee advance"),
    payrollLiabilityPayment: tSafe("admin.settings.numbering.payrollLiabilityPayment", "Payroll deductions paid"),
    letter: tSafe("admin.settings.numbering.letter", "HR letter"),
    expenseClaim: tSafe("admin.settings.numbering.expenseClaim", "Expense claim"),
    salesOrder: tSafe("admin.settings.numbering.salesOrder", "Sales order"),
    delivery: tSafe("admin.settings.numbering.delivery", "Delivery"),
  };

  return (
    <div className="space-y-4">
      <SettingsTabHeader
        title={tSafe("admin.settings.numbering.title", "Numbering")}
        description={tSafe(
          "admin.settings.numbering.description",
          "How each kind of document is numbered. A new prefix counts on from the highest number already using it; numbered documents keep their numbers. A register's own receipt prefix replaces the sale prefix there.",
        )}
      />
      <Card>
        <CardContent className="flex items-start justify-between gap-4 p-4">
          <div className="space-y-1">
            <label htmlFor="numbering-branch-code" className="text-sm font-medium">
              {tSafe("admin.settings.numbering.branchCode", "Branch code in numbers")}
            </label>
            <p className="text-xs text-muted-foreground">
              {tSafe(
                "admin.settings.numbering.branchCodeHint",
                "Sales, returns, purchases, stock and money documents carry their branch's code after the prefix, and each branch counts on its own: SAL-MALL-000001. A branch without a code keeps the plain number; journals and opening balances never carry one.",
              )}
            </p>
          </div>
          <Switch id="numbering-branch-code" checked={branchCode} onCheckedChange={(on) => props.updateField("numbering.branchCode", on)} />
        </CardContent>
      </Card>
      <Card>
        <CardContent className="overflow-x-auto p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("admin.settings.numbering.document", "Document")}</TableHead>
                <TableHead className="w-36">{tSafe("admin.settings.numbering.prefix", "Prefix")}</TableHead>
                <TableHead className="w-28">{tSafe("admin.settings.numbering.digits", "Digits")}</TableHead>
                <TableHead className="w-40">{tSafe("admin.settings.numbering.example", "Example")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {NUMBERED_DOCUMENTS.filter((kind) => (kind !== "giftCard" || giftCardsOn) && (kind !== "quotation" || quotationsOn) && (hrOn || !HR_NUMBERED_DOCUMENTS.includes(kind)) && featureOn(kind)).map((kind) => (
                <TableRow key={kind}>
                  <TableCell className="font-medium whitespace-normal">
                    <label htmlFor={`numbering-${kind}`}>{names[kind]}</label>
                  </TableCell>
                  <TableCell>
                    <Input
                      id={`numbering-${kind}`}
                      className="h-8 w-28 uppercase"
                      maxLength={MAX_NUMBER_PREFIX_LENGTH}
                      value={draft[kind]?.prefix ?? numbering[kind].prefix}
                      onChange={(event) =>
                        props.updateField(
                          `numbering.${kind}.prefix`,
                          event.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ""),
                        )
                      }
                    />
                  </TableCell>
                  <TableCell>
                    <NumberInput
                      aria-label={tSafe("admin.settings.numbering.digitsFor", "Digits for {document}", { document: names[kind] })}
                      className="h-8 w-20 tabular-nums"
                      min={NUMBER_PADDING.min}
                      max={NUMBER_PADDING.max}
                      step={1}
                      value={numbering[kind].padding}
                      whenEmpty="keep"
                      normalize={Math.trunc}
                      onValueChange={(next) => {
                        if (next !== undefined) props.updateField(`numbering.${kind}.padding`, next);
                      }}
                    />
                  </TableCell>
                  <TableCell className="font-mono text-sm tabular-nums">
                    {previewDocumentNumber(
                      { prefix: draft[kind]?.prefix || numbering[kind].prefix, padding: numbering[kind].padding },
                      1,
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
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
