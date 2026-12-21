import { setRequestLocale } from "next-intl/server";
import { AuthSheetFrame } from "@/components/auth/auth-sheet-frame";
import { AuthPageBrand } from "@/components/auth/auth-page-brand";
import { getPublicSettingsPayload } from "@/lib/settings/public-settings";
import "@/components/auth/auth-frame.css";

interface LayoutProps {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}

export const dynamic = "force-dynamic";

/**
 * Sign-in, forgot password and reset password: one card in the sign-in frame (components/auth/auth-sheet-frame.tsx): the
 * the business's own sign-in pictures (Settings → Branding → Logos) beside the form, or the form alone when it set none. From
 * the public settings, so the page never hardcodes a brand. On a phone the panel is left out and the business's name and logo
 * stand above the form instead.
 *
 * WD1: the stage sets the pages' scale: its fields a size up from the back office's (2.75rem) and its main button taller still (3.2rem); sizes from the owner's sign-in design (IN-0964), so the one form on the
 * page reads at a glance and is easy to hit on a phone; a link-styled button keeps its own height.
 */
const STAGE_SCALE =
  "[&_[data-slot=input]]:h-[41px] [&_[data-slot=button][data-size=default]:not([data-variant=link])]:h-[51px]";

export default async function AuthLayout({ children, params }: LayoutProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const { data } = await getPublicSettingsPayload();

  return (
    <AuthSheetFrame show={{ slides: data.loginSlides, seconds: data.loginSlideSeconds, transition: data.loginSlideTransition }}>
      <div className={`auth-stage w-full max-w-[28rem] [&>*:not(.auth-wide)]:mx-auto ${STAGE_SCALE}`}>
        <AuthPageBrand className="lg:hidden" />
        {children}
      </div>
    </AuthSheetFrame>
  );
}
