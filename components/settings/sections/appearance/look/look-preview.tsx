"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { previewStyle, type PreviewAppearance, type PreviewTheme } from "./look-preview-model";

/**
 * The live preview: Posify's own screens, drawn small. The back office, the web till and a customer's page, in plain DOM and
 * CSS (about a hundred elements, no iframe, no data but the shop's name). The draft is CSS variables on each frame's root
 * (`--pv-accent`, `--pv-brand`: look-preview-model.ts) and the neutrals are `--pv-*` (globals.css), so Light and Dark are the
 * frame's own `data-theme`, whatever the page's mode. No motion. Each frame is a picture to the screen reader: one label.
 */

/** A block of the picture: a bar standing for text or a value. */
function Bar({ className }: { className?: string }) {
  return <span className={cn("block h-1.5 rounded-full bg-(--pv-text-3)/35", className)} />;
}

function LogoMark({ logoUrl, className }: { logoUrl?: string; className?: string }) {
  return (
    <span className={cn("flex shrink-0 items-center justify-center overflow-hidden rounded-[5px] bg-(--pv-accent)", className)}>
      {logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- the shop's own picture, drawn small
        <img src={logoUrl} alt="" decoding="async" className="size-full bg-(--pv-surface) object-contain" />
      ) : (
        <span className="size-1/2 rounded-[2px] bg-(--pv-accent-on)" />
      )}
    </span>
  );
}

/** The frame: a fixed-theme screen with its own variables; the theme does not follow the back office's. */
function Frame({ label, theme, appearance, children, className }: { label: string; theme: PreviewTheme; appearance: PreviewAppearance; children: ReactNode; className?: string }) {
  return (
    <div
      role="img"
      aria-label={label}
      data-theme={theme}
      style={previewStyle(appearance, theme)}
      className={cn("look-preview relative overflow-hidden rounded-card border border-(--pv-border) bg-(--pv-bg) text-(--pv-ink)", className)}
    >
      {children}
    </div>
  );
}

function BackOffice({ theme, appearance, shop, label }: { theme: PreviewTheme; appearance: PreviewAppearance; shop: { name: string; logoUrl?: string }; label: string }) {
  const t = useTranslations("admin.branding.look.preview");
  const bars = [14, 22, 10, 28, 18, 24, 16];
  return (
    <Frame label={label} theme={theme} appearance={appearance} className="h-60">
      <div className="flex h-full">
        <div className="flex w-10 shrink-0 flex-col items-center gap-2 border-e border-(--pv-border) bg-(--pv-surface) py-2">
          <LogoMark logoUrl={shop.logoUrl} className="size-6" />
          {[0, 1, 2, 3].map((i) => (
            <span key={i} className={cn("size-4 rounded-[5px]", i === 0 ? "bg-(--pv-accent-soft) ring-1 ring-(--pv-accent)" : "bg-(--pv-text-3)/25")} />
          ))}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2 p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate text-caption font-medium">{shop.name}</span>
            <span className="inline-flex h-5 shrink-0 items-center rounded-[6px] bg-(--pv-accent) px-2 text-[10px] font-medium text-(--pv-accent-on)">{t("newSale")}</span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex flex-col gap-1 rounded-[7px] border border-(--pv-border) bg-(--pv-surface) p-1.5">
                <Bar className="w-2/3" />
                <span className={cn("block h-2 rounded-full", i === 0 ? "w-3/4 bg-(--pv-accent-ink)" : "w-1/2 bg-(--pv-text-3)/60")} />
              </div>
            ))}
          </div>
          <div className="flex min-h-0 flex-1 items-end gap-3 rounded-[7px] border border-(--pv-border) bg-(--pv-surface) p-2">
            <div className="flex h-full flex-1 items-end gap-1">
              {bars.map((height, i) => (
                <span key={i} className="flex-1 rounded-t-[2px]" style={{ height: `${height * 3}%`, backgroundColor: `var(--pv-chart-${(i % 3) + 1})` }} />
              ))}
            </div>
            <div className="flex w-16 flex-col gap-1.5">
              <span className="inline-flex h-4 items-center rounded-full bg-(--pv-accent-soft) px-1.5 text-[9px] font-medium text-(--pv-accent-ink)">{t("chosen")}</span>
              <span className="text-[10px] font-medium text-(--pv-accent-ink) underline">{t("link")}</span>
              <Bar className="w-full" />
            </div>
          </div>
        </div>
      </div>
    </Frame>
  );
}

