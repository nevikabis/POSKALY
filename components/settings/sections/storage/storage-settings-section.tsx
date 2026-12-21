"use client";

import * as React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { FlaskConical } from "@/components/icons/i/flask-conical";
import { Check } from "@/components/icons/i/check";
import { X } from "@/components/icons/i/x";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { CircleX } from "@/components/icons/i/circle-x";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import { WarningBanner } from "@/components/ui/warning-banner";
import { EnvSourceHint } from "@/components/settings/fields/env-source-hint";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SettingsCard } from "@/components/common/form-layout";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast-notification";
import {
  StorageProviderToggle,
  type StorageProvider,
} from "@/components/settings/sections/storage/storage-provider-toggle";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  S3CompatibleConfigPanel,
  AWS_REGIONS,
  SPACES_REGIONS,
} from "@/components/settings/sections/storage/s3-compatible-config-panel";
import { CloudflareR2ConfigPanel } from "@/components/settings/sections/storage/cloudflare-r2-config-panel";
import { StorageSetupGuide } from "@/components/settings/sections/storage/storage-setup-guide";
import { SettingsTabHeader } from "@/components/settings/sections/settings-tab-header";
import { StickySaveFooter } from "@/components/settings/sections/sticky-save-footer";
import type { CredentialEnvSources } from "@/lib/settings/credentials";
import type { CredentialFieldMeta } from "@/lib/settings/credential-fields";
import { STORAGE_PROVIDER_LABELS } from "@/lib/storage/types";
import { useApplyOnChange } from "@/hooks/use-apply-on-change";
import { cn } from "@/lib/utils";

/** Credentials for one provider. Blocks are independent — see `IStorageSettings`. */
interface ProviderCredentials {
  accountId?: string;
  endpoint?: string;
  region?: string;
  bucketName?: string;
  privateBucketName?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  publicUrl?: string;
}

/** Which credential block each provider owns. */
const BLOCK_OF: Record<StorageProvider, CredentialBlock> = {
  cloudflare_r2: "r2",
  s3: "s3",
  minio: "minio",
  digitalocean: "digitalocean",
};

type CredentialBlock = "r2" | "s3" | "minio" | "digitalocean";

interface StorageSettings {
  provider: StorageProvider;
  r2?: ProviderCredentials;
  s3?: ProviderCredentials;
  minio?: ProviderCredentials;
  digitalocean?: ProviderCredentials;
  maxFileSizeMB: number;
  maxImageSizeMB?: number;
  maxVideoSizeMB?: number;
  allowedMimeTypes: string[];
  pathPrefix?: string;
}

/**
 * What the server says about one provider's stored credentials: whether a
 * value exists and its masked preview. The flag matters on its own — the raw
 * values never reach the browser, so "is something saved?" cannot be answered
 * from the draft.
 */
type CredentialHints = Partial<
  Record<"accountId" | "accessKeyId" | "secretAccessKey", CredentialFieldMeta>
>;

interface StorageSettingsSectionProps {
  storage: StorageSettings;
  onUpdate: (storage: StorageSettings) => void;
  onSave: () => void;
  isSaving: boolean;
  isDirty: boolean;
  envSources?: CredentialEnvSources["storage"];
  credentialHints?: Partial<Record<CredentialBlock, CredentialHints>>;
  /** Under the header, outside the locked fields: the page's tabs and any notice. */
  above?: React.ReactNode;
  /** Demo mode or an account limited to some branches: the fields read, and only read. */
  locked?: boolean;
}

/** The block to render: the provider's own credentials. */
function visibleBlock(storage: StorageSettings, target: CredentialBlock): ProviderCredentials {
  return { ...(storage[target] ?? {}) };
}

function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

