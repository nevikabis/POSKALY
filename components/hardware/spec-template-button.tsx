"use client";

import { useState } from "react";
import { useRouter } from "@/hooks/use-locale-navigation";
import { Button } from "@/components/restaurant/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { useHardwareT } from "./pickers";

/**
 * BT HP2 (D-750; 08-hardware.md "Technical specs", 10-auto-parts.md "Specifications ও part condition"): the product page's
 * specification card holds no field yet. A hardware shop is offered its template (length, width, thickness, diameter,
 * material, grade, finish, pressure), an auto parts shop its own (oil, tyre, battery, part condition), added once through
 * D-774's `specifications.templates.add`; the page then shows them to fill in. Who edits products adds it.
 */
export function SpecTemplateButton({ template }: { template: "hardware" | "auto_parts" }) {
  const t = useHardwareT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      disabled={busy}
      data-testid="spec-template-add"
      onClick={async () => {
        setBusy(true);
        try {
          await native(api.POST("/api/v1/specifications/templates/{name}", { params: { path: { name: template } } } as never));
          toast.success(t("hardware.specs.added", "The fields were added: fill them in below"));
          router.refresh();
        } catch (error) {
          toast.error(describeApiError(error, t("hardware.specs.failed", "The fields could not be added")));
        } finally {
          setBusy(false);
        }
      }}
    >
      {template === "hardware" ? t("hardware.specs.addHardware", "Add the hardware fields") : t("hardware.specs.addAutoParts", "Add the auto parts fields (oil, tyre, battery, condition)")}
    </Button>
  );
}
