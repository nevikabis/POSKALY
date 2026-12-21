"use client";

import { useTranslations } from "next-intl";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { StatusPageShell } from "@/components/errors/status-page-shell";
import { Button } from "@/components/ui/button";

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations();
  return (
    <StatusPageShell
      title={t("errors.serverError")}
      description={t("errors.serverErrorDescription")}
      icon={<TriangleAlert />}
      code={error.digest}
      primaryAction={
        <Button type="button" onClick={reset}>
          {t("common.tryAgain")}
        </Button>
      }
    />
  );
}
