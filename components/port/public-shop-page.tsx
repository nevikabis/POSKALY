"use client";

import type { ReactNode } from "react";
import { PublicPage } from "@/components/patterns/public-page";
import { PublicWhiteLabelProvider } from "@/components/patterns/public-white-label";
import { useAppSettings } from "@/providers/app-settings-provider";

/**
 * The frame of the pages a customer opens from a message or a receipt without signing in (unsubscribe, feedback, the
 * customer's own page): the kit's `PublicPage` under the business's own name, logo and contact from Settings, as the sign-in
 * pages read them. Posify shows no maker's line on these pages, so the kit's "Powered by" footer is switched off here.
 */
export function PublicShopPage({ children }: { children: ReactNode }) {
  const { storeName, logoUrl, storePhone, storeAddress } = useAppSettings();
  const contact = {
    ...(storeAddress ? { address: storeAddress } : {}),
    ...(storePhone ? { phone: storePhone } : {}),
  };
  return (
    <PublicWhiteLabelProvider on>
      <PublicPage
        shop={{
          name: storeName,
          ...(logoUrl ? { logoUrl } : {}),
          ...(Object.keys(contact).length ? { contact } : {}),
        }}
        width="narrow"
      >
        {children}
      </PublicPage>
    </PublicWhiteLabelProvider>
  );
}
