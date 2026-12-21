"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { HardDrive } from "@/components/icons/i/hard-drive";
import { Images } from "@/components/icons/i/images";
import { LockKeyhole } from "@/components/icons/i/lock-keyhole";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { Tabs } from "@/components/ui/tabs";
import { WarningBanner } from "@/components/ui/warning-banner";
import { useBranchLimitedSettings } from "@/components/settings/settings-shell";
import { SettingsTabHeader } from "@/components/settings/sections/settings-tab-header";
import { StorageSettingsSection } from "@/components/settings/sections/storage/storage-settings-section";
import { MediaLibrarySection } from "@/components/settings/sections/storage/media-library-section";
import { useSettingsContext } from "@/components/settings/settings-context";
import { SectionLoader } from "@/components/settings/section-loader";
import { credentialMeta } from "@/components/settings/fields/use-credential-meta";
import type { Settings } from "@/components/settings/types";

type StorageTab = "storage" | "library";

function StorageTabs({
  tab,
  onChange,
}: {
  tab: StorageTab;
  onChange: (tab: StorageTab) => void;
}) {
  const t = useTranslations();
  const tabs: { value: StorageTab; label: string; icon: typeof HardDrive }[] = [
    { value: "storage", label: t("admin.media.tabStorage"), icon: HardDrive },
    { value: "library", label: t("admin.media.tabLibrary"), icon: Images },
  ];

  return (
    <Tabs value={tab} onValueChange={(next) => onChange(next as StorageTab)}>
      <UnderlineTabsList aria-label={t("admin.settings.storage.title")}>
        {tabs.map(({ value, label, icon }) => (
          <UnderlineTabsTrigger key={value} value={value} icon={icon}>
            {label}
          </UnderlineTabsTrigger>
        ))}
      </UnderlineTabsList>
    </Tabs>
  );
}

/**
 * What the server published about each stored credential — the "is set" flag
 * and its masked preview — grouped per provider block.
 */
function storageCredentialHints(settings: Settings) {
  const block = (name: string) => ({
    accessKeyId: credentialMeta(settings, `storage.${name}.accessKeyId`),
    secretAccessKey: credentialMeta(settings, `storage.${name}.secretAccessKey`),
  });
  return {
    r2: { ...block("r2"), accountId: credentialMeta(settings, "storage.r2.accountId") },
    s3: block("s3"),
    minio: block("minio"),
    digitalocean: block("digitalocean"),
  };
}

/**
 * Settings → Storage: the bucket the app stores files in, and the media
 * library that lists it back. The library stays reachable on a demo; the
 * configuration form is read-only there.
 */
export function StorageContent() {
  const {
    isSaving,
    dirtySections,
    updateNestedField,
    saveSection,
    refetch,
    hasUnsaved,
    isDemoMode,
    demoModeMessage,
  } = useSettingsContext();
  const [tab, setTab] = useState<StorageTab>("storage");
  const t = useTranslations();
  const branchLimited = useBranchLimitedSettings();

  // The settings draft is fetched once when the settings shell mounts, so
  // values changed elsewhere (another tab, an .env fallback, a direct DB
  // edit) go stale — and saving a stale draft would overwrite them. Re-sync
  // when entering this page unless there are unsaved edits to protect.
  useEffect(() => {
    if (!hasUnsaved()) void refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <SectionLoader>
      {(loadedSettings) => (
        <div className="space-y-4">
          {tab === "library" ? (
            <>
              <SettingsTabHeader title={t("admin.settings.storage.title")} description={t("admin.settings.storage.description")} />
              <StorageTabs tab={tab} onChange={setTab} />
              <MediaLibrarySection isDemoMode={isDemoMode} demoModeMessage={demoModeMessage} />
            </>
          ) : (
            <>
              <StorageSettingsSection
                // Under the header and outside the locked fields, so the tabs still work on a demo or a branch-limited account.
                above={
                  <>
                    <StorageTabs tab={tab} onChange={setTab} />
                    {/* The storage set-up is the business's: an account limited to some branches reads it (the API refuses its save). */}
                    {branchLimited ? (
                      <WarningBanner icon={LockKeyhole} title={t("admin.settings.wholeBusinessOnly.title")}>
                        {t("admin.settings.wholeBusinessOnly.message")}
                      </WarningBanner>
                    ) : null}
                  </>
                }
                locked={isDemoMode || branchLimited}
                storage={{
                  ...loadedSettings.storage,
                  provider: loadedSettings.storage?.provider ?? "cloudflare_r2",
                  maxFileSizeMB: loadedSettings.storage?.maxFileSizeMB ?? 20,
                  maxImageSizeMB: loadedSettings.storage?.maxImageSizeMB ?? 20,
                  maxVideoSizeMB: loadedSettings.storage?.maxVideoSizeMB ?? 1024,
                  allowedMimeTypes: loadedSettings.storage?.allowedMimeTypes ?? [
                    "image/jpeg",
                    "image/png",
                    "image/gif",
                    "image/webp",
                  ],
                  pathPrefix: loadedSettings.storage?.pathPrefix ?? "uploads/",
                }}
                onUpdate={(newStorage) => {
                  updateNestedField("storage", newStorage);
                }}
                onSave={() => saveSection("storage", loadedSettings.storage)}
                isSaving={isSaving}
                isDirty={dirtySections.has("storage")}
                envSources={loadedSettings._meta?.envSources?.storage}
                credentialHints={storageCredentialHints(loadedSettings)}
              />
            </>
          )}
        </div>
      )}
    </SectionLoader>
  );
}
