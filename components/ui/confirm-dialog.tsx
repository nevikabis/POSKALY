"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import * as AlertDialogPrimitive from "@radix-ui/react-alert-dialog";
import { useTranslations } from "next-intl";
import { useCloseLabel } from "@/hooks/use-close-label";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Info } from "@/components/icons/i/info";
import { HelpCircle } from "@/components/icons/i/help-circle";
import { Loader2 } from "@/components/icons/i/loader-2";
import { X } from "@/components/icons/i/x";

/**
 * Confirmation Dialog Types
 */
type ConfirmationType = "danger" | "warning" | "info" | "question";

type ButtonVariant =
  | "default"
  | "destructive"
  | "outline"
  | "secondary"
  | "ghost"
  | "link";

export interface ConfirmationOptions {
  type?: ConfirmationType;
  title: string;
  description: string;
  /** Optional extra content under the description (a list of what changes). */
  details?: ReactNode;
  confirmText?: string;
  cancelText?: string;
  /** Preferred — maps directly to Button variant */
  confirmVariant?: ButtonVariant;
  /** Alias kept for backward-compat (callers that pass `variant`) */
  variant?: ButtonVariant;
  /**
   * A word the person must type, exactly, before Confirm turns on (a typed
   * confirm for an action that cannot be undone). Absent: nothing changes.
   */
  typeToConfirm?: string;
}

/**
 * Style config per type
 */
const typeConfig: Record<
  ConfirmationType,
  {
    icon: ReactNode;
    iconBg: string;
    accentBorder: string;
  }
> = {
  danger: {
    icon: <Trash2 className="size-5 text-status-danger-ink" />,
    iconBg: "bg-status-danger-soft",
    accentBorder: "",
  },
  warning: {
    icon: <AlertTriangle className="size-5 text-status-warning-ink" />,
    iconBg: "bg-status-warning-soft",
    accentBorder: "",
  },
  info: {
    icon: <Info className="size-5 text-status-info-ink" />,
    iconBg: "bg-status-info-soft",
    accentBorder: "",
  },
  question: {
    icon: <HelpCircle className="size-5 text-action-ink" />,
    iconBg: "bg-action-soft",
    accentBorder: "",
  },
};

/**
 * The confirmation dialog. `ConfirmationProvider` renders it for
 * `useConfirmation()`; a screen that keeps its own state (a `loading` confirm
 * button, extra content) renders it directly.
 */
interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  onCancel?: () => void;
  type?: ConfirmationType;
  title: string;
  description: string;
  confirmText?: string;
  cancelText?: string;
  confirmVariant?: ButtonVariant;
  variant?: ButtonVariant;
  loading?: boolean;
  /** The word to type before Confirm turns on; see `ConfirmationOptions`. */
  typeToConfirm?: string;
  /** Optional extra content between the description and the buttons. */
  children?: ReactNode;
}

const TYPED_CONFIRM_KEY = "ui.confirmDialog.typeToConfirm";

/**
 * "To confirm, type <word> below." in the page's language, the word in bold. English where the catalogue lacks the key
 * or none is provided (a kit test), the way `useCloseLabel` falls back.
 */
function useTypedConfirmLabel(word: string): ReactNode {
  const bold = (text: ReactNode) => <strong className="font-semibold text-foreground">{text}</strong>;
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks -- the hook runs on every render: it only throws, the same way each time, when no provider is mounted.
    const t = useTranslations();
    if (t.has(TYPED_CONFIRM_KEY)) return t.rich(TYPED_CONFIRM_KEY, { word, strong: bold });
  } catch {
    // No provider: the English below.
  }
  return <>To confirm, type {bold(word)} below.</>;
}

