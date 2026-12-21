"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { ArrowLeft } from "@/components/icons/i/arrow-left";
import { ArrowRight } from "@/components/icons/i/arrow-right";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { CircleDashed } from "@/components/icons/i/circle-dashed";
import { Loader2 } from "@/components/icons/i/loader-2";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import { Store } from "@/components/icons/i/store";
import { FlaskConical } from "@/components/icons/i/flask-conical";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/auth/password-input";
import { PasswordRulesList, usePasswordProblemMessage } from "@/components/auth/password-rules-list";
import {
  checkPasswordRules,
  DEFAULT_PASSWORD_POLICY,
  passwordRuleStatus,
  type PasswordPolicy,
} from "@/lib/auth/password-rules";
import { Label } from "@/components/ui/label";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { FlagIcon } from "@/components/ui/flag-icon";
import { WarningBanner } from "@/components/ui/warning-banner";
import { StorageProviderToggle } from "@/components/settings/sections/storage/storage-provider-toggle";
import { timeZoneOptions } from "@/components/settings/general/constants";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { rememberLocale } from "@/hooks/use-locale-navigation";
import { apiClient, ApiClientError } from "@/lib/api/client";
import { buildLocalePath } from "@/lib/i18n/locale-prefix";
import {
  readInstallCompletion,
  type InstallCompletion,
  type InstallWarningCode,
} from "@/lib/install/completion";
import {
  INSTALL_TOKEN_HEADER,
  findAppUrlProblem,
  isPreflightBlocking,
  type AppUrlProblem,
  type DatabaseProblem,
} from "@/lib/install/payload";
import { LICENSE_CHECK_ENABLED, PURCHASE_CODE_PATTERN } from "@/lib/install/license";
import type { StorageProvider } from "@/lib/storage/types";
import { cn } from "@/lib/utils";
import { DEFAULT_BUSINESS_TYPE, readyBusinessTypes } from "@/lib/business-type/catalogue";
import { useAppSettings } from "@/providers/app-settings-provider";
import { locales, localeConfig, type Locale } from "@/config/i18n.config";
import { currencyOfTimeZone, defaultInstallCurrency } from "@/lib/install/currency-default"; // rst-t5

type TSafe = ReturnType<typeof useFallbackTranslator>;

interface InstallStatus {
  installed: boolean;
  preflight?: {
    nodeVersion: string;
    nodeOk: boolean;
    databaseOk: boolean;
    databaseProblem: DatabaseProblem | null;
    authSecretProblem: string | null;
    installTokenProblem: string | null;
    authUrl: string | null;
  };
  /** In place of `preflight` when the database cannot say whether a business exists. */
  databaseProblem?: DatabaseProblem;
  passwordHint?: string;
  /** The same rules as data, for the owner step's checklist (G5). */
  passwordPolicy?: PasswordPolicy;
  /** `.env` already carries a usable credential set — see the storage step. */
  storageFromEnv?: boolean;
  /** Present when the request carried a token: whether it matched. */
  tokenAccepted?: boolean;
}

/** Every language the app ships, by native name; the English name is searchable too. */
const LANGUAGE_OPTIONS = locales.map((code) => {
  const config = localeConfig[code];
  return {
    value: code,
    label: config.nativeName,
    keywords: config.name,
    icon: <FlagIcon countryCode={config.countryCode} size={20} />,
  };
});

type Step = "check" | "business" | "businessType" | "owner" | "storage" | "finish" | "done";
const STEPS: Step[] = ["check", "business", "businessType", "owner", "storage", "finish"];
/** BT port wave 0: the types the picker offers (ready ones only). */
const BUSINESS_TYPE_OPTIONS = readyBusinessTypes();

/** The finish's warning codes, worded in the buyer's language. */
function describeInstallWarning(code: InstallWarningCode, tSafe: TSafe): string {
  switch (code) {
    case "defaults_failed":
      return tSafe(
        "install.warnings.defaultsFailed",
        "The default branch, register and units could not be created — add them under Settings after signing in.",
      );
    case "sample_data_empty":
      return tSafe(
        "install.warnings.sampleDataEmpty",
        "No sample data ships yet — add your products from Products after signing in.",
      );
    case "sample_data_failed":
      return tSafe(
        "install.warnings.sampleDataFailed",
        "The sample data could not be created — you can add products from Products after signing in.",
      );
  }
}

