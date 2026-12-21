"use client";

import dynamic from "next/dynamic";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import type { ExternalToast } from "sonner";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { XCircle } from "@/components/icons/i/x-circle";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { Info } from "@/components/icons/i/info";
import { Loader2 } from "@/components/icons/i/loader-2";
import { useTheme } from "@/providers/theme-provider";
import { useWhenIdle } from "@/hooks/use-idle-preload";
import { trackFocus } from "@/hooks/use-return-focus";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type ToastType = "success" | "error" | "warning" | "info" | "loading";

interface ToastOptions {
  /** Optional secondary line below the main message */
  description?: string;
  /** Auto-dismiss duration in ms */
  duration?: number;
  /** Action button (e.g. Undo) */
  action?: {
    label: string;
    onClick: () => void;
  };
  /** Control toast identity for updates / deduplication */
  id?: string | number;
}

interface CrudToastOptions {
  duration?: number;
  description?: string;
  /** Show an Undo action button (primarily for delete operations) */
  undo?: () => void;
}

interface FromResponseOptions {
  /** Override success message from the API response */
  successMessage?: string;
  /** Override error message from the API response */
  errorMessage?: string;
}

// ---------------------------------------------------------------------------
// Icons
// ---------------------------------------------------------------------------

const ICON_CLASS = "size-4 shrink-0";

const ToastIcons: Record<ToastType, ReactNode> = {
  success: <CheckCircle2 className={`${ICON_CLASS} text-status-success`} />,
  error: <XCircle className={`${ICON_CLASS} text-status-danger`} />,
  warning: <AlertTriangle className={`${ICON_CLASS} text-status-warning`} />,
  info: <Info className={`${ICON_CLASS} text-status-info`} />,
  loading: <Loader2 className={`${ICON_CLASS} text-action-ink animate-spin`} />,
};

// ---------------------------------------------------------------------------
// Sonner, on demand
// ---------------------------------------------------------------------------

// Sonner and its toaster were 35 KB of every page's first-load JavaScript, for
// a message most page views never show. The toaster mounts once the page is
// idle, or at the first toast if that comes sooner; a toast asked for before
// it listens waits for it.
type Sonner = typeof import("sonner");

const ToastHost = dynamic(
  () => import("./toast-host").then((module) => module.ToastHost),
  { ssr: false },
);

let sonner: Sonner | null = null;
let waiting: Array<(module: Sonner) => void> = [];

// Whether the toaster should be mounted: an external store the provider reads.
let toasterWanted = false;
const toasterListeners = new Set<() => void>();
function wantToaster() {
  if (toasterWanted) return;
  toasterWanted = true;
  for (const listener of toasterListeners) listener();
}
function subscribeToToaster(listener: () => void) {
  toasterListeners.add(listener);
  return () => {
    toasterListeners.delete(listener);
  };
}

// Where the toaster sits (W4.4, D-269). A page's toasts sit at the end corner of the screen (bottom right, bottom
// left in Arabic). The till's cart and its Checkout button sit there, and Sonner holds a toast open while the pointer
// is on it, so a success toast over Checkout stayed for as long as a cashier tapped it: the till's toasts sit at the
// start corner instead, over the product grid, past the rail (--till-toast-inset, packages/ui/src/app/globals.css).
export type ToasterPlacement = "page" | "till";
let toasterPlacement: ToasterPlacement = "page";
const placementListeners = new Set<() => void>();
function setToasterPlacement(next: ToasterPlacement) {
  if (toasterPlacement === next) return;
  toasterPlacement = next;
  for (const listener of placementListeners) listener();
}
function subscribeToPlacement(listener: () => void) {
  placementListeners.add(listener);
  return () => {
    placementListeners.delete(listener);
  };
}

/** The till calls this while it is on screen: its toasts then sit where they cover no action. */
export function useToasterPlacement(placement: ToasterPlacement) {
  useEffect(() => {
    setToasterPlacement(placement);
    return () => setToasterPlacement("page");
  }, [placement]);
}

function show(message: string, options: ExternalToast) {
  if (sonner) {
    sonner.toast(message, options);
    return;
  }
  waiting.push((module) => module.toast(message, options));
  wantToaster();
}

