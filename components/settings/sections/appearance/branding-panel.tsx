"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { Ellipsis } from "@/components/icons/i/ellipsis";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Save } from "@/components/icons/i/save";
import { WifiOff } from "@/components/icons/i/wifi-off";
import { X } from "@/components/icons/i/x";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toast-notification";
import { WarningBanner } from "@/components/ui/warning-banner";
import { PageHeader } from "@/components/common/page-header";
import { BrandAssetFields } from "@/components/settings/general/brand-asset-fields";
import { SectionLoader } from "@/components/settings/section-loader";
import { useReportUnsavedPanel, useSettingsContext } from "@/components/settings/settings-context";
import { useBrandingSave } from "@/components/settings/branding-save";
import { changedKeys } from "@/components/settings/dirty-sections";
import type { Settings } from "@/components/settings/types";
import { APPEARANCE_KEY, LOOK_COLOUR_KEYS, type LookColourKey } from "@/lib/branding/look";
import { normalizeThemeMode } from "@/config/branding.config";
import { useBrowserOnline } from "@/hooks/use-client-value";
import { useTheme, type Theme } from "@/providers/theme-provider";
import { OptionCardGroup } from "./option-card-group";
import { ChartColours } from "./look/chart-colours";
import { LookColourField, colourFieldId } from "./look/look-colour-field";
import { LookGroup, LookSubgroup } from "./look/look-group";
import { LookPreview } from "./look/look-preview";
import type { PreviewTheme } from "./look/look-preview-model";
import { QuickThemes } from "./look/quick-themes";
import { useLookColours, type LookColourEditor } from "./look/use-look-colours";

/**
 * Settings → Appearance → Branding: how the business looks in the back office, on the web till, in emails and on the pages its
 * customers open, in three groups (Logos, Colours, Charts) with a live preview beside them and one Save.
 *
 * Everything it edits is the settings: the logos under `general.*`, the colours, the mode and the chart colours under
 * `appearance.*` (lib/branding/look.ts says which colour is which key). They are the settings form's own draft, so the
 * dirty count, the leave guard and Save are the settings' (`useBrandingSave`); a save that meets a newer copy keeps this
 * page's edits on top of it and says so.
 */
export function BrandingPanel() {
  return <SectionLoader>{(settings) => <BrandingForm settings={settings} />}</SectionLoader>;
}

const GROUPS = ["logos", "colours", "charts"] as const;
type GroupId = (typeof GROUPS)[number];

/** The settings keys this page edits (for its count of unsaved changes). */
const OWNED_GENERAL_KEYS = ["logoUrl", "darkModeLogoUrl", "faviconUrl"] as const;
/** The sign-in slides' timing and movement (Logos group, under the slides). */
const LOGIN_SLIDE_KEYS = ["loginSlideSeconds", "loginSlideTransition"] as const;
const OWNED_APPEARANCE_KEYS = new Set<string>([
  ...LOOK_COLOUR_KEYS.map((key) => APPEARANCE_KEY[key]),
  "secondaryColor",
  "accentColor",
  "chartColor4",
  "chartColor5",
  "chartColor6",
  "theme",
]);

