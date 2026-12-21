"use client";

import type { Settings } from "./types";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "@/components/ui/toast-notification";
import {
  useAppSettings as useAppSettingsStore,
  type PresetColor,
} from "@/stores/app-settings";
import { useCurrencyStore } from "@/providers/currency-provider";
import { useAppSettings as usePublicAppSettings } from "@/providers/app-settings-provider";
import { getSectionIdFromPath, setNestedValue, withCredentialCleared } from "./utils";
import { isPlainObject } from "@/lib/utils";
import {
  DEFAULT_CURRENCY,
  DEFAULT_LANGUAGE,
  DEFAULT_STORE_NAME,
} from "@/config/branding.config";
import { apiClient, ApiClientError, describeApiError } from "@/lib/api/client";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { changedKeys, getEffectiveDirtySections, keepUnsavedEdits } from "./dirty-sections";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { SETTINGS_SECTION_KEYS } from "@/lib/settings/section-registry";

const DEFAULT_GENERAL_SETTINGS: Settings["general"] = {
  storeName: DEFAULT_STORE_NAME,
  storeEmail: "store@example.com",
  defaultLanguage: DEFAULT_LANGUAGE,
  defaultCurrency: DEFAULT_CURRENCY,
  supportedLanguages: [DEFAULT_LANGUAGE],
};

function normalizeStringArray(value: unknown, fallback: string[]) {
  if (!Array.isArray(value)) return fallback;
  const normalized = value.filter((item): item is string => typeof item === "string");
  return normalized.length ? normalized : fallback;
}

function normalizeSettingsPayload(value: unknown): Settings | null {
  if (!isPlainObject(value)) return null;

  const normalized: Record<string, unknown> = { ...value };
  // Every section the registry knows is an object on the wire.
  for (const section of SETTINGS_SECTION_KEYS) {
    if (!isPlainObject(normalized[section])) {
      normalized[section] = {};
    }
  }

  const general = normalized.general as Record<string, unknown>;
  normalized.general = {
    ...DEFAULT_GENERAL_SETTINGS,
    ...general,
    supportedLanguages: normalizeStringArray(
      general.supportedLanguages,
      DEFAULT_GENERAL_SETTINGS.supportedLanguages,
    ),
  };

  return normalized as unknown as Settings;
}

/** What a test text came to: Twilio took it (`to` is the number as read), or why not. */
export type SmsTestResult = { ok: boolean; message: string; to?: string };

/**
 * What a test email came to: the server sent it (and the settings now count as
 * tested, at `verifiedAt`), or the reason it did not.
 */
export type EmailTestResult = { ok: boolean; message: string; verifiedAt?: string };

/** What a save request writes: each key it sends, under its section. */
function writtenPaths(section: string, data: unknown): string[] {
  return isPlainObject(data)
    ? Object.keys(data).map((key) => `${section}.${key}`)
    : [section];
}

/**
 * General's fields by the label key the page shows them under, for the
 * conflict dialog. Other sections' keys are named as they are: their label
 * keys are not all plain strings (some are namespaces).
 */
const GENERAL_FIELD_LABELS: Readonly<Record<string, string>> = {
  storeName: "storeName",
  storeEmail: "storeEmail",
  storePhone: "phone",
  storeDescription: "storeDescription",
  storeAddress: "address",
  defaultLanguage: "defaultLanguage",
  defaultCurrency: "defaultCurrency",
  supportedLanguages: "supportedLanguages",
  timezone: "timezone",
  fiscalYearStart: "fiscalYearStartMonth",
  pricesIncludeTax: "pricesIncludeTax",
};

/** The sections the branding page saves: a save of one of them settles its "changed elsewhere" note, no other page's save does. */
const BRANDING_SECTIONS: ReadonlySet<string> = new Set(["appearance", "general"]);

/** A refused save's reason for each field, by dot-path ("general.storeEmail"). */
export type SettingsFieldErrors = Readonly<Record<string, string>>;

const NO_FIELD_ERRORS: SettingsFieldErrors = {};

/**
 * The field messages of a refused save, by dot-path. A validator names a
 * field bare ("storeEmail") or under its section ("storage.maxFileSizeMB"); a
 * bare name belongs to the section whose payload sent it.
 */