function toasterReady(module: Sonner) {
  sonner = module;
  const queued = waiting;
  waiting = [];
  for (const send of queued) send(module);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildAction(options?: ToastOptions | CrudToastOptions) {
  if (!options) return undefined;

  // CrudToastOptions has `undo`
  if ("undo" in options && options.undo) {
    return { label: "Undo", onClick: options.undo };
  }

  // ToastOptions has `action`
  if ("action" in options && options.action) {
    return { label: options.action.label, onClick: options.action.onClick };
  }

  return undefined;
}

// ---------------------------------------------------------------------------
// Toast API
// ---------------------------------------------------------------------------

export const toast = {
  // ── Base methods (backward-compatible) ──────────────────────────────────

  success: (message: string, options?: ToastOptions) => {
    show(message, {
      duration: options?.duration ?? 4000,
      icon: ToastIcons.success,
      description: options?.description,
      className: "toast-success",
      action: buildAction(options),
      id: options?.id,
    });
  },

  error: (message: string, options?: ToastOptions) => {
    show(message, {
      duration: options?.duration ?? 5000,
      icon: ToastIcons.error,
      description: options?.description,
      className: "toast-error",
      action: buildAction(options),
      id: options?.id,
    });
  },

  warning: (message: string, options?: ToastOptions) => {
    show(message, {
      duration: options?.duration ?? 4000,
      icon: ToastIcons.warning,
      description: options?.description,
      className: "toast-warning",
      action: buildAction(options),
      id: options?.id,
    });
  },

  info: (message: string, options?: ToastOptions) => {
    show(message, {
      duration: options?.duration ?? 4000,
      icon: ToastIcons.info,
      description: options?.description,
      className: "toast-info",
      action: buildAction(options),
      id: options?.id,
    });
  },

  /** Takes a toast off the screen by the `id` it was shown with (one that outlives the screen it spoke for). */
  dismiss: (id: string | number) => {
    if (sonner) {
      sonner.toast.dismiss(id);
      return;
    }
    waiting.push((module) => module.toast.dismiss(id));
  },

  loading: (message: string, options?: Omit<ToastOptions, "duration">) => {
    show(message, {
      duration: Infinity,
      icon: ToastIcons.loading,
      description: options?.description,
      className: "toast-loading",
      id: options?.id,
    });
  },

  // ── CRUD helpers ────────────────────────────────────────────────────────

  created: (resource: string, options?: CrudToastOptions) => {
    show(`${resource} created successfully`, {
      duration: options?.duration ?? 4000,
      icon: ToastIcons.success,
      description: options?.description,
      className: "toast-success",
      action: buildAction(options),
    });
  },

  updated: (resource: string, options?: CrudToastOptions) => {
    show(`${resource} updated successfully`, {
      duration: options?.duration ?? 4000,
      icon: ToastIcons.success,
      description: options?.description,
      className: "toast-success",
      action: buildAction(options),
    });
  },

  deleted: (resource: string, options?: CrudToastOptions) => {
    show(`${resource} deleted`, {
      duration: options?.undo ? 6000 : (options?.duration ?? 4000),
      icon: ToastIcons.success,
      description: options?.description,
      className: "toast-success",
      action: buildAction(options),
    });
  },

  saved: (resource?: string, options?: CrudToastOptions) => {
    const message = resource ? `${resource} saved` : "Changes saved";
    show(message, {
      duration: options?.duration ?? 3000,
      icon: ToastIcons.success,
      description: options?.description,
      className: "toast-success",
      action: buildAction(options),
    });
  },

  // ── API response helper ─────────────────────────────────────────────────

  fromResponse: (
    response: { success: boolean; message?: string; error?: string },
    options?: FromResponseOptions,
  ) => {
    if (response.success) {
      const message =
        options?.successMessage || response.message || "Operation completed";
      toast.success(message);
    } else {
      const message =
        options?.errorMessage ||
        response.error ||
        response.message ||
        "Something went wrong";
      toast.error(message);
    }
  },
};

// ---------------------------------------------------------------------------
// Toast Provider — mount once in root layout
// ---------------------------------------------------------------------------

export function ToastProvider() {
  // Pass a concrete theme, never "system": Sonner's "system" value makes it run
  // its own `prefers-color-scheme` listener, which would render dark toasts on
  // a light page for anyone whose OS is set to dark.
  const { resolvedTheme } = useTheme();
  const wanted = useSyncExternalStore(
    subscribeToToaster,
    () => toasterWanted,
    () => false,
  );
  useWhenIdle(wanted ? null : wantToaster);
  // The root layout mounts this once: from then on focus is watched, for the dialogs that give it back (use-return-focus.ts).
  useEffect(() => trackFocus(), []);
  const placement = useSyncExternalStore(
    subscribeToPlacement,
    () => toasterPlacement,
    () => "page" as const,
  );
  // The toaster mounts on the client only (after `wanted`), so the document's direction is there to read.
  const rtl = typeof document !== "undefined" && document.documentElement.dir === "rtl";
  const atStart = placement === "till";
  const position = (rtl ? !atStart : atStart) ? "bottom-left" : "bottom-right";
  const offset = atStart ? { bottom: 16, [position === "bottom-left" ? "left" : "right"]: "var(--till-toast-inset, 1rem)" } : undefined;

  // A modal dialog (Radix, through `aria-hidden`) hides from assistive
  // technology every part of the page that holds no live region at the moment
  // it opens, and leaves what holds one. The toaster mounts late (when idle, or
  // at the first toast), so a dialog that opened before it would have hidden
  // the app around the place the toaster then mounts into, and a refusal
  // toasted from the dialog would be on screen but unheard and out of reach of
  // a role query. This region is always there: `aria-live="off"` announces
  // nothing itself (the toaster's own region, polite, inside it does) and is
  // what the dialog looks for. `display: contents` keeps it out of the layout.
  return (
    <div aria-live="off" className="contents" data-toast-region="">
      {wanted ? (
        <ToastHost
          onReady={toasterReady}
          theme={resolvedTheme}
          position={position}
          offset={offset}
          dir={rtl ? "rtl" : "ltr"}
          expand={false}
          closeButton
          gap={8}
          toastOptions={{
            className: "",
            // A modal dialog also sets `pointer-events: none` on the page
            // behind it, the toasts included: a toast's button (the refusal's
            // "Set up two-step") must stay pressable while the dialog is open.
            style: { pointerEvents: "auto" },
          }}
          style={
            {
              "--normal-bg": "var(--popover)",
              "--normal-text": "var(--popover-foreground)",
              "--normal-border": "var(--border)",
              "--border-radius": "var(--radius)",
            } as React.CSSProperties
          }
        />
      ) : null}
    </div>
  );
}