function WebTill({ theme, appearance, label }: { theme: PreviewTheme; appearance: PreviewAppearance; label: string }) {
  const t = useTranslations("admin.branding.look.preview");
  return (
    <Frame label={label} theme={theme} appearance={appearance} className="h-52">
      <div className="flex h-full flex-col gap-2 p-2">
        <div className="flex gap-1.5">
          {[0, 1, 2, 3].map((i) => (
            <span key={i} className={cn("h-4 rounded-full", i === 0 ? "w-10 bg-(--pv-accent)" : "w-8 bg-(--pv-text-3)/25")} />
          ))}
        </div>
        <div className="flex min-h-0 flex-1 gap-2">
          <div className="grid flex-1 grid-cols-3 grid-rows-2 gap-1.5">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className={cn("flex flex-col justify-end gap-1 rounded-[7px] border bg-(--pv-surface) p-1.5", i === 1 ? "border-(--pv-accent)" : "border-(--pv-border)")}>
                <Bar className="w-3/4" />
                <Bar className="w-1/2 bg-(--pv-accent-ink)" />
              </div>
            ))}
          </div>
          <div className="flex w-20 shrink-0 flex-col justify-end gap-1.5 rounded-[7px] border border-(--pv-border) bg-(--pv-surface) p-1.5">
            {[0, 1].map((i) => (
              <Bar key={i} className="w-full" />
            ))}
            <span className="flex h-6 items-center justify-center rounded-[6px] bg-(--pv-accent) text-[10px] font-medium text-(--pv-accent-on)">{t("pay")}</span>
          </div>
        </div>
      </div>
    </Frame>
  );
}

function CustomerPage({ theme, appearance, shop, label }: { theme: PreviewTheme; appearance: PreviewAppearance; shop: { name: string; logoUrl?: string }; label: string }) {
  const t = useTranslations("admin.branding.look.preview");
  return (
    <Frame label={label} theme={theme} appearance={appearance} className="h-36">
      <div className="flex h-full flex-col">
        <div className="flex items-center gap-2 border-b border-(--pv-border) bg-(--pv-surface) px-2 py-1.5">
          <LogoMark logoUrl={shop.logoUrl} className="size-5" />
          <span className="min-w-0 truncate text-caption font-medium">{shop.name}</span>
        </div>
        <div className="flex flex-1 flex-col items-start justify-center gap-2 p-3">
          <Bar className="w-2/3" />
          <Bar className="w-1/2" />
          <span className="inline-flex h-6 items-center rounded-[6px] bg-(--pv-brand) px-3 text-[10px] font-medium text-(--pv-brand-on)">{t("emailButton")}</span>
        </div>
      </div>
    </Frame>
  );
}

/** The preview column: a switch for the theme, then the back office, the web till and a customer page. */
export function LookPreview({
  appearance,
  shop,
  theme,
  onTheme,
}: {
  appearance: PreviewAppearance;
  shop: { name: string; logoUrl?: string };
  theme: PreviewTheme;
  onTheme: (theme: PreviewTheme) => void;
}) {
  const t = useTranslations("admin.branding.look.preview");
  const themeName = t(theme === "dark" ? "dark" : "light");
  return (
    <div className="space-y-4" data-testid="look-preview">
      <Tabs value={theme} onValueChange={(value) => onTheme(value as PreviewTheme)}>
        <TabsList className="w-full" aria-label={t("themeLabel")}>
          <TabsTrigger value="light">{t("light")}</TabsTrigger>
          <TabsTrigger value="dark">{t("dark")}</TabsTrigger>
        </TabsList>
      </Tabs>
      <section className="space-y-1.5">
        <h3 className="text-caption font-medium text-ink-2">{t("backOffice")}</h3>
        <BackOffice theme={theme} appearance={appearance} shop={shop} label={t("backOfficeLabel", { theme: themeName })} />
      </section>
      <section className="space-y-1.5">
        <h3 className="text-caption font-medium text-ink-2">{t("till")}</h3>
        <WebTill theme={theme} appearance={appearance} label={t("tillLabel", { theme: themeName })} />
      </section>
      <section className="space-y-1.5">
        <h3 className="text-caption font-medium text-ink-2">{t("customer")}</h3>
        <CustomerPage theme={theme} appearance={appearance} shop={shop} label={t("customerLabel", { theme: themeName })} />
      </section>
      <p className="text-caption text-ink-3">{t("caption")}</p>
    </div>
  );
}
