"use client";

import { useState, type ComponentProps } from "react";
import { useTranslations } from "next-intl";
import { Eye } from "@/components/icons/i/eye";
import { EyeOff } from "@/components/icons/i/eye-off";

import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/**
 * A password field with a show/hide button (G3), the same one sign-in has.
 * Every prop goes to the `<input>`, so it drops into a `FormControl` (whose
 * Slot hands the id and aria attributes down) exactly like `Input`.
 *
 * The button is a tab stop, as the sign-in and account toggles always were:
 * someone on a keyboard alone must be able to check what they typed. Showing
 * the password never changes its value: what is typed is what is sent. The
 * button sits at the logical end, so it moves to the left in Arabic.
 */
export function PasswordInput({
  className,
  disabled,
  ...props
}: Omit<ComponentProps<"input">, "type">) {
  const t = useTranslations();
  const [visible, setVisible] = useState(false);

  return (
    <div className="relative">
      <Input
        {...props}
        type={visible ? "text" : "password"}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        disabled={disabled}
        className={cn("pe-10", className)}
      />
      <button
        type="button"
        className="text-muted-foreground hover:text-foreground absolute inset-y-0 end-0 flex w-10 items-center justify-center disabled:pointer-events-none disabled:opacity-50"
        aria-label={visible ? t("auth.hidePassword") : t("auth.showPassword")}
        aria-pressed={visible}
        disabled={disabled}
        onClick={() => setVisible((shown) => !shown)}
      >
        {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
}