/** The time of day as the person's clock shows it. */
const clock = (value: Date) => value.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function BrandingForm({ settings }: { settings: Settings }) {
  const t = useTranslations("admin.branding.look");
  const { confirm } = useConfirmation();
  const online = useBrowserOnline();
  const { updateNestedField, savedSettings, discardEdits, elsewhere } = useSettingsContext();
  const branding = useBrandingSave();
  const colours = useLookColours();

  // The page's unsaved changes, for the leave guard (one dialog asks once) and the save bar's count.
  const changes = savedSettings
    ? changedKeys("appearance", savedSettings, settings).filter((key) => OWNED_APPEARANCE_KEYS.has(key)).length +
      OWNED_GENERAL_KEYS.filter((key) => (savedSettings.general?.[key] || "") !== (settings.general?.[key] || "")).length +
      ((savedSettings.general?.loginSlides ?? []).join("\n") !== (settings.general?.loginSlides ?? []).join("\n") ? 1 : 0) +
      LOGIN_SLIDE_KEYS.filter((key) => (savedSettings.general?.[key] ?? "") !== (settings.general?.[key] ?? "")).length
    : 0;
  useReportUnsavedPanel("appearance", changes > 0);

  // The preview starts at the back office's own mode and keeps its own switch from the first time the person uses it.
  const { resolvedTheme } = useTheme();
  const [chosenTheme, setTheme] = useState<PreviewTheme | null>(null);
  const previewTheme: PreviewTheme = chosenTheme ?? resolvedTheme;
  const [previewOpen, setPreviewOpen] = useState(false);
  const previewButton = useRef<HTMLButtonElement>(null);
  const [savedAt, setSavedAt] = useState<Date | null>(null);

  const busy = branding.isSaving;
  const active = useActiveGroup(GROUPS);
  // Why Save cannot save now, in a word for the bar and in a sentence for the click: the button stays pressable and says it.
  const saveWhy = !online ? t("offline.why") : null;

  const status = busy
    ? t("bar.saving")
    : changes > 0
      ? saveWhy
        ? `${t("bar.unsaved", { count: changes })} · ${saveWhy}`
        : t("bar.unsaved", { count: changes })
      : savedAt
        ? t("bar.saved", { time: clock(savedAt) })
        : t("bar.clean");

  const save = async () => {
    if (!online) return void toast.error(t("offline.toast"));
    const first = colours.firstProblem();
    if (first) {
      const field = document.getElementById(colourFieldId(first));
      field?.scrollIntoView({ block: "center" });
      field?.focus();
      return;
    }
    if (await branding.save(settings)) setSavedAt(new Date());
  };

  const discard = async () => {
    const ok = await confirm({ type: "warning", title: t("discard.title"), description: t("discard.body"), confirmText: t("discard.confirm"), cancelText: t("discard.keep") });
    if (ok) discardEdits();
  };

  const preview = (
    <LookPreview
      appearance={settings.appearance ?? {}}
      shop={{ name: settings.general?.storeName ?? "", logoUrl: settings.general?.logoUrl || undefined }}
      theme={previewTheme}
      onTheme={setTheme}
    />
  );
  const elsewhereKeys = new Set((elsewhere?.paths ?? []).map((path) => path.replace(/^appearance\./, "")));
  const isElsewhere = (key: LookColourKey) => elsewhereKeys.has(APPEARANCE_KEY[key]);

  return (
    <div className="space-y-6">
      <PageHeader title={t("page.title")} description={t("page.description")} />

      <nav aria-label={t("page.groups")} className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
        {GROUPS.map((id) => (
          <a
            key={id}
            href={`#${id}`}
            aria-current={active === id ? "location" : undefined}
            className={
              active === id
                ? "inline-flex h-10 shrink-0 items-center rounded-full border border-action bg-action-soft px-4 text-small font-medium text-action-ink outline-none focus-visible:ring-[3px] focus-visible:ring-ring-soft"
                : "inline-flex h-10 shrink-0 items-center rounded-full border border-border-strong bg-card px-4 text-small font-medium text-ink-2 outline-none hover:bg-subtle hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring-soft"
            }
          >
            {t(`groups.${id}`)}
          </a>
        ))}
      </nav>

      <div className="sticky top-(--dashboard-header-height,3.5rem) z-10 -mx-1 space-y-3 bg-background px-1 py-3">
        {/* In the sticky bar, so the lost connection stays in view wherever the page is scrolled to. */}
        {!online ? (
          <WarningBanner icon={WifiOff} title={t("offline.title")}>
            {t("offline.body")}
          </WarningBanner>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p role="status" aria-live="polite" className="min-w-0 text-caption text-ink-3">
            {status}
          </p>
          <div className="flex items-center gap-2">
            <Button ref={previewButton} type="button" variant="outline" className="xl:hidden" onClick={() => setPreviewOpen(true)}>
              {t("bar.preview")}
            </Button>
            <Button type="button" variant="ghost" className="hidden md:inline-flex" disabled={changes === 0 || busy} onClick={() => void discard()}>
              {t("bar.discard")}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="ghost" size="icon" className="md:hidden" aria-label={t("bar.more")} disabled={changes === 0 || busy}>
                  <Ellipsis aria-hidden className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => void discard()}>{t("bar.discard")}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              type="button"
              onClick={() => void save()}
              disabled={changes === 0 || busy}
              aria-disabled={saveWhy ? true : undefined}
              title={saveWhy ?? undefined}
              className="gap-1.5 aria-disabled:opacity-60"
            >
              {busy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Save aria-hidden className="size-4" />}
              {t("bar.save")}
            </Button>
          </div>
        </div>
      </div>

      {elsewhere ? (
        <WarningBanner title={t("conflict.title", { time: clock(new Date(elsewhere.at)) })}>{t("conflict.body")}</WarningBanner>
      ) : null}

      <div className="gap-8 xl:grid xl:grid-cols-[minmax(0,640px)_360px] xl:items-start xl:justify-center">
        <div className="min-w-0 space-y-8">
          <LookGroup id="logos" title={t("groups.logos")} description={t("logos.description")}>
            <BrandAssetFields general={settings.general} updateNestedField={updateNestedField} />
          </LookGroup>

          <LookGroup id="colours" title={t("groups.colours")} description={t("colours.description")}>
            <LookSubgroup title={t("colours.brand")} description={t("colours.note")}>
              <QuickThemes editor={colours} />
              <LookColourField editor={colours} colourKey="accent" label={t("fields.accent")} elsewhere={isElsewhere("accent")} />
              <LookColourField editor={colours} colourKey="brandColor" label={t("fields.brandColor")} elsewhere={isElsewhere("brandColor")} />
              <div className="space-y-1.5">
                <LookColourField editor={colours} colourKey="headerColour" label={t("fields.headerColour")} elsewhere={isElsewhere("headerColour")} />
                <p className="text-caption text-ink-3">{t("fields.headerColourNote")}</p>
              </div>
              <DarkColours editor={colours} isElsewhere={isElsewhere} />
            </LookSubgroup>

            <LookSubgroup title={t("colours.mode")} description={t("colours.modeNote")}>
              <OptionCardGroup
                label={t("colours.modeLabel")}
                value={normalizeThemeMode(settings.appearance?.theme)}
                onChange={(value) => updateNestedField("appearance.theme", value as Theme)}
                columns="grid-cols-2"
                options={[
                  { key: "light", label: t("colours.modeLight"), diagram: <ModeDiagram mode="light" /> },
                  { key: "dark", label: t("colours.modeDark"), diagram: <ModeDiagram mode="dark" /> },
                ]}
              />
            </LookSubgroup>
          </LookGroup>

          <LookGroup id="charts" title={t("groups.charts")} description={t("charts.description")}>
            <ChartColours appearance={settings.appearance} />
          </LookGroup>
        </div>

        <aside aria-label={t("preview.title")} className="hidden xl:sticky xl:top-[calc(var(--dashboard-header-height,3.5rem)+5rem)] xl:block xl:max-h-[calc(100dvh-var(--dashboard-header-height,3.5rem)-6rem)] xl:overflow-y-auto xl:overscroll-contain">
          {preview}
        </aside>
      </div>

      {previewOpen ? (
        <PreviewDrawer
          title={t("preview.title")}
          closeLabel={t("preview.close")}
          onClose={() => {
            setPreviewOpen(false);
            previewButton.current?.focus();
          }}
        >
          {preview}
        </PreviewDrawer>
      ) : null}
    </div>
  );
}

/** The group the anchor strip marks: the first of those in view, from the top of the page. */
function useActiveGroup(ids: readonly GroupId[]): GroupId {
  const [active, setActive] = useState<GroupId>(ids[0] ?? "logos");
  const key = ids.join();
  useEffect(() => {
    const sections = key.split(",").map((id) => document.getElementById(id)).filter((el): el is HTMLElement => el !== null);
    if (sections.length === 0 || typeof IntersectionObserver === "undefined") return;
    const visible = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) visible.add(entry.target.id);
          else visible.delete(entry.target.id);
        }
        const first = sections.find((section) => visible.has(section.id));
        if (first) setActive(first.id as GroupId);
      },
      { rootMargin: "-20% 0px -60% 0px" },
    );
    for (const section of sections) observer.observe(section);
    return () => observer.disconnect();
  }, [key]);
  return ids.includes(active) ? active : (ids[0] ?? "logos");
}