export function ConfirmDialog({
  open,
  onOpenChange,
  onConfirm,
  onCancel,
  type = "question",
  title,
  description,
  confirmText = "Confirm",
  cancelText = "Cancel",
  confirmVariant,
  variant,
  loading = false,
  typeToConfirm,
  children,
}: ConfirmDialogProps) {
  const btnVariant =
    confirmVariant || variant || (type === "danger" ? "destructive" : "default");
  const config = typeConfig[type];
  const [typed, setTyped] = useState("");
  const typedId = useId();
  const closeLabel = useCloseLabel();
  const typedLabel = useTypedConfirmLabel(typeToConfirm ?? "");
  // A closed dialog forgets what was typed: the next ask starts empty.
  useEffect(() => {
    if (!open) setTyped("");
  }, [open]);
  const needsTyping = typeToConfirm !== undefined && typeToConfirm !== "";
  const typedRight = !needsTyping || typed === typeToConfirm;

  const handleCancel = () => {
    onCancel?.();
    onOpenChange(false);
  };

  return (
    <AlertDialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialogPrimitive.Portal>
        {/* Above the Sheet (z-80 overlay, z-90 content): a confirm opened from a
            drawer must sit on top of it, or its buttons cannot be clicked. */}
        <AlertDialogPrimitive.Overlay className="fixed inset-0 z-[100] bg-scrim data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <AlertDialogPrimitive.Content
          className={cn(
            "fixed top-[50%] left-[50%] z-[100] w-full max-w-md translate-x-[-50%] translate-y-[-50%]",
            // Web glow-up (DESIGN §4.8; Miro M6): the modal's corners and shadow, the kind told by its icon disc.
            "rounded-sheet border border-border bg-popover shadow-e3",
            "data-[state=open]:animate-in data-[state=closed]:animate-out",
            "data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
            "data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95",
            "data-[state=closed]:slide-out-to-left-1/2 data-[state=closed]:slide-out-to-top-[48%]",
            "data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%]",
            "duration-200",
            config.accentBorder,
          )}
        >
          <button
            onClick={handleCancel}
            disabled={loading}
            className="absolute end-3 top-3 flex size-8 items-center justify-center rounded-full text-ink-3 outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring-soft"
          >
            <X className="size-4" />
            <span className="sr-only">{closeLabel}</span>
          </button>

          <div className="p-6 pb-0">
            <div className="flex flex-col items-center text-center">
              <div
                className={cn(
                  "flex h-12 w-12 items-center justify-center rounded-full",
                  config.iconBg,
                )}
              >
                {config.icon}
              </div>
              <AlertDialogPrimitive.Title className="mt-4 text-title-2 text-foreground">
                {title}
              </AlertDialogPrimitive.Title>
              <AlertDialogPrimitive.Description className="mt-2 max-w-[340px] text-small leading-relaxed text-ink-2">
                {description}
              </AlertDialogPrimitive.Description>
              {children ? (
                <div className="mt-4 w-full text-start">{children}</div>
              ) : null}
              {needsTyping ? (
                <div className="mt-4 w-full text-start">
                  <label
                    htmlFor={typedId}
                    className="mb-2 block text-small text-ink-2"
                  >
                    {typedLabel}
                  </label>
                  <Input
                    id={typedId}
                    value={typed}
                    onChange={(event) => setTyped(event.target.value)}
                    disabled={loading}
                    autoComplete="off"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    className="font-mono"
                    data-slot="typed-confirm"
                  />
                </div>
              ) : null}
            </div>
          </div>

          <div className="flex items-center gap-3 p-6">
            <Button
              variant="outline"
              className="flex-1"
              onClick={handleCancel}
              disabled={loading}
            >
              {cancelText}
            </Button>
            <Button
              variant={btnVariant}
              className="flex-1"
              onClick={onConfirm}
              disabled={loading || !typedRight}
            >
              {loading &&<Loader2 className="me-2 h-4 w-4 animate-spin" />}
              {confirmText}
            </Button>
          </div>
        </AlertDialogPrimitive.Content>
      </AlertDialogPrimitive.Portal>
    </AlertDialogPrimitive.Root>
  );
}
