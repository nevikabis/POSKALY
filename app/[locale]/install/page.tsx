import { notFound } from "next/navigation";
import { NextIntlClientProvider } from "next-intl";
import { getMessages, setRequestLocale } from "next-intl/server";
import { InstallWizard } from "@/components/install/install-wizard";
import { installCurrencyOptions } from "@/lib/install/currency-options";
import { isInstalled } from "@/lib/install/status";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * The first page a buyer sees, and never again: once an owner exists the
 * wizard answers 404 (the proxy redirects here until then).
 */
export default async function InstallPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);

  if (await isInstalled().catch(() => false)) notFound();

  const messages = await getMessages();
  return (
    <NextIntlClientProvider messages={messages}>
      <InstallWizard locale={locale} currencies={installCurrencyOptions(locale)} />
    </NextIntlClientProvider>
  );
}