/** Why the database could not be read, worded as the fix. */
function describeDatabaseProblem(problem: DatabaseProblem | null | undefined, tSafe: TSafe): string {
  switch (problem) {
    case "unset":
      return tSafe("install.databaseProblem.unset", "DATABASE_URL is not set in .env. Add it, then restart the app.");
    case "unreachable":
      return tSafe(
        "install.databaseProblem.unreachable",
        "The PostgreSQL server did not answer. Check the host and port in DATABASE_URL, that the server is running, and that it accepts connections from this server (listen_addresses, pg_hba.conf, firewall).",
      );
    case "auth":
      return tSafe(
        "install.databaseProblem.auth",
        "PostgreSQL refused the user or password in DATABASE_URL. Check both, and percent-encode @ : / # % in the password. If they are right, pg_hba.conf must allow this user from this server.",
      );
    case "missing-database":
      return tSafe(
        "install.databaseProblem.missingDatabase",
        "The database named in DATABASE_URL does not exist on the server. Create it, owned by the user in DATABASE_URL (createdb --owner=…), then run pnpm db:migrate.",
      );
    case "missing-tables":
      return tSafe(
        "install.databaseProblem.missingTables",
        "The database is empty: the tables are not there yet. Run pnpm db:migrate, then check again.",
      );
    case "permission":
      return tSafe(
        "install.databaseProblem.permission",
        "The user in DATABASE_URL may not read the app's tables. Make it the owner of the database, then run pnpm db:migrate.",
      );
    default:
      return tSafe(
        "install.databaseHint",
        "Check DATABASE_URL in .env, that the database accepts connections from this server, and that pnpm db:migrate has run",
      );
  }
}

/** Every credential the four backends can ask for, in one flat draft. */
type StorageDraft = Record<StorageField["key"], string> & { provider: StorageProvider };

interface StorageField {
  key: "accountId" | "endpoint" | "region" | "bucketName" | "accessKeyId" | "secretAccessKey" | "publicUrl";
  /** Suffix under `install.storageField.*`. */
  labelKey: string;
  label: string;
  required: boolean;
  placeholder?: string;
  secret?: boolean;
}

/** Bucket + key pair: every backend is S3-compatible, so these never vary. */
const COMMON_STORAGE_FIELDS: StorageField[] = [
  { key: "bucketName", labelKey: "bucket", label: "Bucket name", required: true },
  { key: "accessKeyId", labelKey: "accessKeyId", label: "Access key ID", required: true },
  { key: "secretAccessKey", labelKey: "secretAccessKey", label: "Secret access key", required: true, secret: true },
  { key: "publicUrl", labelKey: "publicUrl", label: "Public URL", required: false, placeholder: "https://cdn.example.com" },
];

/**
 * What each backend needs on top of the common set — the same per-provider
 * split `installStorageSchema` enforces on the server.
 */
const STORAGE_FIELDS: Record<StorageProvider, StorageField[]> = {
  cloudflare_r2: [
    { key: "accountId", labelKey: "accountId", label: "Account ID", required: true },
    ...COMMON_STORAGE_FIELDS,
  ],
  s3: [
    { key: "region", labelKey: "region", label: "Region", required: true, placeholder: "us-east-1" },
    ...COMMON_STORAGE_FIELDS,
  ],
  digitalocean: [
    { key: "region", labelKey: "regionSlug", label: "Datacenter region", required: true, placeholder: "nyc3" },
    ...COMMON_STORAGE_FIELDS,
  ],
  minio: [
    { key: "endpoint", labelKey: "endpoint", label: "Endpoint URL", required: true, placeholder: "https://minio.example.com" },
    { key: "region", labelKey: "region", label: "Region", required: false, placeholder: "us-east-1" },
    ...COMMON_STORAGE_FIELDS,
  ],
};

/**
 * The buyer's first five minutes: system check with the install token and the
 * purchase code → the business → the owner account → where files are stored
 * (optional) → sample data and one POST that stands the business up and locks
 * this wizard forever. Runs before any language is chosen, so English
 * fallbacks carry it.
 */