function fieldErrorsOf(error: unknown, sent: Record<string, unknown>): SettingsFieldErrors {
  if (!(error instanceof ApiClientError) || !error.errors) return NO_FIELD_ERRORS;
  const sections = Object.keys(sent);
  const out: Record<string, string> = {};
  for (const [key, messages] of Object.entries(error.errors)) {
    const message = Array.isArray(messages) ? messages[0] : undefined;
    if (key === "_error" || typeof message !== "string" || !message.trim()) continue;
    if (sections.some((section) => key.startsWith(`${section}.`))) {
      out[key] = message;
      continue;
    }
    const owner =
      sections.find((section) => {
        const payload = sent[section];
        return isPlainObject(payload) && Object.prototype.hasOwnProperty.call(payload, key);
      }) ?? (sections.length === 1 ? sections[0] : undefined);
    if (owner) out[`${owner}.${key}`] = message;
  }
  return out;
}

/** `errors` without the ones at, under or above `path`. The same object when none go. */
function withoutFieldErrors(errors: SettingsFieldErrors, path: string): SettingsFieldErrors {
  const kept = Object.entries(errors).filter(
    ([key]) => key !== path && !key.startsWith(`${path}.`) && !path.startsWith(`${key}.`),
  );
  return kept.length === Object.keys(errors).length ? errors : Object.fromEntries(kept);
}

/**
 * The saved brand colours, into the store that paints them, so the saver sees
 * the new brand without a reload. Only the brand: the dashboard preferences in
 * that store are the viewer's own and never come from the settings.
 */
function applySavedBrand(appearance: Settings["appearance"]) {
  useAppSettingsStore.getState().hydrateFromDb({
    presetColor: appearance.presetColor as PresetColor | undefined,
    primaryColor: appearance.primaryColor,
    secondaryColor: appearance.secondaryColor,
    accentColor: appearance.accentColor,
    chartColor4: appearance.chartColor4,
    chartColor5: appearance.chartColor5,
    chartColor6: appearance.chartColor6,
    actionColor: appearance.actionColor,
    actionColorDark: appearance.actionColorDark,
    brandColorDark: appearance.brandColorDark,
  });
}

/**
 * The settings pages' one draft: load, edit by dot-path, save a section (or
 * several), test the mail server and Twilio, and keep every unsaved edit a
 * save did not write. `SettingsProvider` holds one of these for the whole
 * settings layout.
 */
