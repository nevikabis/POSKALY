"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Ban } from "@/components/icons/i/ban";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { Info } from "@/components/icons/i/info";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Lock } from "@/components/icons/i/lock";
import { Plus } from "@/components/icons/i/plus";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FileUploadField } from "@/components/ui/file-upload-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { preventEnterSubmit } from "@/components/common/prevent-enter-submit";
import { cashShortOf, useCashShort } from "@/components/accounting/cash-short";
import {
  COPIES_PER_RUN,
  EXPENSE_CATEGORIES_API,
  EXPENSES_API,
  INTERVALS,
  formatDay,
  isGeneratedCopy,
  isVersionConflict,
  newRequestKey,
  useExpenseLabels,
  type ExpenseCategoryOption,
  type ExpenseFormOptions,
  type ExpenseView,
} from "@/components/expenses/expense-types";
import { useApplyOnChange } from "@/hooks/use-apply-on-change";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, ApiClientError, describeApiError, isKeptRefusal } from "@/lib/api/client";
import { addDays } from "@/lib/dates/business-time";
import { dayToLocalDate } from "@/lib/dates/date-filter";
import { currencyPriceScale } from "@/lib/intl/money";
import {
  EXPENSE_RECEIPT_ACCEPT,
  EXPENSE_RECEIPT_MAX_SIZE_MB,
  EXPENSE_RECEIPT_ROUTE,
  expenseReceiptViewUrl,
} from "@/lib/expenses/expense-receipts";
import { firstOccurrenceDayOnOrAfter, pastDueDays, type RecurringInterval } from "@/lib/expenses/recurring-schedule";
import { cn } from "@/lib/utils";

/** "No branch": a head office cost, the whole business's. */
const HEAD_OFFICE = "head-office";
/** "Paid from": not paid yet, a bill owed. */
const UNPAID = "unpaid";
/** G13: the tax picker's "none" (an item value cannot be empty). */
const NO_TAX = "__no_tax__";
/** The receipt field's value for the receipt the expense already has (its key never leaves the server). */
const SAVED_RECEIPT_PREFIX = "saved-receipt/";

const LIMITS = { description: 300, payee: 200, reference: 120, note: 1000, category: 120 } as const;

interface UploadedReceipt {
  key: string;
  name: string;
  contentType: string;
  size: number;
}

interface ExpenseForm {
  day: string;
  locationId: string;
  categoryAccountId: string;
  amount: number | undefined;
  /** G13: the tax group of the tax inside the amount ("" none). */
  taxGroupId: string;
  /** G13: the tax as the bill states it; undefined works it out from the group. */
  taxAmount: number | undefined;
  description: string;
  payee: string;
  paidFrom: string;
  reference: string;
  /** "" none; the saved receipt; or the key of one uploaded in this dialog. */
  receipt: string;
  repeats: boolean;
  interval: RecurringInterval;
  endsDay: string;
  backfill: boolean;
  /** Money review gap 2: each copy marked paid from the paid-from account (off: each copy is owed). */
  autoPay: boolean;
  note: string;
}

type Field =
  | "day"
  | "amount"
  | "description"
  | "category"
  | "locationId"
  | "paidFrom"
  | "payee"
  | "reference"
  | "receipt"
  | "repeats"
  | "endsDay"
  | "note";

/** Top to bottom, so the first error found is the first one on screen. */
const FIELD_ORDER: Field[] = ["day", "amount", "description", "category", "locationId", "paidFrom", "payee", "reference", "receipt", "repeats", "endsDay", "note"];

/** Where each field's error sends the focus. */
const FIELD_INPUT_ID: Record<Field, string> = {
  day: "expense-day",
  amount: "expense-amount",
  description: "expense-description",
  category: "expense-category",
  locationId: "expense-branch",
  paidFrom: "expense-paid-from",
  payee: "expense-payee",
  reference: "expense-reference",
  receipt: "expense-receipt",
  repeats: "expense-repeats",
  endsDay: "expense-ends",
  note: "expense-note",
};

/** The server's names for the same fields. */
const SERVER_FIELD: Record<string, Field> = {
  day: "day",
  amount: "amount",
  description: "description",
  categoryAccountId: "category",
  locationId: "locationId",
  paidAccountId: "paidFrom",
  payee: "payee",
  reference: "reference",
  receipt: "receipt",
  recurring: "repeats",
  "recurring.interval": "repeats",
  "recurring.endsDay": "endsDay",
  note: "note",
};

/** The form field each change clears the error of. */
const FIELD_OF: Partial<Record<keyof ExpenseForm, Field>> = {
  day: "day",
  amount: "amount",
  description: "description",
  categoryAccountId: "category",
  locationId: "locationId",
  paidFrom: "paidFrom",
  payee: "payee",
  reference: "reference",
  receipt: "receipt",
  repeats: "repeats",
  interval: "repeats",
  endsDay: "endsDay",
  autoPay: "repeats",
  note: "note",
};

const savedReceiptValue = (name: string) => `${SAVED_RECEIPT_PREFIX}${encodeURIComponent(name || "receipt")}`;
const isSavedReceipt = (value: string) => value.startsWith(SAVED_RECEIPT_PREFIX);

/** The year of a "YYYY-MM-DD" day, for the calendar's year menu. */
function yearOf(day: string): number {
  const year = Number(day.slice(0, 4));
  return Number.isFinite(year) && year > 0 ? year : 2000;
}

/** Decimal places typed into an amount. */
function decimalsOf(amount: number): number {
  const [, fraction = ""] = String(amount).split(".");
  return fraction.length;
}

function emptyForm(options: ExpenseFormOptions, today: string): ExpenseForm {
  const branches = options.branches;
  return {
    day: today,
    // One branch is the branch; a whole-business viewer with several starts at head office.
    locationId: branches.length === 1 ? branches[0]!._id : options.headOffice ? HEAD_OFFICE : (branches[0]?._id ?? ""),
    // No default category: one preselected is where every expense nobody thought about lands.
    categoryAccountId: "",
    amount: undefined,
    taxGroupId: "",
    taxAmount: undefined,
    description: "",
    payee: "",
    paidFrom: options.accounts.find((account) => account.subtype === "cash")?.id ?? options.accounts[0]?.id ?? UNPAID,
    reference: "",
    receipt: "",
    repeats: false,
    interval: "monthly",
    endsDay: "",
    backfill: false,
    autoPay: false,
    note: "",
  };
}

