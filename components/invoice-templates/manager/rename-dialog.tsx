"use client";

/**
 * Rename a template: one name field, its error beside it (a taken name is
 * the server's answer), Save and Cancel. posify has no shared input dialog,
 * so this is the small one main-app's `InputDialog` was used for.
 */
import { useId } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { TEMPLATE_LIMITS } from "@/lib/invoice-templates/types";

export interface RenameDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  onSubmit: () => void;
  submitText: string;
  cancelText: string;
  loading?: boolean;
  error?: string;
}

export function RenameDialog({ open, onOpenChange, title, label, value, onValueChange, onSubmit, submitText, cancelText, loading, error }: RenameDialogProps) {
  const id = useId();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <div className="space-y-1.5">
            <label htmlFor={`${id}-name`} className="text-sm font-medium">
              {label}
            </label>
            <Input
              id={`${id}-name`}
              value={value}
              maxLength={TEMPLATE_LIMITS.nameLength}
              onChange={(event) => onValueChange(event.target.value)}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? `${id}-error` : undefined}
              disabled={loading}
              autoFocus
            />
            {error && (
              <p id={`${id}-error`} className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={loading}>
              {cancelText}
            </Button>
            <Button type="submit" disabled={loading}>
              {loading && <Loader2 aria-hidden className="animate-spin" />}
              {submitText}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
