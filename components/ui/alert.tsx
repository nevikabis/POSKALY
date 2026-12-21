import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { Info } from "@/components/icons/i/info";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import type { LucideIcon } from "@/components/icons/types";
import { cn } from "@/lib/utils";

/**
 * Alerts (DESIGN 4.4, P3): a status family gives the soft fill, the ink words and the line edge, and a
 * leading icon. `default` stays the plain card look; `destructive` is the danger family. A caller that
 * already puts its own <svg> first keeps working (the icon is positioned by the same rule).
 */
const alertVariants = cva(
  "relative w-full rounded-control border px-4 py-3 text-small [&>svg]:absolute [&>svg]:start-4 [&>svg]:top-3.5 [&>svg]:size-4 [&>svg~*]:ps-7",
  {
    variants: {
      variant: {
        default: "bg-card text-foreground border-border [&>svg]:text-ink-2",
        neutral:
          "bg-status-neutral-soft text-status-neutral-ink border-status-neutral-line [&>svg]:text-status-neutral-ink",
        info: "bg-status-info-soft text-status-info-ink border-status-info-line [&>svg]:text-status-info-ink",
        success:
          "bg-status-success-soft text-status-success-ink border-status-success-line [&>svg]:text-status-success-ink",
        warning:
          "bg-status-warning-soft text-status-warning-ink border-status-warning-line [&>svg]:text-status-warning-ink",
        danger:
          "bg-status-danger-soft text-status-danger-ink border-status-danger-line [&>svg]:text-status-danger-ink",
        destructive:
          "bg-status-danger-soft text-status-danger-ink border-status-danger-line [&>svg]:text-status-danger-ink",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
);

type AlertVariant = NonNullable<VariantProps<typeof alertVariants>["variant"]>;

/** The icon a status variant shows by itself; `default` and `destructive` show none unless `icon` is given. */
const AUTO_ICONS: Partial<Record<AlertVariant, LucideIcon>> = {
  neutral: Info,
  info: Info,
  success: CircleCheck,
  warning: TriangleAlert,
  danger: CircleAlert,
};

type AlertProps = React.HTMLAttributes<HTMLDivElement> &
  VariantProps<typeof alertVariants> & {
    /** Replace the leading icon; `null` hides it. */
    icon?: LucideIcon | null;
  };

const Alert = React.forwardRef<HTMLDivElement, AlertProps>(
  ({ className, variant, icon, children, ...props }, ref) => {
    const Icon =
      icon === null ? null : (icon ?? AUTO_ICONS[variant ?? "default"] ?? null);
    return (
      <div
        ref={ref}
        role="alert"
        className={cn(alertVariants({ variant }), className)}
        {...props}
      >
        {Icon ? (
          <>
            <Icon aria-hidden />
            <div className="min-w-0">{children}</div>
          </>
        ) : (
          children
        )}
      </div>
    );
  }
);
Alert.displayName = "Alert";

const AlertTitle = React.forwardRef<
  HTMLParagraphElement,
  React.HTMLAttributes<HTMLHeadingElement>
>(({ className, ...props }, ref) => (
  <h5
    ref={ref}
    className={cn("mb-0.5 text-small font-semibold leading-snug", className)}
    {...props}
  />
));
AlertTitle.displayName = "AlertTitle";

const AlertDescription = React.forwardRef<
  HTMLParagraphElement,
  React.HTMLAttributes<HTMLParagraphElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn("text-small [&_p]:leading-relaxed", className)}
    {...props}
  />
));
AlertDescription.displayName = "AlertDescription";

export { Alert, AlertTitle, AlertDescription };