export function InstallWizard({
  locale,
  currencies,
}: {
  locale: string;
  /** Every currency the install API accepts, built on the server. */
  currencies: { value: string; label: string; keywords: string }[];
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const problemMessage = usePasswordProblemMessage();
  const { refreshSettings } = useAppSettings();

  const [status, setStatus] = useState<InstallStatus | null>(null);
  const [step, setStep] = useState<Step>("check");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [installToken, setInstallToken] = useState("");
  const [purchaseCode, setPurchaseCode] = useState("");
  const [checkingToken, setCheckingToken] = useState(false);
  const tokenHeaders = { headers: { [INSTALL_TOKEN_HEADER]: installToken.trim() } };
  const [completion, setCompletion] = useState<InstallCompletion | null>(null);
  const [settingsRefresh, setSettingsRefresh] = useState<"idle" | "loading" | "failed">("idle");

  const [owner, setOwner] = useState({ name: "", email: "", password: "" });
  const [business, setBusiness] = useState(() => {
    const timezone = typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" : "UTC";
    return {
      name: "",
      email: "",
      language: locale,
      // rst-t5: the currency of where the business is (its zone, else its language's country), not always USD.
      currency: defaultInstallCurrency(timezone, localeConfig[locale as Locale]?.countryCode),
      timezone,
      pricesIncludeTax: false,
    };
  });
  // rst-t5: until the owner picks a currency, a changed time zone brings its country's.
  const [currencyPicked, setCurrencyPicked] = useState(false);
  const [storage, setStorage] = useState<StorageDraft>({
    provider: "cloudflare_r2",
    accountId: "",
    endpoint: "",
    region: "",
    bucketName: "",
    accessKeyId: "",
    secretAccessKey: "",
    publicUrl: "",
  });
  const [skipStorage, setSkipStorage] = useState(false);
  const [storageTest, setStorageTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [testingStorage, setTestingStorage] = useState(false);
  const [sampleData, setSampleData] = useState(true);
  const [businessType, setBusinessType] = useState<string>(DEFAULT_BUSINESS_TYPE);

  const storageFields = STORAGE_FIELDS[storage.provider];
  const storageReady = storageFields.every(
    (field) => !field.required || storage[field.key].trim().length > 0,
  );

  /** The draft as the server's discriminated union wants it: this provider's fields only. */
  const buildStorage = () =>
    storageFields.reduce<Record<string, string>>(
      (payload, field) => {
        payload[field.key] = storage[field.key].trim();
        return payload;
      },
      { provider: storage.provider },
    );

  const setStorageField = (key: StorageField["key"], value: string) => {
    setStorageTest(null);
    setStorage((current) => ({ ...current, [key]: value }));
  };

  const testStorage = async () => {
    setTestingStorage(true);
    setStorageTest(null);
    try {
      const result = await apiClient.post<{ ok: boolean; message: string }>(
        "/api/install/test-storage",
        buildStorage(),
        tokenHeaders,
      );
      setStorageTest(result);
    } catch (err) {
      setStorageTest({
        ok: false,
        message:
          err instanceof ApiClientError
            ? err.message
            : tSafe("install.storageTestFailed", "The connection test could not be completed"),
      });
    } finally {
      setTestingStorage(false);
    }
  };

  // Re-runnable on purpose: the checks below BLOCK the install, and every one
  // of them is fixed in `.env` or the database — outside the browser.
  const loadStatus = useCallback(() => {
    apiClient
      .get<InstallStatus>("/api/install/status")
      .then((next) => {
        setStatus(next);
        if (next.storageFromEnv) setSkipStorage(true);
      })
      .catch(() => setStatus({ installed: false }));
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  /** Loads the installed business's name, currency and languages into the page. */
  const loadInstalledSettings = async () => {
    setSettingsRefresh("loading");
    const refreshed = await refreshSettings().catch(() => false);
    setSettingsRefresh(refreshed ? "idle" : "failed");
  };

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    let outcome: InstallCompletion;
    try {
      outcome = readInstallCompletion(
        await apiClient.post<unknown>(
          "/api/install/complete",
          {
            ...(LICENSE_CHECK_ENABLED ? { license: { purchaseCode: purchaseCode.trim() } } : {}),
            admin: owner,
            business: {
              name: business.name,
              email: business.email.trim(),
              language: business.language,
              currency: business.currency,
              timezone: business.timezone,
              pricesIncludeTax: business.pricesIncludeTax,
            },
            storage: skipStorage ? null : buildStorage(),
            sampleData,
            businessType,
          },
          tokenHeaders,
        ),
      );
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? // A refused owner password carries its code (G5): said in the page's language.
            problemMessage(err, err.message)
          : tSafe("install.failed", "Installation failed — please try again"),
      );
      setSubmitting(false);
      return;
    }
    setCompletion(outcome);
    setStep("done");
    setSubmitting(false);
    await loadInstalledSettings();
  };

  // The sign-in page in the language the business was just set up in. Its URL
  // is unprefixed (that language is now the default), and the proxy serves an
  // unprefixed URL in whatever language the locale cookie names — so the
  // cookie is set to it first, for this handoff only. A full page load, not a
  // client-side navigation: the providers around this page were rendered for
  // the business as it was before the install.
  const signInHref = buildLocalePath(business.language, "/login", business.language as Locale);
  const handOverToSignIn = () => rememberLocale(business.language);

  /**
   * The first step's Continue: the token and the purchase code are checked
   * here, so a mistyped or already-used one is said at once rather than after
   * the last step.
   */
  const continueFromCheck = async () => {
    setCheckingToken(true);
    setError(null);
    try {
      const next = await apiClient.get<InstallStatus>("/api/install/status", tokenHeaders);
      if (!next.tokenAccepted) {
        setError(
          tSafe(
            "install.tokenRejected",
            "That installation token does not match INSTALL_TOKEN in the server's .env file.",
          ),
        );
        return;
      }
      if (LICENSE_CHECK_ENABLED) {
        // Refusals arrive as the license server worded them.
        await apiClient.post("/api/install/verify-license", { purchaseCode: purchaseCode.trim() }, tokenHeaders);
      }
      setStep("business");
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : tSafe("install.failed", "Installation failed — please try again"),
      );
    } finally {
      setCheckingToken(false);
    }
  };

  const stepIndex = STEPS.indexOf(step);
  const preflight = status?.preflight;
  const blocked = isPreflightBlocking(preflight);
  const appUrlProblem = preflight
    ? findAppUrlProblem({
        publicUrl: process.env.NEXT_PUBLIC_APP_URL,
        authUrl: preflight.authUrl,
        pageOrigin: window.location.origin,
      })
    : null;
  const notChecked = tSafe(
    "install.notChecked",
    "Not checked — the installer could not reach its database",
  );

  const describeAppUrlProblem = (problem: AppUrlProblem) => {
    switch (problem.kind) {
      case "missing":
        return tSafe(
          "install.appUrlMissing",
          "NEXT_PUBLIC_APP_URL is not set, so signing in calls http://localhost:3000 instead of {origin}. Set it in .env, then rebuild and restart.",
          { origin: problem.pageOrigin },
        );
      case "invalid":
        return tSafe(
          "install.appUrlInvalid",
          "{variable} is “{value}”, which is not a full URL. Use the form https://your-business.com in .env, then rebuild and restart.",
          { variable: problem.variable, value: problem.value },
        );
      case "mismatch":
        return problem.variable === "BETTER_AUTH_URL"
          ? tSafe(
              "install.authUrlMismatch",
              "BETTER_AUTH_URL is {value}, but this installer is open on {origin}. Sign-in emails would send people there. Make them match, then restart.",
              { value: problem.value, origin: problem.pageOrigin },
            )
          : tSafe(
              "install.appUrlMismatch",
              "NEXT_PUBLIC_APP_URL is {value}, but this installer is open on {origin}, so signing in here would fail. Make them match, then rebuild and restart.",
              { value: problem.value, origin: problem.pageOrigin },
            );
    }
  };

  // G5: the owner's password against the rules the server will run, ticked
  // off under the field; the common-password list is checked on install.
  const passwordPolicy = status?.passwordPolicy ?? DEFAULT_PASSWORD_POLICY;
  const ownerPasswordRulesMet = passwordRuleStatus(owner.password, passwordPolicy).every((row) => row.met);
  const continueFromOwner = () => {
    const problem = checkPasswordRules(owner.password, passwordPolicy, {
      email: owner.email,
      name: owner.name,
      storeName: business.name,
    });
    if (problem) {
      setError(problemMessage(problem, problem.message));
      return;
    }
    setError(null);
    setStep(STEPS[stepIndex + 1]);
  };

  const canContinue =
    step === "check"
      ? Boolean(status && !status.installed && !blocked) &&
        installToken.trim().length > 0 &&
        (!LICENSE_CHECK_ENABLED || PURCHASE_CODE_PATTERN.test(purchaseCode.trim()))
      : step === "business"
        ? business.name.trim().length > 0 && (business.email.trim() === "" || /.+@.+\..+/.test(business.email))
        : step === "businessType"
          ? BUSINESS_TYPE_OPTIONS.some((type) => type.key === businessType)
        : step === "owner"
          ? owner.name.trim().length > 0 && /.+@.+\..+/.test(owner.email) && ownerPasswordRulesMet
          : step === "storage"
            ? skipStorage || storageReady
            : true;

  const field = (label: string, id: string, input: React.ReactNode, hint?: string) => (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {input}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/30 px-4 py-10">
      <div className="w-full max-w-2xl space-y-6">
        <div className="flex items-center justify-center gap-2.5">
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-primary text-primary-foreground">
            <Store className="h-5 w-5" />
          </span>
          <div>
            <p className="text-lg font-bold leading-tight">
              {tSafe("install.title", "Set up your business")}
            </p>
            <p className="text-xs text-muted-foreground">
              {tSafe("install.subtitle", "A few steps and the POS is ready")}
            </p>
          </div>
        </div>

        {step !== "done" ? (
          <div className="flex justify-center gap-2" aria-hidden>
            {STEPS.map((name, index) => (
              <span
                key={name}
                className={cn(
                  "h-1.5 w-10 rounded-full transition-colors",
                  index <= stepIndex ? "bg-primary" : "bg-border",
                )}
              />
            ))}
          </div>
        ) : null}

        <Card>
          <CardContent className="space-y-5 p-6">
            {step === "check" ? (
              !status ? (
                <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {tSafe("install.checking", "Checking your environment…")}
                </div>
              ) : (
                <div className="space-y-3">
                  <h2 className="text-base font-semibold">{tSafe("install.checkTitle", "System check")}</h2>
                  <CheckRow
                    state={checkState(preflight?.nodeOk)}
                    label={`Node.js ${preflight?.nodeVersion ?? ""}`.trim()}
                    detail={
                      !preflight
                        ? notChecked
                        : preflight.nodeOk
                          ? ""
                          : tSafe("install.nodeTooOld", "Node.js 24.11 or newer is required")
                    }
                  />
                  <CheckRow
                    state={preflight?.databaseOk ? "ok" : "problem"}
                    label={tSafe("install.database", "Database connection")}
                    detail={
                      preflight?.databaseOk
                        ? ""
                        : describeDatabaseProblem(preflight ? preflight.databaseProblem : status.databaseProblem, tSafe)
                    }
                  />
                  <CheckRow
                    state={checkState(preflight && !preflight.authSecretProblem)}
                    label={tSafe("install.authSecret", "Authentication secret")}
                    detail={preflight ? (preflight.authSecretProblem ?? "") : notChecked}
                  />
                  <CheckRow
                    state={checkState(preflight && !preflight.installTokenProblem)}
                    label={tSafe("install.installToken", "Installation token")}
                    detail={preflight ? (preflight.installTokenProblem ?? "") : notChecked}
                  />
                  <CheckRow
                    state={checkState(preflight && !appUrlProblem)}
                    label={tSafe("install.appUrl", "Application URL")}
                    detail={!preflight ? notChecked : appUrlProblem ? describeAppUrlProblem(appUrlProblem) : ""}
                  />
                  {!blocked ? (
                    <div className="space-y-4 pt-2">
                      {field(
                        tSafe("install.tokenLabel", "Installation token"),
                        "install-token",
                        <PasswordInput
                          id="install-token"
                          autoComplete="off"
                          value={installToken}
                          onChange={(event) => {
                            setInstallToken(event.target.value);
                            setError(null);
                          }}
                        />,
                        tSafe(
                          "install.tokenHint",
                          "Paste the INSTALL_TOKEN value from the server's .env file. It shows the business is being set up by whoever owns the server.",
                        ),
                      )}
                      {LICENSE_CHECK_ENABLED ? (
                        field(
                          tSafe("install.purchaseCodeLabel", "Purchase code"),
                          "install-purchase-code",
                          <Input
                            id="install-purchase-code"
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                            value={purchaseCode}
                            onChange={(event) => {
                              setPurchaseCode(event.target.value);
                              setError(null);
                            }}
                          />,
                          tSafe(
                            "install.purchaseCodeHint",
                            "Your Envato purchase code, from CodeCanyon → Downloads → License certificate & purchase code. One purchase covers one live domain; installing on localhost does not use it up.",
                          ),
                        )
                      ) : null}
                    </div>
                  ) : null}
                  {blocked ? (
                    <WarningBanner
                      action={
                        <Button type="button" size="sm" variant="outline" className="gap-1.5" onClick={loadStatus}>
                          <RefreshCw className="h-3.5 w-3.5" />
                          {tSafe("install.retry", "Check again")}
                        </Button>
                      }
                    >
                      {tSafe(
                        "install.blockedHint",
                        "Fix the items above — restart the app after editing .env — then check again. Installation cannot continue until they pass.",
                      )}
                    </WarningBanner>
                  ) : null}
                </div>
              )
            ) : null}

            {step === "business" ? (
              <div className="space-y-4">
                <h2 className="text-base font-semibold">{tSafe("install.businessTitle", "About your business")}</h2>
                {field(
                  tSafe("install.businessName", "Business name"),
                  "install-business-name",
                  <Input
                    id="install-business-name"
                    value={business.name}
                    onChange={(event) => setBusiness((current) => ({ ...current, name: event.target.value }))}
                  />,
                )}
                {field(
                  tSafe("install.businessEmail", "Business email"),
                  "install-business-email",
                  <Input
                    id="install-business-email"
                    type="email"
                    value={business.email}
                    onChange={(event) => setBusiness((current) => ({ ...current, email: event.target.value }))}
                  />,
                  tSafe(
                    "install.businessEmailHint",
                    "Printed on receipts and used as the sender of your emails. Leave blank to use the owner's address.",
                  ),
                )}
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="install-language">{tSafe("install.language", "Default language")}</Label>
                    <SearchableSelect
                      id="install-language"
                      value={business.language}
                      onValueChange={(language) => setBusiness((current) => ({ ...current, language }))}
                      options={LANGUAGE_OPTIONS}
                      icon={
                        <FlagIcon
                          countryCode={localeConfig[business.language as Locale]?.countryCode ?? ""}
                          size={20}
                        />
                      }
                      searchPlaceholder={tSafe("install.searchLanguage", "Search language…")}
                      emptyText={tSafe("common.noResults", "No results found")}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="install-currency">{tSafe("install.currency", "Currency")}</Label>
                    <SearchableSelect
                      id="install-currency"
                      value={business.currency}
                      onValueChange={(currency) => {
                        setCurrencyPicked(true);
                        setBusiness((current) => ({ ...current, currency }));
                      }}
                      options={currencies}
                      searchPlaceholder={tSafe("install.searchCurrency", "Search currency…")}
                      emptyText={tSafe("common.noResults", "No results found")}
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="install-timezone">{tSafe("install.timezone", "Time zone")}</Label>
                  <SearchableSelect
                    id="install-timezone"
                    value={business.timezone}
                    onValueChange={(timezone) =>
                      setBusiness((current) => ({ ...current, timezone, currency: currencyPicked ? current.currency : (currencyOfTimeZone(timezone) ?? current.currency) }))
                    }
                    options={timeZoneOptions(business.timezone)}
                    searchPlaceholder={tSafe("install.searchTimezone", "Search time zones…")}
                    emptyText={tSafe("common.noResults", "No results found")}
                  />
                  <p className="text-xs text-muted-foreground">
                    {tSafe(
                      "install.timezoneHint",
                      "Reports, receipts and the register's day roll over in this zone. You can change it later in Settings → General.",
                    )}
                  </p>
                </div>
                <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border p-3">
                  <Checkbox
                    checked={business.pricesIncludeTax}
                    onCheckedChange={(value) =>
                      setBusiness((current) => ({ ...current, pricesIncludeTax: value === true }))
                    }
                    className="mt-0.5"
                  />
                  <span>
                    <span className="block text-sm font-medium">
                      {tSafe("install.pricesIncludeTax", "Prices include tax")}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {tSafe(
                        "install.pricesIncludeTaxHint",
                        "On: the price you type on a product is what the customer pays. Off: tax is added at the POS. You can change this later in Settings.",
                      )}
                    </span>
                  </span>
                </label>
              </div>
            ) : null}

            {step === "businessType" ? (
              <div className="space-y-4" data-testid="install-business-type">
                <div className="space-y-1">
                  <h2 className="text-base font-semibold">{tSafe("install.businessTypeTitle", "Business type")}</h2>
                  <p className="text-sm text-muted-foreground">
                    {tSafe(
                      "install.businessTypeHint",
                      "What kind of business is this? It sets up categories, units and features to start with. It cannot be changed later.",
                    )}
                  </p>
                </div>
                <div className="grid gap-2" role="radiogroup">
                  {BUSINESS_TYPE_OPTIONS.map((type) => (
                    <button
                      key={type.key}
                      type="button"
                      role="radio"
                      aria-checked={businessType === type.key}
                      onClick={() => setBusinessType(type.key)}
                      className={cn(
                        "rounded-md border p-3 text-left transition-colors",
                        businessType === type.key ? "border-primary bg-primary/5" : "hover:bg-muted",
                      )}
                    >
                      <span className="block text-sm font-medium">{tSafe(`businessType.types.${type.key}.name`, type.name)}</span>
                      <span className="block text-xs text-muted-foreground">
                        {tSafe(`businessType.types.${type.key}.description`, type.description)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {step === "owner" ? (
              <div className="space-y-4">
                <div className="space-y-1">
                  <h2 className="text-base font-semibold">{tSafe("install.ownerTitle", "Create the owner account")}</h2>
                  <p className="text-xs text-muted-foreground">
                    {tSafe(
                      "install.ownerHint",
                      "The owner holds every permission and cannot be removed or suspended by anyone else. Staff accounts are added later under Team.",
                    )}
                  </p>
                </div>
                {field(
                  tSafe("install.adminName", "Your name"),
                  "install-name",
                  <Input
                    id="install-name"
                    value={owner.name}
                    onChange={(event) => setOwner((current) => ({ ...current, name: event.target.value }))}
                  />,
                )}
                {field(
                  tSafe("install.adminEmail", "Email"),
                  "install-email",
                  <Input
                    id="install-email"
                    type="email"
                    value={owner.email}
                    onChange={(event) => setOwner((current) => ({ ...current, email: event.target.value }))}
                  />,
                )}
                {field(
                  tSafe("install.adminPassword", "Password"),
                  "install-password",
                  <>
                    <PasswordInput
                      id="install-password"
                      autoComplete="new-password"
                      value={owner.password}
                      onChange={(event) => setOwner((current) => ({ ...current, password: event.target.value }))}
                    />
                    <PasswordRulesList
                      policy={passwordPolicy}
                      password={owner.password}
                      userInputs={[owner.email, owner.name, business.name]}
                    />
                  </>,
                )}
              </div>
            ) : null}

            {step === "storage" ? (
              <div className="space-y-4">
                <div className="space-y-1">
                  <h2 className="text-base font-semibold">{tSafe("install.storageTitle", "Where media is stored")}</h2>
                  <p className="text-xs text-muted-foreground">
                    {tSafe(
                      "install.storageSubtitle",
                      "Product images, your logo and documents live in your own object storage bucket. Create one with any provider below, then paste its keys.",
                    )}
                  </p>
                </div>

                {status?.storageFromEnv ? (
                  <p className="flex items-start gap-2 rounded-md border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-green-600 dark:text-green-400" />
                    {tSafe(
                      "install.storageFromEnv",
                      "Storage credentials were found in your .env file — you can leave this step alone. Filling it in stores them in the database instead, which then takes priority.",
                    )}
                  </p>
                ) : null}

                {!skipStorage ? (
                  <>
                    <div className="space-y-1.5">
                      <p className="text-sm font-medium leading-none">
                        {tSafe("install.storageProvider", "Storage provider")}
                      </p>
                      <StorageProviderToggle
                        value={storage.provider}
                        onChange={(provider) => {
                          setStorageTest(null);
                          setStorage((current) => ({ ...current, provider }));
                        }}
                        className="lg:grid-cols-4"
                      />
                    </div>

                    <div className="grid gap-4 sm:grid-cols-2">
                      {storageFields.map((storageField) => (
                        <div key={storageField.key} className="space-y-1.5">
                          <Label htmlFor={`install-storage-${storageField.key}`}>
                            {tSafe(`install.storageField.${storageField.labelKey}`, storageField.label)}
                          </Label>
                          <Input
                            id={`install-storage-${storageField.key}`}
                            type={storageField.secret ? "password" : "text"}
                            autoComplete="off"
                            placeholder={storageField.placeholder}
                            value={storage[storageField.key]}
                            onChange={(event) => setStorageField(storageField.key, event.target.value)}
                          />
                        </div>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="gap-1.5"
                        disabled={!storageReady || testingStorage}
                        onClick={() => void testStorage()}
                      >
                        {testingStorage ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <FlaskConical className="h-3.5 w-3.5" />
                        )}
                        {tSafe("install.storageTest", "Test connection")}
                      </Button>
                      {storageTest ? (
                        <p
                          className={cn(
                            "flex items-start gap-1.5 text-xs",
                            storageTest.ok ? "text-green-600 dark:text-green-400" : "text-destructive",
                          )}
                        >
                          {storageTest.ok ? (
                            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          ) : (
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          )}
                          {storageTest.message}
                        </p>
                      ) : null}
                    </div>
                  </>
                ) : null}

                <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border p-3">
                  <Checkbox
                    checked={skipStorage}
                    onCheckedChange={(value) => {
                      setSkipStorage(value === true);
                      setStorageTest(null);
                    }}
                    className="mt-0.5"
                  />
                  <span>
                    <span className="block text-sm font-medium">
                      {tSafe("install.storageLater", "Set storage up later")}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {tSafe(
                        "install.storageLaterHint",
                        "Finish the install now and add your bucket under Settings → Storage. Uploads stay unavailable until you do.",
                      )}
                    </span>
                  </span>
                </label>
              </div>
            ) : null}

            {step === "finish" ? (
              <div className="space-y-4">
                <div className="space-y-1">
                  <h2 className="text-base font-semibold">{tSafe("install.finishTitle", "Ready to install")}</h2>
                  <p className="text-xs text-muted-foreground">
                    {tSafe(
                      "install.finishSubtitle",
                      "Installing creates your business, the owner account, a main branch with one register and the default units.",
                    )}
                  </p>
                </div>
                <dl className="grid gap-2 rounded-md border border-border p-3 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-xs text-muted-foreground">{tSafe("install.businessName", "Business name")}</dt>
                    <dd className="font-medium">{business.name}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">{tSafe("install.adminEmail", "Email")}</dt>
                    <dd className="font-medium">{owner.email}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">{tSafe("install.currency", "Currency")}</dt>
                    <dd className="font-medium">{business.currency}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">{tSafe("install.timezone", "Time zone")}</dt>
                    <dd className="font-medium">{business.timezone}</dd>
                  </div>
                </dl>
                <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border p-3">
                  <Checkbox
                    checked={sampleData}
                    onCheckedChange={(value) => setSampleData(value === true)}
                    className="mt-0.5"
                  />
                  <span>
                    <span className="block text-sm font-medium">
                      {tSafe("install.sampleDataLabel", "Add sample data")}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {tSafe(
                        "install.sampleDataHint",
                        "A few products and customers to try the POS with, owned by your business. No demo logins are created. Skip to start empty.",
                      )}
                    </span>
                  </span>
                </label>
              </div>
            ) : null}

            {step === "done" && completion ? (
              <div className="space-y-4 py-4 text-center">
                {completion.setupComplete ? (
                  <>
                    <CheckCircle2 className="mx-auto h-10 w-10 text-primary" />
                    <div className="space-y-1">
                      <h2 className="text-lg font-semibold">{tSafe("install.doneTitle", "Your business is ready")}</h2>
                      <p className="text-sm text-muted-foreground">
                        {tSafe("install.doneSubtitle", "Sign in with the owner account you just created.")}
                      </p>
                    </div>
                  </>
                ) : (
                  <>
                    <AlertTriangle className="mx-auto h-10 w-10 text-amber-500" />
                    <div className="space-y-1">
                      <h2 className="text-lg font-semibold">
                        {tSafe("install.incompleteTitle", "Your business is installed, but setup is not finished")}
                      </h2>
                      <p className="text-sm text-muted-foreground">
                        {tSafe(
                          "install.incompleteSubtitle",
                          "Your owner account works, but part of the setup could not be written. Finish it from Settings:",
                        )}
                      </p>
                    </div>
                    <ol className="list-decimal space-y-1 rounded-md border border-border p-3 ps-8 text-start text-sm">
                      <li>{tSafe("install.incompleteStepSignIn", "Sign in with the owner account you just created.")}</li>
                      <li>{tSafe("install.incompleteStepGeneral", "Open Settings → General.")}</li>
                      <li>{tSafe("install.incompleteStepSave", "Check the business name, language and currency, then click Save.")}</li>
                    </ol>
                  </>
                )}
                {completion.warnings.length > 0 ? (
                  <div className="space-y-1.5 rounded-md border border-border bg-muted/40 p-3 text-start">
                    {completion.warnings.map((code) => (
                      <p key={code} className="flex items-start gap-2 text-xs text-muted-foreground">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
                        {describeInstallWarning(code, tSafe)}
                      </p>
                    ))}
                  </div>
                ) : null}
                {settingsRefresh === "failed" ? (
                  <WarningBanner
                    className="text-start"
                    action={
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="gap-1.5"
                        onClick={() => void loadInstalledSettings()}
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        {tSafe("install.settingsRefreshRetry", "Try again")}
                      </Button>
                    }
                  >
                    {tSafe(
                      "install.settingsRefreshFailed",
                      "Your business is installed, but this page could not load its new name and currency. Signing in loads them.",
                    )}
                  </WarningBanner>
                ) : null}
                <Button asChild className="gap-1.5">
                  {/* A plain anchor on purpose: a full page load (see signInHref). */}
                  <a href={signInHref} onClick={handOverToSignIn}>
                    {tSafe("install.goToLogin", "Go to sign in")}
                    <ArrowRight className="h-4 w-4 rtl:rotate-180" />
                  </a>
                </Button>
              </div>
            ) : null}

            {error ? (
              <p className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                {error}
              </p>
            ) : null}

            {step !== "done" ? (
              <div className="flex items-center justify-between border-t border-border pt-4">
                <Button
                  type="button"
                  variant="ghost"
                  className="gap-1.5"
                  disabled={stepIndex === 0 || submitting}
                  onClick={() => setStep(STEPS[Math.max(0, stepIndex - 1)])}
                >
                  <ArrowLeft className="h-4 w-4 rtl:rotate-180" />
                  {tSafe("install.back", "Back")}
                </Button>
                {step === "finish" ? (
                  <Button
                    type="button"
                    className="gap-1.5"
                    disabled={!canContinue || submitting}
                    onClick={() => void submit()}
                  >
                    {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                    {tSafe("install.finish", "Install")}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    className="gap-1.5"
                    disabled={!canContinue || checkingToken}
                    onClick={() =>
                      step === "check"
                        ? void continueFromCheck()
                        : step === "owner"
                          ? continueFromOwner()
                          : setStep(STEPS[stepIndex + 1])
                    }
                  >
                    {checkingToken ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                    {tSafe("install.continue", "Continue")}
                    <ArrowRight className="h-4 w-4 rtl:rotate-180" />
                  </Button>
                )}
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

type CheckState = "ok" | "problem" | "unchecked";

/** No preflight = the check never ran, which is neither a pass nor a fail. */
function checkState(passed: boolean | undefined): CheckState {
  if (passed === undefined) return "unchecked";
  return passed ? "ok" : "problem";
}

function CheckRow({ state, label, detail }: { state: CheckState; label: string; detail: string }) {
  return (
    <div className="flex items-start gap-2.5 rounded-md border border-border p-3">
      {state === "ok" ? (
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-600 dark:text-green-400" />
      ) : state === "problem" ? (
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
      ) : (
        <CircleDashed className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
      )}
      <span className="min-w-0">
        <span className="block text-sm font-medium">{label}</span>
        {detail ? <span className="block text-xs text-muted-foreground">{detail}</span> : null}
      </span>
    </div>
  );
}