export function useSettings(initialData?: unknown) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const { confirm } = useConfirmation();
  const { refreshSettings } = usePublicAppSettings();
  // Server-seeded settings (from the settings layout) let us skip the
  // on-mount client fetch and its skeleton flash entirely. Normalized once so
  // the initial render already has real data.
  const seededSettings = useMemo(
    () => normalizeSettingsPayload(initialData),
    // initialData is a stable server prop for the life of the layout; seeding
    // once is intentional (refetch() handles refreshes).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const [settings, setSettings] = useState<Settings | null>(seededSettings);
  const [initialSettings, setInitialSettings] = useState<Settings | null>(
    seededSettings,
  );
  const [isLoading, setIsLoading] = useState(!seededSettings);
  const [isSaving, setIsSaving] = useState(false);
  const [isTestingEmail, setIsTestingEmail] = useState(false);
  const [isTestingSms, setIsTestingSms] = useState(false);
  const [testSmsTo, setTestSmsTo] = useState("");
  // The pages an edit has touched, each compared with the saved copy below. A
  // save leaves them be: what it wrote compares clean, and a page it did not
  // write keeps its edits (keepUnsavedEdits).
  const [dirtySectionHints, setDirtySectionHints] = useState<Set<string>>(
    () => new Set(),
  );
  // Unsaved edits held outside the settings document, by the settings section
  // of the panel holding them (useReportUnsavedPanel).
  const [unsavedPanels, setUnsavedPanels] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // The last save met a newer copy of its sections and merged this form's edits onto it (`conflict: "merge"`): when, and
  // which values both sides had changed (this form's kept). Cleared by a save of a section the branding page writes (the page that
  // raises it), a discard or a reload.
  const [elsewhere, setElsewhere] = useState<{ at: number; paths: readonly string[] } | null>(null);
  // Why the last save was refused, field by field; a field's message goes
  // when it is edited or its section saves.
  const [fieldErrors, setFieldErrors] = useState<SettingsFieldErrors>(NO_FIELD_ERRORS);
  const clearFieldError = (path: string) =>
    setFieldErrors((prev) => withoutFieldErrors(prev, path));
  const setPanelUnsaved = useCallback((sectionId: string, unsaved: boolean) => {
    setUnsavedPanels((prev) => {
      if (prev.has(sectionId) === unsaved) return prev;
      const next = new Set(prev);
      if (unsaved) next.add(sectionId);
      else next.delete(sectionId);
      return next;
    });
  }, []);
  const dirtySections = useMemo(
    () => getEffectiveDirtySections(settings, initialSettings, dirtySectionHints),
    [settings, initialSettings, dirtySectionHints],
  );
  const isDemoMode = Boolean(settings?._meta?.demoMode?.enabled);
  const demoModeMessage =
    settings?._meta?.demoMode?.message ||
    tSafe("admin.settings.demoModeMessage",
      "Demo mode is enabled. Settings changes are disabled on this demo.",
    );

  const notifyDemoMode = () => {
    toast.error(demoModeMessage);
  };

  /**
   * Loads the settings afresh, dropping every unsaved edit. `keepEdits` keeps
   * them instead (keepUnsavedEdits), apart from those under `serverWins`:
   * after a conflict, only the page that clashed takes what the server holds.
   */
  const fetchSettings = async (keepEdits?: { serverWins: readonly string[] }) => {
    try {
      setIsLoading(true);
      const res = await fetch("/api/settings", { method: "GET", cache: "no-store" });
      const json = (await res.json()) as unknown;
      const data = isPlainObject(json) ? json : {};
      if (data.success === true && "data" in data) {
        const loaded = normalizeSettingsPayload(data.data);
        if (!loaded) {
          toast.error(tSafe("admin.settings.toasts.loadFailed", "Failed to load settings"));
          setSettings(null);
          setInitialSettings(null);
          return;
        }
        setSettings((draft) =>
          keepEdits && draft && initialSettings
            ? keepUnsavedEdits(loaded, draft, initialSettings, keepEdits.serverWins)
            : loaded,
        );
        setInitialSettings(loaded);
        if (!keepEdits) {
          setDirtySectionHints(new Set());
          setElsewhere(null);
        }
      } else {
        toast.error(tSafe("admin.settings.toasts.loadFailed", "Failed to load settings"));
        setSettings(null);
        setInitialSettings(null);
        setDirtySectionHints(new Set());
      }
    } catch {
      toast.error(tSafe("admin.settings.toasts.loadFailed", "Failed to load settings"));
      setSettings(null);
      setInitialSettings(null);
      setDirtySectionHints(new Set());
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    // Already hydrated from the server-rendered layout — no client fetch needed.
    if (seededSettings) return;
    const timer = window.setTimeout(() => {
      void fetchSettings();
    }, 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const markSectionDirty = (sectionId: string) => {
    if (isDemoMode) {
      notifyDemoMode();
      return;
    }
    setDirtySectionHints((prev) => {
      const next = new Set(prev);
      next.add(sectionId);
      return next;
    });
  };

  const updateNestedField = (path: string, value: unknown) => {
    if (isDemoMode) {
      notifyDemoMode();
      return;
    }
    const sectionId = getSectionIdFromPath(path);
    if (sectionId) markSectionDirty(String(sectionId));
    clearFieldError(path);
    setSettings((prev) => {
      if (!prev) return prev;
      const next = setNestedValue(
        prev as unknown as Record<string, unknown>,
        path,
        value,
      ) as unknown as Settings;
      return value === null ? withCredentialCleared(next, path) : next;
    });
  };

  const updateFieldInSection = (section: string, path: string, value: unknown) => {
    if (isDemoMode) {
      notifyDemoMode();
      return;
    }
    const resolvedPath = path.includes(".") ? path : `${section}.${path}`;
    markSectionDirty(section);
    clearFieldError(resolvedPath);
    setSettings((prev) => {
      if (!prev) return prev;
      const next = setNestedValue(
        prev as unknown as Record<string, unknown>,
        resolvedPath,
        value,
      ) as unknown as Settings;
      return value === null ? withCredentialCleared(next, resolvedPath) : next;
    });
  };

  /** The fingerprints the form loaded for these API sections, if it has them. */
  const expectedVersionsFor = (apiSections: string[]) => {
    const versions = settings?._meta?.sectionVersions;
    if (!versions) return undefined;
    const picked: Record<string, string> = {};
    for (const apiSection of apiSections) {
      const version = versions[apiSection];
      if (typeof version === "string") picked[apiSection] = version;
    }
    return Object.keys(picked).length > 0 ? picked : undefined;
  };

  /**
   * What a refused save says: the server's reason, not its "Validation
   * failed: defaultCurrency" summary, which named the field and hid why.
   * A request that never reached the server keeps the plain message.
   */
  const saveFailedMessage = (error: unknown) => {
    const fallback = tSafe("admin.settings.toasts.saveFailed", "Failed to save settings");
    return error instanceof ApiClientError ? describeApiError(error, fallback) : fallback;
  };

  const isSettingsConflict = (error: unknown): error is ApiClientError =>
    error instanceof ApiClientError &&
    error.status === 409 &&
    error.code === "SETTINGS_CONFLICT";

  /**
   * What the server's copy now holds differently, in the sections a refused
   * save wrote, named as their pages label them: "Save anyway" would undo
   * exactly these. Empty when the copy cannot be read; the dialog then says
   * only that something changed.
   */
  const changedElsewhere = async (written: readonly string[]): Promise<string[]> => {
    if (!initialSettings) return [];
    try {
      const res = await fetch("/api/settings", { method: "GET", cache: "no-store" });
      const json = (await res.json()) as unknown;
      const fresh =
        isPlainObject(json) && json.success === true ? normalizeSettingsPayload(json.data) : null;
      if (!fresh) return [];
      const sections = [...new Set(written.map((path) => path.split(".")[0]!))];
      return sections.flatMap((section) =>
        changedKeys(section, initialSettings, fresh).map((key) => {
          const label = section === "general" ? GENERAL_FIELD_LABELS[key] : undefined;
          return label ? tSafe(`admin.settings.general.${label}`, key) : key;
        }),
      );
    } catch {
      return [];
    }
  };

  /**
   * Someone else saved this section first. Ask whether to overwrite their
   * version or reload; resolves true when the user chose to overwrite. A
   * reload replaces only what the refused request sent (`written`); edits
   * on other pages stay.
   */
  const resolveConflict = async (error: ApiClientError, written: readonly string[]) => {
    const changed = await changedElsewhere(written);
    const reason =
      error.message ||
      tSafe("admin.settings.conflict.description",
        "These settings were changed by someone else since you opened them. Reload to see the latest, or save again to overwrite.",
      );
    const overwrite = await confirm({
      type: "warning",
      title: tSafe("admin.settings.conflict.title", "Settings changed elsewhere"),
      description: changed.length
        ? `${reason} ${tSafe("admin.settings.conflict.changedFields", "Changed there: {fields}.", { fields: changed.join(", ") })}`
        : reason,
      confirmText: tSafe("admin.settings.conflict.overwrite", "Save anyway"),
      cancelText: tSafe("admin.settings.conflict.reload", "Reload"),
    });
    if (!overwrite) await fetchSettings({ serverWins: written });
    return overwrite;
  };

  /**
   * Someone else saved these sections first, and the page asked for its edits to be kept (`conflict: "merge"`): every edit
   * made here stays on top of their copy, and a value only they changed takes theirs. Nothing is saved; the page says what
   * happened (`elsewhere`) and the next save names their version. A value both sides changed keeps this form's.
   */
  const mergeAfterConflict = async (written: readonly string[]): Promise<void> => {
    if (!initialSettings || !settings) return;
    let fresh: Settings | null = null;
    try {
      const res = await fetch("/api/settings", { method: "GET", cache: "no-store" });
      const json = (await res.json()) as unknown;
      fresh = isPlainObject(json) && json.success === true ? normalizeSettingsPayload(json.data) : null;
    } catch {
      // A dropped connection or an error page: nothing was merged, and the edits stay where they are.
    }
    if (!fresh) {
      toast.error(tSafe("admin.settings.toasts.loadFailed", "Failed to load settings"));
      return;
    }
    const newer = fresh;
    const sections = [...new Set(written.map((path) => path.split(".")[0]!))];
    // Which values both sides changed, for the page to name (from the form as it was when Save was pressed).
    const both = sections.flatMap((section) => {
      const mine = new Set(changedKeys(section, initialSettings, settings));
      const theirs = new Set(changedKeys(section, initialSettings, newer));
      return changedKeys(section, settings, newer)
        .filter((key) => mine.has(key) && theirs.has(key))
        .map((key) => `${section}.${key}`);
    });
    // The merge is made on the form as it is now, so a field edited while the save and this read were in flight is kept.
    setSettings((draft) => {
      if (!draft) return newer;
      const merged = keepUnsavedEdits(newer, draft, initialSettings, []);
      // The merge keeps the versions the edits were made against; the next save has to name the ones just read.
      if (merged._meta && newer._meta?.sectionVersions) {
        const versions = { ...merged._meta.sectionVersions };
        for (const section of sections) {
          const version = newer._meta.sectionVersions[section];
          if (typeof version === "string") versions[section] = version;
        }
        merged._meta = { ...merged._meta, sectionVersions: versions };
      }
      return merged;
    });
    setInitialSettings(newer);
    setElsewhere({ at: Date.now(), paths: both });
  };

  /** After a save: the stores that paint the brand and the currency follow it. */
  const applySaved = async (next: Settings, sections: readonly string[]) => {
    if (sections.includes("appearance") && next.appearance) {
      applySavedBrand(next.appearance);
    }
    if (sections.includes("general") && next.general) {
      const newCurrency = next.general.defaultCurrency || DEFAULT_CURRENCY;
      const currentCurrency = useCurrencyStore.getState().currency.code;
      if (newCurrency.toUpperCase() !== currentCurrency.toUpperCase()) {
        useCurrencyStore.getState().setCurrency(newCurrency);
      }
    }
    // Every section: the public payload carries the name, logo, languages,
    // colours and maintenance values the shell reads through
    // `AppSettingsProvider`. One cached GET.
    await refreshSettings();
  };

  const saveSection = async (
    section: string,
    data: unknown,
    options: { force?: boolean; conflict?: "ask" | "merge" } = {},
  ): Promise<boolean> => {
    if (isDemoMode) {
      notifyDemoMode();
      return false;
    }
    const written = writtenPaths(section, data);
    try {
      setIsSaving(true);
      // The payload is sent as the caller built it: the API is the single
      // authority on which keys a section accepts, and drops unknown ones.
      const saved = await apiClient.put<unknown>("/api/settings", {
        section,
        data,
        // The fingerprints this form loaded; the API answers 409 when the
        // section moved in between. `force` is the dialog's "save anyway".
        ...(options.force
          ? { force: true }
          : { expectedVersions: expectedVersionsFor([section]) }),
      });
      const nextSettings = normalizeSettingsPayload(saved);
      if (!nextSettings) {
        toast.error(tSafe("admin.settings.toasts.saveFailed", "Failed to save settings"));
        return false;
      }
      setSettings((draft) =>
        draft && initialSettings
          ? keepUnsavedEdits(nextSettings, draft, initialSettings, written)
          : nextSettings,
      );
      setInitialSettings(nextSettings);
      if (BRANDING_SECTIONS.has(section)) setElsewhere(null);
      clearFieldError(section);
      await applySaved(nextSettings, [section]);
      toast.success(tSafe("admin.settings.toasts.saved", "Settings saved"));
      return true;
    } catch (error) {
      if (isSettingsConflict(error)) {
        setIsSaving(false);
        if (options.conflict === "merge") {
          await mergeAfterConflict(written);
          return false;
        }
        const overwrite = await resolveConflict(error, written);
        return overwrite ? saveSection(section, data, { force: true }) : false;
      }
      setFieldErrors(fieldErrorsOf(error, { [section]: data }));
      toast.error(saveFailedMessage(error));
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  const saveSections = async (
    data: Record<string, unknown>,
    options: { force?: boolean; conflict?: "ask" | "merge" } = {},
  ): Promise<boolean> => {
    if (isDemoMode) {
      notifyDemoMode();
      return false;
    }
    const written = Object.entries(data).flatMap(([section, payload]) =>
      writtenPaths(section, payload),
    );
    try {
      setIsSaving(true);
      const saved = await apiClient.put<unknown>("/api/settings", {
        data,
        ...(options.force
          ? { force: true }
          : { expectedVersions: expectedVersionsFor(Object.keys(data)) }),
      });
      const nextSettings = normalizeSettingsPayload(saved);
      if (!nextSettings) {
        toast.error(tSafe("admin.settings.toasts.saveFailed", "Failed to save settings"));
        return false;
      }
      setSettings((draft) =>
        draft && initialSettings
          ? keepUnsavedEdits(nextSettings, draft, initialSettings, written)
          : nextSettings,
      );
      setInitialSettings(nextSettings);
      if (Object.keys(data).some((section) => BRANDING_SECTIONS.has(section))) setElsewhere(null);
      for (const section of Object.keys(data)) clearFieldError(section);
      await applySaved(nextSettings, Object.keys(data));
      toast.success(tSafe("admin.settings.toasts.saved", "Settings saved"));
      return true;
    } catch (error) {
      if (isSettingsConflict(error)) {
        setIsSaving(false);
        if (options.conflict === "merge") {
          await mergeAfterConflict(written);
          return false;
        }
        const overwrite = await resolveConflict(error, written);
        return overwrite ? saveSections(data, { force: true }) : false;
      }
      setFieldErrors(fieldErrorsOf(error, data));
      toast.error(saveFailedMessage(error));
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  /**
   * Sends one test email to `to` through the saved SMTP settings, like the
   * SMS test: the password never comes back to the browser, so an unsaved
   * host or login would be tested against the old one and a pass would vouch
   * for the wrong server.
   *
   * Answers with the outcome rather than a toast: the Email page shows it on
   * the Mail server card, where the mail server's reason ("535 … not
   * accepted") stays readable.
   */
  const testSmtp = async (to: string): Promise<EmailTestResult | undefined> => {
    if (isDemoMode) {
      notifyDemoMode();
      return undefined;
    }
    if (dirtySections.has("email")) {
      return {
        ok: false,
        message: tSafe("admin.settings.toasts.saveEmailFirst",
          "Save the email settings before sending a test email",
        ),
      };
    }
    try {
      setIsTestingEmail(true);
      const result = await apiClient.request<{ verifiedAt?: string } | undefined>(
        "POST",
        "/api/settings/test-email",
        { testEmail: to },
      );
      return {
        ok: true,
        message: result.message || "",
        verifiedAt: result.data?.verifiedAt,
      };
    } catch (error) {
      return {
        ok: false,
        message:
          error instanceof Error && error.message
            ? error.message
            : tSafe("admin.settings.email.test.error", "Failed to send test email"),
      };
    } finally {
      setIsTestingEmail(false);
    }
  };

  /**
   * Send one real text through the saved Twilio settings. Gated on a saved
   * section: the credentials never come back to the browser, so an unsaved
   * edit would be tested against the old ones.
   *
   * Answers with the outcome rather than a toast: the SMS page shows it under
   * the field, where Twilio's reason (a trial account, a blocked country) stays
   * readable instead of fading out.
   */
  const testSms = async (): Promise<SmsTestResult | undefined> => {
    if (isDemoMode) {
      notifyDemoMode();
      return undefined;
    }
    if (dirtySections.has("sms")) {
      return {
        ok: false,
        message: tSafe("admin.settings.toasts.saveSmsFirst",
          "Save the SMS settings before sending a test message",
        ),
      };
    }
    try {
      setIsTestingSms(true);
      const result = await apiClient.request<{ to?: string } | undefined>(
        "POST",
        "/api/settings/test-sms",
        { to: testSmsTo },
      );
      return { ok: true, message: result.message || "", to: result.data?.to };
    } catch (error) {
      return {
        ok: false,
        message:
          error instanceof Error && error.message
            ? error.message
            : tSafe("admin.settings.sms.testFailed", "Failed to send test SMS"),
      };
    } finally {
      setIsTestingSms(false);
    }
  };

  const hasUnsaved = (): boolean => {
    return dirtySections.size > 0 || unsavedPanels.size > 0;
  };

  /** Back to the saved copy: every unsaved edit to the settings goes. */
  const discardEdits = () => {
    setSettings(initialSettings);
    setDirtySectionHints(new Set());
    setFieldErrors(NO_FIELD_ERRORS);
    setElsewhere(null);
  };

  return {
    settings,
    /** The copy last loaded or saved, which the form's edits are measured against. */
    savedSettings: initialSettings,
    setSettings,
    isLoading,
    isSaving,
    isTestingEmail,
    isTestingSms,
    testSmsTo,
    setTestSmsTo,
    dirtySections,
    fieldErrors,
    markSectionDirty,
    updateNestedField,
    updateFieldInSection,
    saveSection,
    saveSections,
    testSmtp,
    testSms,
    refetch: () => fetchSettings(),
    hasUnsaved,
    discardEdits,
    /** Set when a save with `conflict: "merge"` met a newer copy: when it was read and the values both sides changed. */
    elsewhere,
    unsavedPanels,
    setPanelUnsaved,
    isDemoMode,
    demoModeMessage,
  };
}
