import { useTranslations } from "next-intl";
import { ScanBarcode } from "@/components/icons/i/scan-barcode";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";

/**
 * The header's way into the till, for whoever may use it (`pos.access`). Web glow-up (D-502, DESIGN §5.3):
 * the top bar's global action, "Open POS" with its icon; on a phone the icon alone.
 */
export function TillLink() {
  const t = useTranslations("pos");
  return (
    <Button asChild variant="secondary" size="sm" className="max-sm:size-[30px] max-sm:px-0">
      <Link href="/pos" aria-label={t("openTill")} title={t("openTill")}>
        <ScanBarcode className="size-4" aria-hidden />
        <span className="max-sm:sr-only">{t("openTill")}</span>
      </Link>
    </Button>
  );
}