function formFromExpense(expense: ExpenseView): ExpenseForm {
  return {
    day: expense.day,
    locationId: expense.location?.id ?? HEAD_OFFICE,
    categoryAccountId: expense.category.id,
    amount: expense.amount,
    taxGroupId: expense.taxGroup?.id ?? "",
    taxAmount: expense.taxAmount > 0 ? expense.taxAmount : undefined,
    description: expense.description,
    payee: expense.payee ?? "",
    paidFrom: expense.paidAccount?.id ?? UNPAID,
    reference: expense.reference ?? "",
    receipt: expense.receipt ? savedReceiptValue(expense.receipt.name) : "",
    repeats: Boolean(expense.recurring?.enabled),
    interval: expense.recurring?.interval ?? "monthly",
    endsDay: expense.recurring?.endsDay ?? "",
    backfill: false,
    // A template from before the switch existed reads as off: its copies are owed.
    autoPay: Boolean(expense.recurring?.autoPay),
    note: expense.note ?? "",
  };
}

/**
 * Recording, correcting or reading one expense.
 *
 * A form a person fills in about money, so it says what it will do before it
 * does it: which day a cost dated in a closed period is booked on, what a
 * repeating expense will create and when, that a bill already paid keeps its
 * money fields. It keeps what was typed (a receipt still uploading is waited
 * for, closing asks first) and says what is wrong next to the field.
 */
