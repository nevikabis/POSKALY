import type { ReactNode } from "react";
import { setRequestLocale } from "next-intl/server";

interface LayoutProps {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}

export const dynamic = "force-dynamic";

/**
 * rst-t6 (posmic (qr)/layout.tsx): the guests' public pages, a table's QR menu, signed out. No staff shell or session: the
 * table's code is the only key. A browser too old for the styles reads the plain notice; a current one hides it.
 */
export default async function GuestPagesLayout({ children, params }: LayoutProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  return (
    <>
      <style>{"@supports (color: oklch(0 0 0)) { .guest-old-browser { display: none !important; } }"}</style>
      <div
        className="guest-old-browser"
        role="alert"
        style={{ margin: "16px", padding: "16px", border: "1px solid #d4d4d4", borderRadius: "12px", background: "#fff8e1", color: "#1f1f1f", fontFamily: "sans-serif", fontSize: "16px", lineHeight: 1.45 }}
      >
        <strong style={{ display: "block", fontSize: "18px", marginBottom: "6px" }}>Please update your browser</strong>
        This menu needs a newer browser. Update it, or ask a member of staff to take your order.
      </div>
      <main className="min-h-svh bg-muted/30">{children}</main>
    </>
  );
}