export function StorageSettingsSection({
  storage,
  onUpdate,
  onSave,
  isSaving,
  isDirty,
  envSources,
  credentialHints,
  above,
  locked = false,
}: StorageSettingsSectionProps) {
  const t = useTranslations();
  const [isTesting, setIsTesting] = useState(false);
  const [isCheckingStatus, setIsCheckingStatus] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [statusSuccess, setStatusSuccess] = useState<boolean | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pendingProvider, setPendingProvider] =
    useState<StorageProvider>("cloudflare_r2");
  const [testResult, setTestResult] = useState<{
    success: boolean;
    message: string;
  } | null>(null);

  const updateField = <K extends keyof StorageSettings>(
    field: K,
    value: StorageSettings[K],
  ) => {
    onUpdate({ ...storage, [field]: value });
    setTestResult(null);
  };

  /**
   * Write into one provider's block. The panels used to share a single set of
   * top-level fields, so typing S3 credentials silently overwrote the R2 ones
   * that were still serving the business.
   */
  const updateCredential = (
    block: CredentialBlock,
    field: keyof ProviderCredentials,
    value: string,
  ) => {
    onUpdate({
      ...storage,
      [block]: { ...(storage[block] ?? {}), [field]: value },
    });
    setTestResult(null);
  };

  const activeProvider: StorageProvider = storage.provider || "cloudflare_r2";

  const testConnection = async () => {
    setIsTesting(true);
    setTestResult(null);

    try {
      const res = await fetch("/api/settings/test-storage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The provider being configured, not the one still stored.
        body: JSON.stringify({ ...storage, provider: activeProvider }),
      });

      const data = await res.json();
      setTestResult({
        success: data.success,
        message: data.message,
      });

      // The box under the button keeps the server's own words; the toast is
      // the verdict, in the admin's language.
      if (data.success) {
        toast.success(t("admin.settings.storage.testSucceeded"));
      } else {
        toast.error(data.message || t("admin.settings.storage.testRejected"));
      }
    } catch (error: unknown) {
      setTestResult({
        success: false,
        message: getErrorMessage(error, t("admin.settings.storage.testFailed")),
      });
      toast.error(t("admin.settings.storage.testFailed"));
    } finally {
      setIsTesting(false);
    }
  };

  const blocks: Record<CredentialBlock, ProviderCredentials> = {
    r2: visibleBlock(storage, "r2"),
    s3: visibleBlock(storage, "s3"),
    minio: visibleBlock(storage, "minio"),
    digitalocean: visibleBlock(storage, "digitalocean"),
  };
  const activeBlock = blocks[BLOCK_OF[activeProvider]];

  /** Placeholder previews for one panel — the panels only render the mask. */
  const placeholders = (block: CredentialBlock) => {
    const hints = credentialHints?.[block];
    return {
      accountId: hints?.accountId?.hint,
      accessKeyId: hints?.accessKeyId?.hint,
      secretAccessKey: hints?.secretAccessKey?.hint,
    };
  };

  // A credential counts as available if it is typed in the draft *or* already
  // stored. Without the second half "Test connection" was dead on every saved
  // configuration: secrets are stripped from the settings payload, so the
  // draft is blank until an admin retypes both keys — which is exactly what
  // they should not have to do to test what is already live. The route itself
  // has always fallen back to the stored values.
  const activeHints = credentialHints?.[BLOCK_OF[activeProvider]];
  const canTest =
    Boolean(activeBlock.bucketName) &&
    Boolean(activeBlock.accessKeyId || activeHints?.accessKeyId?.set) &&
    Boolean(activeBlock.secretAccessKey || activeHints?.secretAccessKey?.set);

  const loadStatus = useCallback(() => {
    const request = async () => {
      const res = await fetch("/api/settings/storage-status");
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(
          json?.message || t("admin.settings.storage.statusFailed"),
        );
      }
      return json?.data?.connection as
        | { success?: boolean; message?: string }
        | undefined;
    };
    return request()
      .then((connection) => {
        const isConnected = connection?.success;
        const msg =
          connection?.message ||
          (isConnected
            ? t("admin.settings.storage.connected")
            : t("admin.settings.storage.notConnected"));
        setStatusMessage(msg);
        setStatusSuccess(isConnected ?? null);
      })
      .catch((error: unknown) => {
        setStatusMessage(
          getErrorMessage(error, t("admin.settings.storage.statusFailed")),
        );
        setStatusSuccess(false);
      })
      .finally(() => setIsCheckingStatus(false));
  }, [t]);
  // The button's refresh shows the checking state; the effect below sets it
  // during render instead.
  const refreshStatus = useCallback(() => {
    setIsCheckingStatus(true);
    setStatusSuccess(null);
    return loadStatus();
  }, [loadStatus]);

  useApplyOnChange([activeProvider, loadStatus], () => {
    setIsCheckingStatus(true);
    setStatusSuccess(null);
  });
  useEffect(() => {
    void loadStatus();
  }, [activeProvider, loadStatus]);

  // Refresh the status chip after a save completes so it reflects the newly
  // persisted provider/credentials.
  const wasSaving = useRef(isSaving);
  useEffect(() => {
    if (wasSaving.current && !isSaving) {
      void refreshStatus();
    }
    wasSaving.current = isSaving;
  }, [isSaving, refreshStatus]);

  // Selecting a provider only updates the draft: the config panel appears
  // immediately so credentials can be entered and tested, and the switch
  // takes effect when the section is saved. (The previous flow activated the
  // provider via an API that required a passing connection test against the
  // *saved* settings — making it impossible to ever enter credentials for a
  // not-yet-configured provider.)
  const selectProvider = (next: StorageProvider) => {
    updateField("provider", next);
    setConfirmOpen(false);
  };

  const requestProviderChange = (next: StorageProvider) => {
    if (next === activeProvider) return;
    setPendingProvider(next);
    setConfirmOpen(true);
  };

  return (
    <div className="space-y-4">
      <SettingsTabHeader
        title={t("admin.settings.storage.title")}
        description={t("admin.settings.storage.description")}
        meta={
          /* A chip, so it says only whether storage works. The reason a check
             failed is a sentence or three — an SDK error, or the public-URL
             hint — which belongs in the banner below, not in a pill that would
             stretch until it pushed the title off the card. */
          <Badge variant={statusSuccess === true ? "success" : statusSuccess === false ? "danger" : "neutral"}>
            {isCheckingStatus ? (
              <Loader2 className="animate-spin" />
            ) : statusSuccess === true ? (
              <CircleCheck />
            ) : statusSuccess === false ? (
              <CircleX />
            ) : null}
            {isCheckingStatus
              ? t("admin.settings.storage.checking")
              : statusSuccess === true
                ? t("admin.settings.storage.connected")
                : statusSuccess === false
                  ? t("admin.settings.storage.notConnected")
                  : "—"}
          </Badge>
        }
      />
      {above}

      <fieldset disabled={locked} className={cn("m-0 min-w-0 space-y-6 border-0 p-0", locked && "opacity-75")}>
        {statusSuccess === false && statusMessage && canTest ? (
          /* Why the saved configuration is failing — a wrong bucket, a revoked
             key, a bucket that is not public. Only once something is actually
             configured: on a fresh install everything fails by definition, and
             the setup guide below is the answer there. */
          <WarningBanner
            tone="danger"
            title={t("admin.settings.storage.notConnected")}
          >
            {statusMessage}
          </WarningBanner>
        ) : null}

        {/* Provider Selection Cards */}
        <StorageProviderToggle
          value={activeProvider}
          onChange={requestProviderChange}
          disabled={isSaving}
        />

        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          type="warning"
          title={t("admin.settings.storage.switchDialog.title")}
          description={t("admin.settings.storage.switchDialog.description")}
          confirmText={t("admin.settings.storage.switchDialog.confirm")}
          cancelText={t("admin.settings.storage.switchDialog.cancel")}
          onConfirm={() => selectProvider(pendingProvider)}
        />

        {/* Provider Configuration */}
        <SettingsCard
          title={t("admin.settings.storage.providerConfig", {
            provider: STORAGE_PROVIDER_LABELS[activeProvider],
          })}
        >
          <div className="space-y-5">

          <div className="grid gap-4 md:grid-cols-2">
            {activeProvider === "cloudflare_r2" ? (
              <CloudflareR2ConfigPanel
                accountId={blocks.r2.accountId}
                bucketName={blocks.r2.bucketName || ""}
                accessKeyId={blocks.r2.accessKeyId || ""}
                secretAccessKey={blocks.r2.secretAccessKey || ""}
                publicUrl={blocks.r2.publicUrl}
                envSources={envSources}
                credentialHints={placeholders("r2")}
                onChange={(field, value) =>
                  updateCredential("r2", field, value)
                }
              />
            ) : activeProvider === "s3" ? (
              <S3CompatibleConfigPanel
                region={blocks.s3.region || ""}
                bucketName={blocks.s3.bucketName || ""}
                accessKeyId={blocks.s3.accessKeyId || ""}
                secretAccessKey={blocks.s3.secretAccessKey || ""}
                publicUrl={blocks.s3.publicUrl}
                regions={AWS_REGIONS}
                envSources={envSources}
                credentialHints={placeholders("s3")}
                onChange={(field, value) =>
                  updateCredential("s3", field, value)
                }
              />
            ) : activeProvider === "minio" ? (
              <S3CompatibleConfigPanel
                endpoint={blocks.minio.endpoint}
                region={blocks.minio.region || ""}
                bucketName={blocks.minio.bucketName || ""}
                accessKeyId={blocks.minio.accessKeyId || ""}
                secretAccessKey={blocks.minio.secretAccessKey || ""}
                publicUrl={blocks.minio.publicUrl}
                showEndpoint
                endpointPlaceholder="https://minio.example.com"
                endpointHelp={t("admin.settings.storage.minioEndpointHelp")}
                publicUrlHelp={t("admin.settings.storage.minioPublicUrlHelp")}
                envSources={envSources}
                credentialHints={placeholders("minio")}
                onChange={(field, value) =>
                  updateCredential("minio", field, value)
                }
              />
            ) : (
              <S3CompatibleConfigPanel
                region={blocks.digitalocean.region || ""}
                bucketName={blocks.digitalocean.bucketName || ""}
                accessKeyId={blocks.digitalocean.accessKeyId || ""}
                secretAccessKey={blocks.digitalocean.secretAccessKey || ""}
                publicUrl={blocks.digitalocean.publicUrl}
                regions={SPACES_REGIONS}
                publicUrlHelp={t("admin.settings.storage.spacesPublicUrlHelp")}
                envSources={envSources}
                credentialHints={placeholders("digitalocean")}
                onChange={(field, value) =>
                  updateCredential("digitalocean", field, value)
                }
              />
            )}

            {/* The same question for every provider, so asked once, below
                whichever panel is showing, and kept in that provider's block. */}
            <div className="space-y-1.5 md:col-span-2">
              <div className="h-px bg-border my-1" />
              <Label htmlFor="privateBucketName">
                {t("admin.settings.storage.privateBucketName")}
              </Label>
              <Input
                id="privateBucketName"
                value={activeBlock.privateBucketName || ""}
                onChange={(e) =>
                  updateCredential(
                    BLOCK_OF[activeProvider],
                    "privateBucketName",
                    e.target.value,
                  )
                }
                placeholder={t("admin.settings.storage.placeholder.privateBucket")}
                className="bg-background"
              />
              <p className="text-caption text-ink-3">
                {t("admin.settings.storage.help.privateBucket")}
              </p>
              <EnvSourceHint show={Boolean(envSources?.privateBucketName)} />
              {!activeBlock.privateBucketName?.trim() &&
                !envSources?.privateBucketName && (
                  <WarningBanner>
                    {t("admin.settings.storage.privateBucketMissing")}
                  </WarningBanner>
                )}
            </div>
          </div>

          {/* Test result banner */}
          {testResult && (
            <div
              className={`flex items-center gap-2 rounded-lg px-3 py-2.5 text-sm ${
                testResult.success
                  ? "bg-status-success-soft text-status-success-ink"
                  : "bg-status-danger-soft text-status-danger-ink"
              }`}
            >
              {testResult.success ? (
                <Check className="h-4 w-4 shrink-0" />
              ) : (
                <X className="h-4 w-4 shrink-0" />
              )}
              <span className="text-xs font-medium">{testResult.message}</span>
            </div>
          )}

          {/* Action bar */}
          <div className="flex items-center gap-2 pt-1">
            <Button
              variant="outline"
              size="sm"
              onClick={testConnection}
              disabled={isTesting || !canTest}
              className="gap-2"
            >
              {isTesting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FlaskConical className="h-3.5 w-3.5" />
              )}
              {t("admin.settings.storage.testConnection")}
            </Button>

            <Button
              variant="ghost"
              size="sm"
              onClick={refreshStatus}
              disabled={isCheckingStatus}
              className="gap-2"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isCheckingStatus ? "animate-spin" : ""}`}
              />
              {t("admin.settings.storage.refresh")}
            </Button>
          </div>
          </div>
        </SettingsCard>

        {/* Directly under the fields its steps talk about. */}
        <StorageSetupGuide provider={activeProvider} configured={canTest} />

        {/* Upload Settings */}
        <SettingsCard title={t("admin.settings.storage.uploadSettings")}>
          <div className="space-y-5">

          {/* Per-media-type size limits — Shopify pattern. Each type has its
              own ceiling so admins can be permissive with videos/3D without
              also allowing huge images. */}
          <div className="grid gap-4 md:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="maxImageSizeMB">
                {t("admin.settings.storage.maxImageSize")}
              </Label>
              <NumberInput
                id="maxImageSizeMB"
                min={1}
                max={2048}
                step={1}
                value={storage.maxImageSizeMB ?? 20}
                whenEmpty="keep"
                normalize={Math.trunc}
                onValueChange={(next) => updateField("maxImageSizeMB", next ?? 20)}
                className="bg-background"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="maxVideoSizeMB">
                {t("admin.settings.storage.maxVideoSize")}
              </Label>
              <NumberInput
                id="maxVideoSizeMB"
                min={1}
                max={2048}
                step={1}
                value={storage.maxVideoSizeMB ?? 1024}
                whenEmpty="keep"
                normalize={Math.trunc}
                onValueChange={(next) => updateField("maxVideoSizeMB", next ?? 1024)}
                className="bg-background"
              />
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="pathPrefix">
                {t("admin.settings.storage.pathPrefix")}
              </Label>
              <Input
                id="pathPrefix"
                value={storage.pathPrefix || "uploads/"}
                onChange={(e) => updateField("pathPrefix", e.target.value)}
                placeholder="uploads/"
                className="bg-background"
              />
            </div>
          </div>
          </div>
        </SettingsCard>

          <StickySaveFooter
            label={t("admin.settings.storage.save")}
            isSaving={isSaving}
            isDirty={isDirty}
            onSave={onSave}
          />
      </fieldset>
    </div>
  );
}
