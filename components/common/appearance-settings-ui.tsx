"use client";

import type React from "react";
import { Info } from "@/components/icons/i/info";
import { useTranslations } from "next-intl";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  buildCustomColorVars,
  normalizeColorToHex,
  readableForegroundColor,
} from "@/lib/branding/appearance-colors";

export function SettingCard({
  icon,
  label,
  checked,
  onCheckedChange,
  hasInfo,
}: {
  icon: React.ReactNode;
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  hasInfo?: boolean;
}) {
  return (
    <div
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        "cursor-pointer relative flex flex-col justify-between p-4 h-[100px] rounded-2xl border transition-all duration-200 select-none",
        checked
          ? "bg-background border-border shadow-sm"
          : "bg-muted/20 border-border/50 hover:bg-muted/40 hover:border-border",
      )}
    >
      <div className="flex items-start justify-between">
        <span
          className={cn(
            "transition-colors",
            checked ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {icon}
        </span>
        <div onClick={(e) => e.stopPropagation()}>
          <Switch
            checked={checked}
            onCheckedChange={onCheckedChange}
            className="data-[state=checked]:bg-primary"
          />
        </div>
      </div>
      <div className="flex items-end justify-between">
        <span className="font-medium text-sm">{label}</span>
        {hasInfo && <Info className="h-4 w-4 text-muted-foreground/40" />}
      </div>
    </div>
  );
}

export function SectionContainer({
  label,
  children,
  icon,
}: {
  label: string;
  children: React.ReactNode;
  icon?: React.ReactNode;
}) {
  return (
    <div className="relative p-4 pt-8 rounded-2xl border border-border/60 bg-muted/10">
      <span className="absolute -top-2.5 start-4 px-2.5 py-1 bg-action-soft text-action-ink border border-primary/25 text-[10px] font-bold uppercase rounded-full tracking-wider flex items-center gap-1 ring-4 ring-background shadow-sm">
        {icon}
        {label}
      </span>
      {children}
    </div>
  );
}

export function NavColorCard({
  variant,
  label,
  isActive,
  onClick,
}: {
  variant: "integrate" | "apparent";
  label: string;
  isActive: boolean;
  onClick: () => void;
}) {
  const isIntegrate = variant === "integrate";

  return (
    <div
      onClick={onClick}
      className={cn(
        "cursor-pointer flex items-center justify-center gap-2 h-11 rounded-2xl transition-all font-medium text-sm",
        isActive
          ? "bg-background border border-border shadow-sm text-foreground"
          : "bg-transparent border border-transparent text-muted-foreground hover:bg-muted/40",
      )}
    >
      <div
        className={cn(
          "h-6 w-6 rounded-lg border-2 flex items-start p-0.5 gap-0.5 overflow-hidden",
          isActive
            ? "border-primary/50 bg-primary/5"
            : "border-muted-foreground/30 bg-muted/50",
        )}
      >
        <div
          className={cn(
            "w-1.5 h-full rounded-sm",
            isActive
              ? "bg-primary"
              : isIntegrate
                ? "bg-primary/60"
                : "bg-muted-foreground/40",
          )}
        />
        <div className="flex-1 h-full flex flex-col gap-0.5">
          <div
            className={cn(
              "h-1/3 w-full rounded-sm",
              isActive ? "bg-primary/20" : "bg-muted-foreground/15",
            )}
          />
          <div
            className={cn(
              "flex-1 w-full rounded-sm",
              isActive ? "bg-primary/10" : "bg-muted-foreground/10",
            )}
          />
        </div>
      </div>
      <span>{label}</span>
    </div>
  );
}

/**
 * Live preview of the current brand colors. It maps the selected colors onto
 * the same CSS variables the whole app consumes (via `buildCustomColorVars`),
 * but scoped to this container — so the samples respond as colors are edited,
 * before saving, and mirror exactly how primary/secondary/accent render app
 * wide. Accent is also shown as a solid chip because its global token is a
 * subtle 12% surface tint that is otherwise easy to miss.
 */
export function ColorSystemPreview({
  primary,
  secondary,
  accent,
}: {
  primary?: string;
  secondary?: string;
  accent?: string;
}) {
  const t = useTranslations("admin.branding.preview");
  const scopedVars = buildCustomColorVars({
    primary,
    secondary,
    accent,
  }) as React.CSSProperties;
  const accentHex = normalizeColorToHex(accent);

  return (
    <div
      style={scopedVars}
      className="rounded-card bg-muted p-4"
    >
      <div className="mb-3 flex items-center gap-1.5">
        <span className="text-xs font-semibold text-foreground">{t("title")}</span>
        <span className="text-xs text-muted-foreground">
          — {t("subtitle")}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="inline-flex h-9 items-center rounded-lg bg-primary px-3.5 text-sm font-medium text-primary-foreground shadow-sm">
          {t("primary")}
        </span>
        <span className="inline-flex h-9 items-center rounded-lg bg-secondary px-3.5 text-sm font-medium text-secondary-foreground">
          {t("secondary")}
        </span>
        {accentHex ? (
          <span
            className="inline-flex h-9 items-center rounded-lg px-3.5 text-sm font-medium shadow-sm"
            style={{
              backgroundColor: accentHex,
              color: readableForegroundColor(accentHex),
            }}
          >
            {t("accent")}
          </span>
        ) : null}
        <span className="inline-flex h-9 items-center rounded-lg border border-primary/40 px-3.5 text-sm font-medium text-action-ink">
          {t("outline")}
        </span>
        <span className="text-sm font-medium text-action-ink underline underline-offset-2">
          {t("link")}
        </span>
        <span className="inline-flex h-9 items-center gap-2 rounded-lg bg-accent px-3.5 text-sm font-medium text-accent-foreground">
          <span
            className="h-2.5 w-2.5 rounded-full"
            style={{ backgroundColor: accentHex ?? "var(--accent-color)" }}
          />
          {t("accentSurface")}
        </span>
      </div>
    </div>
  );
}
