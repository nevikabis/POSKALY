"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { gymPut } from "@/lib/gym/gym-api";
import { uploadFile } from "@/lib/media-upload/direct-upload";

/**
 * BT Wave 3 G3 (D-786, 09 "Member attendance and gate"): the desk's photo of a member, taken with the device's camera or
 * picked from a file, sent up through the files upload path (`uploadFile`) and kept on the member record
 * (`PUT /gym/access/customers/:id/photo`), so the decision card and the gate show it from then on.
 */
export function DeskPhoto({ customerId, photoUrl, onSaved }: { customerId: string; photoUrl: string | null; onSaved: (photoUrl: string | null) => void }) {
  const t = useTranslations("gym.access.desk");
  const input = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);

  const take = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const stored = await uploadFile(file);
      const saved = await gymPut<{ photoUrl: string | null }>(`/access/customers/${customerId}/photo`, { fileId: stored._id });
      onSaved(saved.photoUrl);
      toast.success(t("photoSaved"));
    } catch (error) {
      toast.error(describeApiError(error, t("photoFailed")));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  return (
    <span data-testid="gym-desk-photo">
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" capture="user" className="hidden" aria-label={t("takePhoto")} onChange={(event) => void take(event.target.files?.[0])} />
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => input.current?.click()}>
        {photoUrl ? t("retakePhoto") : t("takePhoto")}
      </Button>
    </span>
  );
}
