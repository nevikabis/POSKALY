"use client";

import * as React from "react";
import { Check } from "@/components/icons/i/check";
import { Copy } from "@/components/icons/i/copy";
import { Eye } from "@/components/icons/i/eye";
import { EyeOff } from "@/components/icons/i/eye-off";
import { cn } from "@/lib/utils";
import { Button, PlainButton } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { WarningBanner } from "@/components/ui/warning-banner";
import { useKitText } from "./kit-text";

/** Copy to the clipboard; false when the browser refuses (the caller then selects the text for the person). */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * K5 SecretReveal (the block): the secret in a read-only mono field with a Copy button that turns into "Copied" for two
 * seconds. The secret lives only in the caller's state; this block never stores it.
 */
export function SecretReveal({
  secret,
  label,
  meta,
  mode,
  onCopied,
  loading = false,
  className,
}: {
  secret: string;
  label: string;
  /** Non-secret lines under the field: "Key ID  key_01H...". */
  meta?: { label: string; value: string }[];
  mode?: "test" | "live";
  onCopied?: () => void;
  loading?: boolean;
  className?: string;
}) {
  const k = useKitText();
  const [copied, setCopied] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const field = React.useRef<HTMLInputElement>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const copy = async () => {
    const ok = await copyText(secret);
    if (!ok) {
      setFailed(true);
      field.current?.select();
      return;
    }
    setFailed(false);
    setCopied(true);
    onCopied?.();
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div data-slot="secret-reveal" className={cn("space-y-3", className)}>
      <div>
        <label htmlFor="secret-reveal-field" className="mb-1 block text-small font-medium">
          {label}
        </label>
        {loading ? (
          <Skeleton className="h-10 w-full rounded-lg" />
        ) : (
          <div className="flex h-10 items-center gap-2 rounded-lg border border-border-strong bg-subtle ps-3 pe-1">
            <input
              ref={field}
              id="secret-reveal-field"
              readOnly
              autoComplete="off"
              data-private
              value={secret}
              onFocus={(event) => event.currentTarget.select()}
              className="min-w-0 flex-1 bg-transparent font-mono text-small leading-5 outline-none"
            />
            <Button variant="secondary" size="sm" onClick={copy} className="shrink-0">
              {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
              <span aria-live="polite">{copied ? k("secret.copied") : k("secret.copy")}</span>
            </Button>
          </div>
        )}
        {failed ? (
          <p role="alert" className="mt-1 text-caption text-status-danger-ink">
            {k("secret.copyFailed")}
          </p>
        ) : null}
      </div>
      {meta || mode ? (
        <dl className="space-y-1 text-caption text-ink-2">
          {(meta ?? []).map((line) => (
            <div key={line.label} className="flex gap-2">
              <dt className="text-ink-3">{line.label}</dt>
              <dd className="font-mono">{line.value}</dd>
            </div>
          ))}
          {mode ? (
            <div className="flex items-center gap-2">
              <span aria-hidden className={cn("size-2 rounded-full", mode === "live" ? "bg-status-success" : "bg-status-warning")} />
              <span>{mode === "live" ? k("secret.live") : k("secret.test")}</span>
            </div>
          ) : null}
        </dl>
      ) : null}
    </div>
  );
}

/**
 * K5 SecretRevealDialog: the only time a key can be seen. Done is enabled once the secret is copied or the box ticked;
 * leaving early asks first, and the secret is dropped when the dialog closes.
 */
export function SecretRevealDialog({
  title,
  thing,
  secret,
  meta,
  mode,
  open,
  onDone,
  creating = false,
  createError,
  onRetry,
}: {
  /** "Copy your API key". */
  title: string;
  /** "key": the noun in "I have saved this key somewhere safe". */
  thing: string;
  secret: string;
  meta?: { label: string; value: string }[];
  mode?: "test" | "live";
  open: boolean;
  onDone: () => void;
  creating?: boolean;
  createError?: boolean;
  onRetry?: () => void;
}) {
  const k = useKitText();
  const [copied, setCopied] = React.useState(false);
  const [saved, setSaved] = React.useState(false);
  const [leaving, setLeaving] = React.useState(false);
  const ready = copied || saved;

  React.useEffect(() => {
    if (!open) {
      setCopied(false);
      setSaved(false);
      setLeaving(false);
    }
  }, [open]);

  const requestClose = (next: boolean) => {
    if (next) return;
    if (ready) onDone();
    else setLeaving(true);
  };

  return (
    <Dialog open={open} onOpenChange={requestClose}>
      <DialogContent data-slot="secret-reveal-dialog" className="max-sm:top-auto max-sm:bottom-0 max-sm:max-w-full max-sm:translate-y-0 max-sm:rounded-b-none sm:max-w-[520px]">
        {leaving ? (
          <>
            <DialogHeader>
              <DialogTitle>{k("secret.leaveTitle", { thing })}</DialogTitle>
              <DialogDescription>{k("secret.leaveBody")}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="secondary" onClick={() => setLeaving(false)}>
                {k("secret.goBack")}
              </Button>
              <Button variant="destructive" onClick={onDone}>
                {k("secret.closeAnyway")}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>{k("secret.onlyTime", { thing })}</DialogDescription>
            </DialogHeader>
            <WarningBanner>{k("secret.notAgain")}</WarningBanner>
            {createError ? (
              <p role="alert" className="text-small text-status-danger-ink">
                {k("secret.createFailed", { thing })}{" "}
                {onRetry ? (
                  <Button variant="link" onClick={onRetry}>
                    {k("common.tryAgain")}
                  </Button>
                ) : null}
              </p>
            ) : (
              <SecretReveal secret={secret} label={title} meta={meta} mode={mode} loading={creating} onCopied={() => setCopied(true)} />
            )}
            <label className="flex items-center gap-2 text-small">
              <Checkbox checked={saved} onCheckedChange={setSaved} disabled={creating || createError} />
              {k("secret.saved", { thing })}
            </label>
            <DialogFooter>
              <Button disabled={!ready} onClick={onDone}>
                {k("secret.done")}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * K5 MaskedSecret: a stored secret in lists and records: its prefix and last four in mono, no reveal. A publishable
 * (not secret) value may pass `revealable` and `value` for an eye toggle.
 */
export function MaskedSecret({
  prefix,
  last4,
  revealable = false,
  value,
  className,
}: {
  prefix: string;
  last4: string;
  revealable?: boolean;
  value?: string;
  className?: string;
}) {
  const k = useKitText();
  const [shown, setShown] = React.useState(false);
  const canReveal = revealable && value !== undefined;
  return (
    <span data-slot="masked-secret" className={cn("inline-flex items-center gap-1.5 font-mono text-small text-ink-2", className)}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span>{shown && value ? value : `${prefix}…${last4}`}</span>
        </TooltipTrigger>
        <TooltipContent>{k("secret.shownOnce")}</TooltipContent>
      </Tooltip>
      {canReveal ? (
        <PlainButton
          type="button"
          aria-label={shown ? k("secret.hide") : k("secret.show")}
          aria-pressed={shown}
          onClick={() => setShown((on) => !on)}
          className="rounded-full p-1 text-ink-3 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring-soft"
        >
          {shown ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
        </PlainButton>
      ) : null}
    </span>
  );
}