export function ExpenseFormDialog({
  open,
  onOpenChange,
  editing,
  readOnly = false,
  options,
  today,
  closedThrough,
  onSaved,
  onReload,
  onCategoryAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The expense being corrected or read; null to record a new one. */
  editing: ExpenseView | null;
  /** Shown, not changed: a void expense, or a viewer who may not record expenses. */
  readOnly?: boolean;
  options: ExpenseFormOptions;
  /** The business's today, "YYYY-MM-DD". */
  today: string;
  /** The last closed business day, or null. */
  closedThrough: string | null;
  onSaved: (expense: ExpenseView) => void;
  /** Reads the expense again after someone else saved it. */
  onReload: () => void;
  onCategoryAdded: (category: ExpenseCategoryOption) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { confirm } = useConfirmation();
  const cashShort = useCashShort();
  const { categoryName, categoryKeywords, accountLabel, intervalLabel } = useExpenseLabels();

  const [form, setForm] = useState<ExpenseForm>(() => (editing ? formFromExpense(editing) : emptyForm(options, today)));
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  /** Receipts uploaded in this dialog, by key, with a local preview of the file. */
  const [uploads, setUploads] = useState<Record<string, { receipt: UploadedReceipt; url: string }>>({});
  const previewUrls = useRef<string[]>([]);
  /** What the form held when it opened: the yardstick for "unsaved". */
  const [initial, setInitial] = useState("");
  const [requestKey, setRequestKey] = useState(() => newRequestKey("expense"));
  const [addingCategory, setAddingCategory] = useState(false);
  const [newCategory, setNewCategory] = useState("");
  const [isAddingCategory, setIsAddingCategory] = useState(false);

  // A fresh form each time it opens, filled from the expense when correcting one.
  useApplyOnChange([open, editing], () => {
    if (!open) return;
    const next = editing ? formFromExpense(editing) : emptyForm(options, today);
    setForm(next);
    setErrors({});
    setFormError(null);
    setConflict(false);
    setIsUploading(false);
    setUploads({});
    setAddingCategory(false);
    setNewCategory("");
    setInitial(JSON.stringify(next));
  });

  // The local previews of uploaded receipts go when the dialog closes.
  useEffect(() => {
    if (open) return;
    for (const url of previewUrls.current) URL.revokeObjectURL(url);
    previewUrls.current = [];
  }, [open]);
  useEffect(
    () => () => {
      for (const url of previewUrls.current) URL.revokeObjectURL(url);
    },
    [],
  );

  // Functional updates only: the receipt upload finishes after the person has
  // typed on, and an update built from the form as it was when it started
  // would put the amount and description back.
  const set = useCallback(<K extends keyof ExpenseForm>(key: K, value: ExpenseForm[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    const field = FIELD_OF[key];
    if (field) setErrors((current) => (current[field] ? { ...current, [field]: undefined } : current));
  }, []);

  const isCopy = Boolean(editing && isGeneratedCopy(editing));
  const settlement = editing?.settlement ?? null;
  /** A bill paid later keeps its money fields until the payment is undone. */
  const locked = Boolean(settlement);
  /**
   * Money review gap 1: changing a recorded expense's money reverses its
   * journal and posts another, which is `accounting.reverse`'s. Without it the
   * words, the payee, the receipt and the schedule stay editable.
   */
  const moneyLocked = Boolean(editing) && !options.canReverse;
  const moneyFieldsLocked = locked || moneyLocked;
  const wasRepeating = Boolean(editing?.recurring?.enabled);
  const dirty = open && !readOnly && JSON.stringify(form) !== initial;
  const busy = isSaving || readOnly;
  const scale = currencyPriceScale(options.currency);
  // G13: the tax the picked group takes out of the amount (its rate on the price), shown as the field's hint.
  const taxRate = options.taxGroups?.find((group) => group.id === form.taxGroupId)?.rate ?? null;
  const workedTax =
    taxRate !== null && form.amount !== undefined && form.amount > 0
      ? Math.round((form.amount - form.amount / (1 + taxRate / 100)) * 10 ** scale) / 10 ** scale
      : null;

  const categoryOptions = useMemo(() => {
    const rows = options.categories.filter((category) => category.isActive || category.id === form.categoryAccountId);
    const listed = rows.map((category) => ({
      value: category.id,
      label: category.isActive
        ? categoryName(category)
        : tSafe("expenses.form.categoryOff", "{name} (switched off)", { name: categoryName(category) }),
      keywords: categoryKeywords(category),
    }));
    // The expense's own category, even when the list no longer offers it.
    const own = editing?.category ?? null;
    if (own && form.categoryAccountId === own.id && !rows.some((category) => category.id === own.id)) {
      listed.push({ value: own.id, label: categoryName(own), keywords: own.code });
    }
    return listed;
  }, [categoryKeywords, categoryName, editing, form.categoryAccountId, options.categories, tSafe]);

  /** An account as the options know it (with its system key, so a system account reads translated). */
  const accountOf = useCallback(
    (account: { id: string; code: string; name: string }) => options.accounts.find((row) => row.id === account.id) ?? account,
    [options.accounts],
  );

  const accountOptions = useMemo(() => {
    const rows = options.accounts.map((account) => ({ value: account.id, label: accountLabel(account) }));
    // A switched-off account the expense was paid from still reads as itself.
    const own = editing?.paidAccount ?? null;
    if (own && !rows.some((row) => row.value === own.id)) {
      rows.push({ value: own.id, label: accountLabel(own) });
    }
    return rows;
  }, [accountLabel, editing, options.accounts]);

  const branchOptions = useMemo(() => {
    const rows = options.branches.map((branch) => ({ value: branch._id, label: branch.name }));
    const own = editing?.location ?? null;
    if (own && !rows.some((row) => row.value === own.id)) {
      rows.push({ value: own.id, label: own.name });
    }
    return rows;
  }, [editing, options.branches]);

  /** Whether the edit moves money (which day, branch, account, amount or category it is booked on). */
  const movesMoney = useMemo(() => {
    if (!editing) return true;
    const original = formFromExpense(editing);
    return (
      form.day !== original.day ||
      form.locationId !== original.locationId ||
      form.categoryAccountId !== original.categoryAccountId ||
      form.amount !== original.amount ||
      form.paidFrom !== original.paidFrom ||
      form.taxGroupId !== original.taxGroupId ||
      form.taxAmount !== original.taxAmount
    );
  }, [editing, form.amount, form.categoryAccountId, form.day, form.locationId, form.paidFrom, form.taxGroupId, form.taxAmount]);

  /** A cost dated in a closed period is booked just after the close. */
  const closedNote = useMemo(() => {
    if (readOnly || !closedThrough || !form.day || form.day > closedThrough || !movesMoney) return null;
    return tSafe(
      "expenses.form.closedPeriodNote",
      "The books are closed through {closed}. This will be booked on {booked}, so the closed period keeps its figures.",
      { closed: formatDay(closedThrough, locale), booked: formatDay(addDays(closedThrough, 1), locale) },
    );
  }, [closedThrough, form.day, locale, movesMoney, readOnly, tSafe]);

  /**
   * What the schedule will do. The copies already owed are only asked about
   * when it is being switched on now: a running template carries its own clock.
   */
  const schedule = useMemo(() => {
    if (!form.repeats || isCopy || !form.day || !today) return null;
    const endsDay = form.endsDay || null;
    const turningOn = !wasRepeating;
    const sameInterval = editing?.recurring?.interval === form.interval;
    // Resuming a paused template picks up where it stopped (the same interval only).
    const resumeFrom = turningOn && editing?.recurring && !editing.recurring.enabled && sameInterval ? editing.recurring.nextDueDay : null;
    const owed = turningOn ? pastDueDays({ day: form.day, recurring: { interval: form.interval, nextDueDay: resumeFrom, endsDay } }, today) : [];
    const next = turningOn
      ? form.backfill && owed.length > 0
        ? owed[0]!
        : firstOccurrenceDayOnOrAfter(form.day, form.interval, today)
      : sameInterval && editing?.recurring?.nextDueDay
        ? editing.recurring.nextDueDay
        : firstOccurrenceDayOnOrAfter(form.day, form.interval, today);
    const ended = Boolean(endsDay && next > endsDay);
    return { turningOn, owed, next, ended };
  }, [editing, form.backfill, form.day, form.endsDay, form.interval, form.repeats, isCopy, today, wasRepeating]);

  const validate = useCallback((): Partial<Record<Field, string>> => {
    const found: Partial<Record<Field, string>> = {};
    if (!form.day) found.day = tSafe("expenses.form.dayRequired", "Choose a date");
    else if (form.day > today && !moneyFieldsLocked) found.day = tSafe("expenses.form.dayFuture", "A cost cannot be dated in the future");
    const amount = form.amount;
    if (amount === undefined || !Number.isFinite(amount) || amount <= 0) {
      found.amount = tSafe("expenses.form.amountRequired", "Enter an amount above zero");
    } else if (decimalsOf(amount) > scale) {
      found.amount =
        scale === 0
          ? tSafe("expenses.form.amountWhole", "{currency} has no decimals: enter a whole amount", { currency: options.currency })
          : tSafe("expenses.form.amountDecimals", "Use at most {count} decimal places", { count: scale });
    }
    if (!form.description.trim()) found.description = tSafe("expenses.form.descriptionRequired", "Say what it was for");
    if (!form.categoryAccountId) found.category = tSafe("expenses.form.categoryRequired", "Choose a category");
    if (!form.locationId || (form.locationId === HEAD_OFFICE && !options.headOffice && !editing)) {
      found.locationId = tSafe("expenses.form.branchRequired", "Choose one of your branches");
    }
    if (!form.paidFrom) found.paidFrom = tSafe("expenses.form.paidFromRequired", "Choose how it was paid");
    if (form.repeats && !isCopy && form.endsDay && form.endsDay < form.day) {
      found.endsDay = tSafe("expenses.form.endsBeforeStart", "The last copy cannot be before the first");
    }
    return found;
  }, [editing, form, isCopy, moneyFieldsLocked, options.currency, options.headOffice, scale, tSafe, today]);

  const focusField = useCallback((field: Field) => {
    // After the render that shows the message, so it is read with the field.
    requestAnimationFrame(() => {
      const element = document.getElementById(FIELD_INPUT_ID[field]);
      element?.scrollIntoView({ block: "center", behavior: "smooth" });
      element?.focus({ preventScroll: true });
    });
  }, []);

  const showErrors = useCallback(
    (found: Partial<Record<Field, string>>) => {
      setErrors(found);
      const first = FIELD_ORDER.find((field) => found[field]);
      if (first) focusField(first);
    },
    [focusField],
  );

  const uploadReceipt = useCallback(
    async (file: File) => {
      const body = new FormData();
      body.append("file", file);
      const response = await fetch(EXPENSE_RECEIPT_ROUTE, { method: "POST", body });
      const json = (await response.json().catch(() => null)) as {
        success?: boolean;
        message?: string;
        errors?: Record<string, string[]>;
        data?: { receipt?: UploadedReceipt };
      } | null;
      const receipt = json?.data?.receipt;
      if (!response.ok || !json?.success || !receipt?.key) {
        const fieldMessage = Object.values(json?.errors ?? {})[0]?.[0];
        throw new Error(fieldMessage || json?.message || tSafe("expenses.form.uploadFailed", "The receipt was not uploaded"));
      }
      const url = URL.createObjectURL(file);
      previewUrls.current.push(url);
      setUploads((current) => ({ ...current, [receipt.key]: { receipt, url } }));
      return receipt.key;
    },
    [tSafe],
  );

  const receiptViewUrl = useCallback(
    (value: string) => {
      if (isSavedReceipt(value)) return editing ? expenseReceiptViewUrl(editing.id) : "";
      return uploads[value]?.url ?? "";
    },
    [editing, uploads],
  );

  const addCategory = useCallback(async () => {
    const name = newCategory.trim();
    if (!name || isAddingCategory) return;
    setIsAddingCategory(true);
    try {
      const { category } = await apiClient.post<{ category: ExpenseCategoryOption }>(
        EXPENSE_CATEGORIES_API,
        { name },
        { headers: { "Idempotency-Key": newRequestKey("expense-category") } },
      );
      onCategoryAdded({
        id: category.id,
        code: category.code,
        name: category.name,
        subtype: category.subtype,
        parentId: category.parentId ?? null,
        systemKey: category.systemKey ?? null,
        isActive: category.isActive !== false,
      });
      set("categoryAccountId", category.id);
      setAddingCategory(false);
      setNewCategory("");
      toast.success(tSafe("expenses.form.categoryAdded", "Category {name} added", { name: category.name }));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("expenses.form.categoryFailed", "The category was not added")));
    } finally {
      setIsAddingCategory(false);
    }
  }, [isAddingCategory, newCategory, onCategoryAdded, set, tSafe]);

  const save = useCallback(async () => {
    if (isSaving || isUploading || readOnly) return;
    setFormError(null);
    setConflict(false);
    const found = validate();
    if (Object.keys(found).length > 0) {
      showErrors(found);
      return;
    }

    const recurring = {
      enabled: form.repeats,
      interval: form.interval,
      endsDay: form.repeats && form.endsDay ? form.endsDay : null,
      backfill: Boolean(form.repeats && schedule?.turningOn && form.backfill && schedule.owed.length > 0),
      // Gap 2: only with an account to pay from.
      autoPay: Boolean(form.repeats && form.autoPay && form.paidFrom !== UNPAID),
    };
    const common = {
      day: form.day,
      locationId: form.locationId === HEAD_OFFICE ? null : form.locationId,
      categoryAccountId: form.categoryAccountId,
      amount: form.amount,
      // G13: optional; none sends nothing to reclaim.
      taxGroupId: form.taxGroupId || null,
      taxAmount: form.taxGroupId || form.taxAmount ? (form.taxAmount ?? null) : null,
      description: form.description.trim(),
      payee: form.payee.trim() || null,
      paidAccountId: form.paidFrom === UNPAID ? null : form.paidFrom,
      reference: form.reference.trim() || null,
      note: form.note.trim() || null,
    };

    const send = async (key: string, allowOverdraw: boolean) => {
      const overdraw = allowOverdraw ? { allowOverdraw: true } : {};
      if (editing) {
        const body = {
          ...common,
          version: editing.version,
          // The saved receipt is left as it is; a new one replaces it; none removes it.
          ...(isSavedReceipt(form.receipt) ? {} : { receipt: form.receipt ? (uploads[form.receipt]?.receipt ?? null) : null }),
          // Never for a copy the schedule made: its schedule is the template's.
          ...(isCopy ? {} : { recurring }),
          ...overdraw,
        };
        const { expense } = await apiClient.patch<{ expense: ExpenseView }>(`${EXPENSES_API}/${editing.id}`, body, {
          headers: { "Idempotency-Key": key },
        });
        toast.success(tSafe("expenses.form.updated", "{number} was updated", { number: expense.number }));
        return expense;
      }
      const body = {
        ...common,
        receipt: form.receipt ? (uploads[form.receipt]?.receipt ?? null) : null,
        recurring: form.repeats ? recurring : null,
        ...overdraw,
      };
      const { expense } = await apiClient.post<{ expense: ExpenseView }>(EXPENSES_API, body, { headers: { "Idempotency-Key": key } });
      toast.success(tSafe("expenses.form.created", "{number} was recorded", { number: expense.number }));
      return expense;
    };

    setIsSaving(true);
    try {
      let key = requestKey;
      let allowOverdraw = false;
      let expense: ExpenseView | null = null;
      while (!expense) {
        try {
          expense = await send(key, allowOverdraw);
        } catch (error) {
          const short = cashShortOf(error);
          if (!short) throw error;
          // The server keeps that refusal for its key: what is sent next is a new request.
          key = newRequestKey("expense");
          setRequestKey(key);
          if (!allowOverdraw && short.canOverride && (await cashShort.askAnyway(short))) {
            allowOverdraw = true;
            continue;
          }
          if (!short.canOverride) setFormError(cashShort.message(short));
          return;
        }
      }
      setRequestKey(newRequestKey("expense"));
      onOpenChange(false);
      onSaved(expense);
    } catch (error) {
      // A refusal the server keeps for its key: the corrected form is sent as a new request.
      if (isKeptRefusal(error)) setRequestKey(newRequestKey("expense"));
      if (isVersionConflict(error)) {
        setConflict(true);
        setFormError(describeApiError(error, tSafe("expenses.conflict", "Someone saved this expense meanwhile. Reload it and try again.")));
        return;
      }
      const fieldErrors: Partial<Record<Field, string>> = {};
      if (error instanceof ApiClientError && error.errors) {
        for (const [key, messages] of Object.entries(error.errors)) {
          const field = SERVER_FIELD[key];
          if (field && messages?.[0]) fieldErrors[field] = messages[0];
        }
      }
      if (Object.keys(fieldErrors).length > 0) showErrors(fieldErrors);
      else setFormError(describeApiError(error, tSafe("expenses.form.saveFailed", "The expense was not saved")));
    } finally {
      setIsSaving(false);
    }
  }, [cashShort, editing, form, isCopy, isSaving, isUploading, onOpenChange, onSaved, readOnly, requestKey, schedule, showErrors, tSafe, uploads, validate]);

  /** Closing with something typed asks first; Esc and a stray click count. */
  const requestClose = useCallback(async () => {
    if (isSaving) return;
    if (dirty || isUploading) {
      const ok = await confirm({
        title: tSafe("expenses.form.discardTitle", "Discard this expense?"),
        description: isUploading
          ? tSafe("expenses.form.discardUploading", "The receipt is still uploading, and what you typed will be lost.")
          : tSafe("expenses.form.discardDescription", "What you typed has not been saved and will be lost."),
        confirmText: tSafe("expenses.form.discard", "Discard"),
        cancelText: tSafe("expenses.form.keepEditing", "Keep editing"),
        variant: "destructive",
      });
      if (!ok) return;
    }
    onOpenChange(false);
  }, [confirm, dirty, isSaving, isUploading, onOpenChange, tSafe]);

  const errorId = (field: Field) => `${FIELD_INPUT_ID[field]}-error`;
  const fieldError = (field: Field) =>
    errors[field] ? (
      <p id={errorId(field)} className="text-xs font-medium text-destructive">
        {errors[field]}
      </p>
    ) : null;
  const required = readOnly ? null : (
    <span aria-hidden="true" className="ms-0.5 text-destructive">
      *
    </span>
  );
  const invalidProps = (field: Field) => (errors[field] ? { "aria-invalid": true, "aria-describedby": errorId(field) } : {});

  const title = readOnly
    ? tSafe("expenses.form.viewTitle", "Expense")
    : editing
      ? tSafe("expenses.form.editTitle", "Edit expense")
      : tSafe("expenses.form.createTitle", "Record expense");
  const subtitle = editing
    ? editing.createdBy
      ? tSafe("expenses.form.recordedBy", "{number} · recorded by {name}", { number: editing.number, name: editing.createdBy })
      : editing.number
    : tSafe("expenses.form.subtitle", "Costs the business pays out: rent, salaries, advertising, anything no sale or purchase already records.");

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : void requestClose())}>
      {/* A column that scrolls in the middle: the title and the Save button stay on screen at any height. */}
      <DialogContent className="flex max-h-[min(92dvh,56rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg" data-testid="expense-form-dialog">
        <DialogHeader className="shrink-0 px-4 pt-5 pb-4 pe-12 sm:px-6 sm:pt-6">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{subtitle}</DialogDescription>
        </DialogHeader>

        <form
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onKeyDown={preventEnterSubmit}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-5 sm:px-6">
            <div className="grid gap-x-3 gap-y-4 sm:grid-cols-2">
              {editing?.status === "void" ? (
                <p className="flex gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive sm:col-span-2">
                  <Ban className="mt-0.5 size-3.5 shrink-0" />
                  <span>
                    {tSafe("expenses.form.voidedNote", "Voided {date}: {reason}", {
                      date: editing.voidedAt ? new Date(editing.voidedAt).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" }) : "",
                      reason: editing.voidReason ?? "",
                    })}
                  </span>
                </p>
              ) : null}

              {/* When, and how much */}
              <div className="space-y-1.5">
                <Label htmlFor="expense-day">
                  {tSafe("expenses.fields.date", "Date")}
                  {required}
                </Label>
                <DateField
                  id="expense-day"
                  value={form.day}
                  onChange={(value) => set("day", value)}
                  // A cost cannot have been paid in the future, and the books refuse one.
                  disableAfter={today ? dayToLocalDate(today) : undefined}
                  yearPicker
                  startMonth={new Date(yearOf(today || form.day) - 10, 0, 1)}
                  invalid={Boolean(errors.day)}
                  ariaDescribedBy={errors.day ? errorId("day") : undefined}
                  disabled={busy || moneyFieldsLocked}
                />
                {fieldError("day")}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="expense-amount">
                  {tSafe("expenses.fields.amount", "Amount")}
                  {required}
                </Label>
                <div className="flex">
                  <span className="inline-flex shrink-0 items-center rounded-s-md border border-e-0 bg-muted px-2.5 text-xs font-medium text-muted-foreground">
                    {options.currency}
                  </span>
                  <NumberInput
                    id="expense-amount"
                    inputMode="decimal"
                    min={0}
                    step={scale === 0 ? 1 : Number(`0.${"0".repeat(scale - 1)}1`)}
                    placeholder={scale === 0 ? "0" : `0.${"0".repeat(scale)}`}
                    value={form.amount}
                    onValueChange={(value) => {
                      set("amount", value);
                      // A tax typed off the bill was for the old amount.
                      if (form.taxGroupId) set("taxAmount", undefined);
                    }}
                    // A number field changes under a scrolling wheel.
                    onWheel={(event) => event.currentTarget.blur()}
                    disabled={busy || moneyFieldsLocked}
                    className={cn("rounded-s-none", errors.amount && "border-destructive")}
                    {...invalidProps("amount")}
                  />
                </div>
                {fieldError("amount")}
              </div>

              {/* G13 (2026-10-26 tax review): optional — the VAT inside a bill, to reclaim as input tax. */}
              {(options.taxGroups?.length ?? 0) > 0 || form.taxAmount ? (
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="expense-tax-group">{tSafe("expenses.fields.taxInside", "Tax inside this amount (optional)")}</Label>
                  <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_10rem]">
                    <Select
                      value={form.taxGroupId || NO_TAX}
                      onValueChange={(value) => {
                        set("taxGroupId", value === NO_TAX ? "" : value);
                        set("taxAmount", undefined);
                      }}
                      disabled={busy || moneyFieldsLocked}
                    >
                      <SelectTrigger id="expense-tax-group" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NO_TAX}>{tSafe("expenses.form.noTax", "No tax to reclaim")}</SelectItem>
                        {(options.taxGroups ?? []).map((group) => (
                          <SelectItem key={group.id} value={group.id}>
                            {`${group.name} · ${group.rate}%`}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {form.taxGroupId ? (
                      <NumberInput
                        id="expense-tax-amount"
                        inputMode="decimal"
                        min={0}
                        aria-label={tSafe("expenses.fields.taxAmount", "Tax on the bill")}
                        placeholder={workedTax !== null ? String(workedTax) : ""}
                        value={form.taxAmount}
                        onValueChange={(value) => set("taxAmount", value)}
                        onWheel={(event) => event.currentTarget.blur()}
                        disabled={busy || moneyFieldsLocked}
                      />
                    ) : null}
                  </div>
                  <p className="text-muted-foreground text-xs">
                    {form.taxGroupId
                      ? tSafe(
                          "expenses.form.taxInsideHint",
                          "The tax is taken out of the amount and kept as input tax to reclaim; the category gets the rest. Type the tax on the bill if it differs.",
                        )
                      : tSafe("expenses.form.noTaxHint", "Pick the tax group when the bill carries VAT or GST you can reclaim.")}
                  </p>
                </div>
              ) : null}

              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="expense-description">
                  {tSafe("expenses.fields.description", "Description")}
                  {required}
                </Label>
                <Input
                  id="expense-description"
                  value={form.description}
                  maxLength={LIMITS.description}
                  placeholder={tSafe("expenses.form.descriptionPlaceholder", "August shop rent")}
                  onChange={(event) => set("description", event.target.value)}
                  disabled={busy}
                  className={cn(errors.description && "border-destructive")}
                  {...invalidProps("description")}
                />
                {fieldError("description")}
              </div>

              {closedNote ? (
                <p className="flex gap-2 rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground sm:col-span-2">
                  <Lock className="mt-0.5 size-3.5 shrink-0" />
                  {closedNote}
                </p>
              ) : null}

              {/* What it was, and where */}
              <div className="space-y-1.5">
                <Label htmlFor="expense-category">
                  {tSafe("expenses.fields.category", "Category")}
                  {required}
                </Label>
                {/* Searchable: a bill is filed by what it was for, and the keywords find "Salaries & wages" from "payroll". */}
                <SearchableSelect
                  id="expense-category"
                  modal
                  value={form.categoryAccountId}
                  onValueChange={(value) => set("categoryAccountId", value)}
                  options={categoryOptions}
                  placeholder={tSafe("expenses.form.categoryPlaceholder", "Choose a category")}
                  searchPlaceholder={tSafe("expenses.form.categorySearch", "Search: rent, salary, ads…")}
                  emptyText={tSafe("expenses.form.categoryNone", "No category matches")}
                  disabled={busy || moneyFieldsLocked}
                  className={cn("w-full", errors.category && "border-destructive")}
                />
                {fieldError("category")}
                {options.canAddCategory && !busy && !moneyFieldsLocked ? (
                  addingCategory ? (
                    <div className="flex gap-1.5 pt-1">
                      <Input
                        id="expense-new-category"
                        autoFocus
                        value={newCategory}
                        maxLength={LIMITS.category}
                        placeholder={tSafe("expenses.form.newCategoryPlaceholder", "Name of the category")}
                        aria-label={tSafe("expenses.form.newCategoryName", "Name of the new category")}
                        onChange={(event) => setNewCategory(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                            event.preventDefault();
                            void addCategory();
                          }
                        }}
                        className="h-8 min-w-0 flex-1 text-sm"
                        disabled={isAddingCategory}
                      />
                      <Button type="button" size="sm" className="h-8" onClick={() => void addCategory()} disabled={isAddingCategory || !newCategory.trim()}>
                        {isAddingCategory ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : tSafe("expenses.form.addCategory", "Add")}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8 shrink-0"
                        aria-label={tSafe("expenses.form.cancelCategory", "Do not add a category")}
                        onClick={() => {
                          setAddingCategory(false);
                          setNewCategory("");
                        }}
                        disabled={isAddingCategory}
                      >
                        <X className="size-4" />
                      </Button>
                    </div>
                  ) : (
                    <Button type="button" variant="link" size="sm" onClick={() => setAddingCategory(true)}>
                      <Plus className="size-3.5" />
                      {tSafe("expenses.form.newCategory", "New category")}
                    </Button>
                  )
                ) : null}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="expense-branch">
                  {tSafe("expenses.fields.branch", "Branch")}
                  {options.headOffice ? null : required}
                </Label>
                <Select value={form.locationId} onValueChange={(value) => set("locationId", value)} disabled={busy || moneyFieldsLocked}>
                  <SelectTrigger id="expense-branch" className={cn("w-full", errors.locationId && "border-destructive")} {...invalidProps("locationId")}>
                    <SelectValue placeholder={tSafe("expenses.form.branchPlaceholder", "Choose a branch")} />
                  </SelectTrigger>
                  <SelectContent>
                    {options.headOffice || form.locationId === HEAD_OFFICE ? (
                      <SelectItem value={HEAD_OFFICE}>{tSafe("expenses.headOffice", "Head office (the whole business)")}</SelectItem>
                    ) : null}
                    {branchOptions.map((branch) => (
                      <SelectItem key={branch.value} value={branch.value}>
                        {branch.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {fieldError("locationId")}
              </div>

              {/* How it was paid, and to whom */}
              <div className="space-y-1.5">
                <Label htmlFor="expense-paid-from">{tSafe("expenses.fields.paidFrom", "Paid from")}</Label>
                {settlement ? (
                  <div id="expense-paid-from" className="flex min-h-9 items-center rounded-md border bg-muted/40 px-3 py-1.5 text-sm text-muted-foreground">
                    {tSafe("expenses.paidOnFrom", "{account} · paid {date}", {
                      account: accountLabel(accountOf(settlement.account)),
                      date: formatDay(settlement.paidDay, locale),
                    })}
                  </div>
                ) : (
                  <Select value={form.paidFrom} onValueChange={(value) => set("paidFrom", value)} disabled={busy || moneyLocked}>
                    <SelectTrigger id="expense-paid-from" className="w-full" {...invalidProps("paidFrom")}>
                      <SelectValue placeholder={tSafe("expenses.form.paidFromPlaceholder", "Choose an account")} />
                    </SelectTrigger>
                    <SelectContent>
                      {accountOptions.map((account) => (
                        <SelectItem key={account.value} value={account.value}>
                          {account.label}
                        </SelectItem>
                      ))}
                      <SelectItem value={UNPAID} className="text-status-warning-ink">
                        {tSafe("expenses.notPaidYet", "Not paid yet")}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                )}
                {fieldError("paidFrom")}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="expense-payee">{tSafe("expenses.fields.payee", "Paid to")}</Label>
                <Input
                  id="expense-payee"
                  value={form.payee}
                  maxLength={LIMITS.payee}
                  placeholder={tSafe("expenses.form.payeePlaceholder", "Landlord, electricity company…")}
                  onChange={(event) => set("payee", event.target.value)}
                  disabled={busy}
                  {...invalidProps("payee")}
                />
                {fieldError("payee")}
              </div>
              {readOnly ? null : moneyLocked ? (
                // Gap 1: why the money fields are off for someone who records but does not reverse.
                <p className="flex gap-2 rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground sm:col-span-2" data-testid="expense-money-locked">
                  <Lock className="mt-0.5 size-3.5 shrink-0" />
                  {tSafe(
                    "expenses.form.reverseLockedNote",
                    "Its date, amount, category, branch and how it was paid are in the books. Changing them undoes that entry, which only someone who can reverse entries (an accountant) may do. You can still change the description, payee, reference, receipt and note.",
                  )}
                </p>
              ) : settlement ? (
                <p className="flex gap-2 rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground sm:col-span-2">
                  <Lock className="mt-0.5 size-3.5 shrink-0" />
                  {tSafe(
                    "expenses.form.paidLockedNote",
                    "This bill is marked paid. To change its date, amount, category, branch or how it was paid, mark it as not paid first from the list.",
                  )}
                </p>
              ) : form.paidFrom === UNPAID ? (
                <p className="flex gap-2 rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground sm:col-span-2">
                  <Info className="mt-0.5 size-3.5 shrink-0" />
                  {tSafe(
                    "expenses.form.unpaidNote",
                    "Recorded as owed. When you pay it, use “Mark as paid” in the list, so the payment is dated the day the money left.",
                  )}
                </p>
              ) : null}

              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="expense-reference">{tSafe("expenses.fields.reference", "Invoice or reference number")}</Label>
                <Input
                  id="expense-reference"
                  value={form.reference}
                  maxLength={LIMITS.reference}
                  onChange={(event) => set("reference", event.target.value)}
                  disabled={busy}
                  {...invalidProps("reference")}
                />
                {fieldError("reference")}
              </div>

              {/* The receipt is the evidence behind the number. Kept private: it is an invoice, a salary slip or a bank transfer. */}
              <div className="space-y-1.5 sm:col-span-2">
                {readOnly && !form.receipt ? (
                  <>
                    <Label className="text-muted-foreground">{tSafe("expenses.fields.receipt", "Receipt")}</Label>
                    <p className="text-sm text-muted-foreground">{tSafe("expenses.form.noReceipt", "No receipt attached")}</p>
                  </>
                ) : (
                  <FileUploadField
                    id="expense-receipt"
                    label={tSafe("expenses.fields.receipt", "Receipt")}
                    hint={readOnly ? undefined : tSafe("expenses.form.receiptHint", "Optional, but it is the evidence behind the number.")}
                    value={form.receipt}
                    onChange={(value) => set("receipt", value)}
                    accept={EXPENSE_RECEIPT_ACCEPT}
                    maxSizeMb={EXPENSE_RECEIPT_MAX_SIZE_MB}
                    upload={uploadReceipt}
                    viewUrl={receiptViewUrl}
                    onUploadingChange={setIsUploading}
                    disabled={isSaving}
                    readOnly={readOnly}
                    readOnlyHint={tSafe("expenses.form.receiptAttached", "Attached")}
                    invalid={Boolean(errors.receipt)}
                  />
                )}
                {fieldError("receipt")}
              </div>

              {/* Rent, salaries and hosting arrive on a schedule, and re-typing them every month is how costs quietly stop being recorded. */}
              {isCopy ? (
                <p className="flex gap-2 rounded-md border px-3 py-2.5 text-xs text-muted-foreground sm:col-span-2">
                  <CalendarClock className="mt-0.5 size-3.5 shrink-0" />
                  {tSafe("expenses.form.generatedCopyNote", "Created automatically by a repeating expense. To change the schedule, edit the original.")}
                </p>
              ) : readOnly && !form.repeats ? null : (
                <div className="space-y-3 rounded-md border p-3 sm:col-span-2">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <Label htmlFor="expense-repeats">{tSafe("expenses.form.repeats", "Repeats")}</Label>
                      <p className="text-xs text-muted-foreground">
                        {tSafe("expenses.form.repeatsHint", "Record this again automatically, dated when it falls due.")}
                      </p>
                    </div>
                    <Switch id="expense-repeats" checked={form.repeats} onCheckedChange={(checked) => set("repeats", checked)} disabled={busy} />
                  </div>
                  {form.repeats ? (
                    <>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <Label htmlFor="expense-interval">{tSafe("expenses.form.every", "How often")}</Label>
                          <Select value={form.interval} onValueChange={(value) => set("interval", value as RecurringInterval)} disabled={busy}>
                            <SelectTrigger id="expense-interval" className="w-full">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {INTERVALS.map((interval) => (
                                <SelectItem key={interval} value={interval}>
                                  {intervalLabel(interval)}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor="expense-ends">{tSafe("expenses.form.endsOn", "Last copy")}</Label>
                          <div className="flex gap-1">
                            <DateField
                              id="expense-ends"
                              value={form.endsDay}
                              onChange={(value) => set("endsDay", value)}
                              placeholder={tSafe("expenses.form.noEnd", "No end date")}
                              disableBefore={form.day ? dayToLocalDate(form.day) : undefined}
                              yearPicker
                              startMonth={form.day ? dayToLocalDate(form.day) : undefined}
                              // A contract's last month can be years out.
                              endMonth={new Date(yearOf(today || form.day) + 10, 11, 31)}
                              invalid={Boolean(errors.endsDay)}
                              ariaDescribedBy={errors.endsDay ? errorId("endsDay") : undefined}
                              disabled={busy}
                            />
                            {form.endsDay && !busy ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="shrink-0"
                                aria-label={tSafe("expenses.form.clearEnd", "Remove the end date")}
                                onClick={() => set("endsDay", "")}
                              >
                                <X className="size-4" />
                              </Button>
                            ) : null}
                          </div>
                          {fieldError("endsDay")}
                        </div>
                      </div>

                      {/* Gap 2: a copy is a bill owed unless the person says each one is paid from this account. */}
                      {form.paidFrom === UNPAID ? (
                        <p className="flex gap-2 text-xs text-muted-foreground">
                          <Info className="mt-0.5 size-3.5 shrink-0" />
                          {tSafe("expenses.form.copiesOwed", "Each copy is recorded as not paid yet. Mark it paid when the money leaves.")}
                        </p>
                      ) : (
                        <div className="space-y-1">
                          <label className="flex cursor-pointer items-start gap-2 text-sm">
                            <Checkbox
                              id="expense-auto-pay"
                              className="mt-0.5"
                              checked={form.autoPay}
                              onCheckedChange={(checked) => set("autoPay", checked === true)}
                              disabled={busy}
                            />
                            <span>
                              {tSafe("expenses.form.autoPay", "Mark each copy paid from {account}", {
                                account: accountOptions.find((option) => option.value === form.paidFrom)?.label ?? "",
                              })}
                            </span>
                          </label>
                          <p className="ps-6 text-xs text-muted-foreground">
                            {form.autoPay
                              ? tSafe(
                                  "expenses.form.autoPayOnHint",
                                  "Paid automatically when the books say the account can cover it. If it cannot, the copy is recorded as not paid yet and you are told.",
                                )
                              : tSafe("expenses.form.autoPayOffHint", "Off: each copy is recorded as not paid yet, so the payment is dated the day the money really leaves.")}
                          </p>
                        </div>
                      )}

                      {!readOnly && schedule && schedule.turningOn && schedule.owed.length > 0 ? (
                        <label className="flex cursor-pointer items-start gap-2 rounded-md bg-status-warning-soft px-3 py-2 text-xs text-status-warning-ink">
                          <Checkbox className="mt-0.5" checked={form.backfill} onCheckedChange={(checked) => set("backfill", checked === true)} disabled={busy} />
                          <span>
                            {tSafe(
                              "expenses.form.backfillPrompt",
                              "Also record the {count, plural, one {# copy} other {# copies}} already due ({first} – {last})",
                              {
                                count: schedule.owed.length,
                                first: formatDay(schedule.owed[0]!, locale),
                                last: formatDay(schedule.owed[schedule.owed.length - 1]!, locale),
                              },
                            )}
                            {form.backfill && schedule.owed.length > COPIES_PER_RUN ? (
                              <span className="mt-0.5 block text-status-warning-ink/80">
                                {tSafe("expenses.form.backfillPace", "The daily job adds {count} at a time, so this takes a few days.", { count: COPIES_PER_RUN })}
                              </span>
                            ) : null}
                          </span>
                        </label>
                      ) : null}

                      {schedule && !readOnly ? (
                        <p className="flex gap-2 text-xs text-muted-foreground">
                          <CalendarClock className="mt-0.5 size-3.5 shrink-0" />
                          <span>
                            {schedule.ended
                              ? tSafe("expenses.form.scheduleEnded", "No more copies: the end date has passed.")
                              : tSafe("expenses.form.nextCopy", "Next copy: {date}.", { date: formatDay(schedule.next, locale) })}
                            {wasRepeating ? ` ${tSafe("expenses.form.futureCopiesOnly", "Changes apply to copies made from now on; earlier ones stay as they are.")}` : null}
                          </span>
                        </p>
                      ) : null}
                    </>
                  ) : null}
                </div>
              )}

              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="expense-note">{tSafe("expenses.fields.note", "Note")}</Label>
                <Textarea
                  id="expense-note"
                  rows={2}
                  maxLength={LIMITS.note}
                  value={form.note}
                  onChange={(event) => set("note", event.target.value)}
                  disabled={busy}
                  {...invalidProps("note")}
                />
                {fieldError("note")}
              </div>
            </div>
          </div>

          <DialogFooter className="shrink-0 flex-col gap-2 border-t px-4 py-4 sm:flex-row sm:items-center sm:px-6">
            {formError ? (
              <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive sm:me-auto sm:max-w-[60%]">
                <span>{formError}</span>
                {conflict ? (
                  <Button type="button" variant="secondary" size="sm" onClick={onReload}>
                    {tSafe("expenses.reload", "Reload")}
                  </Button>
                ) : null}
              </div>
            ) : null}
            {readOnly ? (
              <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
                {tSafe("expenses.close", "Close")}
              </Button>
            ) : (
              <>
                <Button type="button" variant="secondary" onClick={() => void requestClose()} disabled={isSaving}>
                  {tSafe("expenses.cancel", "Cancel")}
                </Button>
                <Button type="submit" disabled={isSaving || isUploading || (Boolean(editing) && !dirty)}>
                  {isSaving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
                  {isUploading
                    ? tSafe("expenses.form.waitingForReceipt", "Uploading receipt…")
                    : isSaving
                      ? tSafe("expenses.form.saving", "Saving…")
                      : editing
                        ? tSafe("expenses.form.save", "Save changes")
                        : tSafe("expenses.form.createTitle", "Record expense")}
                </Button>
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