/** The preview as a right drawer from 768 (480 wide, no dimming) and a full-height sheet under it. */
function PreviewDrawer({ title, closeLabel, onClose, children }: { title: string; closeLabel: string; onClose: () => void; children: React.ReactNode }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(
    // In the body, so no sidebar or top bar can cut it: under the top bar (its height), over the sidebar, over the page's own layers.
    <aside
      role="complementary"
      aria-label={title}
      className="fixed bottom-0 end-0 top-(--dashboard-header-height,3.5rem) z-[45] flex w-full flex-col border-s border-border bg-popover shadow-e3 md:w-[480px] xl:hidden"
    >
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <h2 className="text-title-3 text-ink">{title}</h2>
        <Button ref={close} type="button" variant="ghost" size="icon" aria-label={closeLabel} onClick={onClose}>
          <X aria-hidden className="size-4" />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
    </aside>,
    document.body,
  );
}

/** The dark theme's accent and brand colour, closed unless one is set. */
function DarkColours({ editor, isElsewhere }: { editor: LookColourEditor; isElsewhere: (key: LookColourKey) => boolean }) {
  const t = useTranslations("admin.branding.look");
  const anySet = Boolean(editor.colours.accentDark || editor.colours.brandColorDark);
  return (
    <Accordion type="single" collapsible defaultValue={anySet ? "dark" : undefined} className="rounded-control border border-border">
      <AccordionItem value="dark" className="border-b-0">
        <AccordionTrigger className="px-4 py-3">{t("colours.darkTitle")}</AccordionTrigger>
        <AccordionContent className="px-4 pb-4">
          <div className="space-y-4 p-1">
            <p className="text-small text-ink-2">{t("colours.darkNote")}</p>
            <LookColourField editor={editor} colourKey="accentDark" label={t("fields.accentDark")} elsewhere={isElsewhere("accentDark")} />
            <LookColourField editor={editor} colourKey="brandColorDark" label={t("fields.brandColorDark")} elsewhere={isElsewhere("brandColorDark")} />
          </div>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}

/** A page in light or dark ink: the app's two appearances, each drawn in its own theme whatever the page's. */
function ModeDiagram({ mode }: { mode: "light" | "dark" }) {
  return (
    <div aria-hidden data-theme={mode} className="look-preview flex h-20 w-full flex-col gap-1 overflow-hidden rounded-md border border-(--pv-border) bg-(--pv-bg) p-2">
      <div className="h-5 rounded-sm bg-(--pv-surface-alt)" />
      <div className="grid grid-cols-3 gap-1">
        {[0, 1, 2].map((i) => (
          <span key={i} className="h-4 rounded-sm bg-(--pv-surface) ring-1 ring-(--pv-border)" />
        ))}
      </div>
    </div>
  );
}
