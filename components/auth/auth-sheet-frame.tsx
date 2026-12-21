import type { ReactNode } from "react";
import { AuthShowcasePanel, type AuthSlideShow } from "@/components/auth/auth-showcase-panel";

/**
 * The frame the sign-in pages share: a white sheet with large rounded corners on a grey page. With sign-in pictures set
 * (Settings → Branding → Logos) the picture panel fills its start half and the page's content is centred in the other; with
 * none there is no panel and the content is centred in the whole sheet. On a phone and a tablet the panel is left out and the
 * sheet fills the screen.
 *
 * The page's content goes in `children`, inside the sheet's `.auth-stage` column, which gives it the sign-in pages' scale
 * and flat cards (components/auth/auth-frame.css).
 */
export function AuthSheetFrame({ children, show }: { children: ReactNode; show: AuthSlideShow }) {
  const hasPictures = show.slides.length > 0;
  return (
    <main className="auth-page relative isolate flex min-h-svh bg-card lg:items-center lg:justify-center lg:p-6 xl:p-10" data-auth-frame="">
      <div className="auth-shell flex w-full lg:max-w-[84rem] lg:min-h-[min(52rem,calc(100svh-3rem))] lg:rounded-[2.7rem] lg:p-3 xl:min-h-[min(52rem,calc(100svh-5rem))]">
        {hasPictures ? <AuthShowcasePanel show={show} className="hidden lg:flex lg:w-1/2" /> : null}
        <div className="auth-sheet relative flex flex-1 flex-col items-center justify-center px-5 py-12 sm:px-10 lg:py-10">{children}</div>
      </div>
    </main>
  );
}
