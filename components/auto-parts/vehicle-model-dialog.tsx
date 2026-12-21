"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { DialogFoot, DialogProblem } from "@/components/gym/gym-ui";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { SuggestInput } from "@/components/ui/suggest-input";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { apPost, apPut, VEHICLE_FUELS } from "@/lib/auto-parts/auto-parts-api";
import { modelBodyOf, modelProblems, VEHICLE_TYPE_ORDER, type ModelDraft, type VehicleType } from "@/lib/auto-parts/vehicle-model-form";

/**
 * POS-107 3C (design 4.8): add or change a vehicle model. The type has no starting value, so a Corolla is never saved as a
 * motorcycle without anyone choosing it; what is missing is named under its field once Add has been pressed.
 */
export function VehicleModelDialog({ start, makes, onClose, onSaved }: { start: ModelDraft; makes: readonly string[]; onClose: () => void; onSaved: () => void }) {
  const t = useTranslations("autoParts.vehicles");
  const [draft, setDraft] = useState<ModelDraft>(start);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const editing = draft.id !== null;
  const wrong = new Set(tried ? modelProblems(draft) : []);
  const set = <K extends keyof ModelDraft>(key: K, value: ModelDraft[K]) => setDraft((now) => ({ ...now, [key]: value }));
  const digits = (value: string) => value.replace(/\D/g, "");

  const save = async () => {
    setTried(true);
    const body = modelBodyOf(draft);
    if (!body) return;
    setBusy(true);
    setProblem(null);
    try {
      if (draft.id) await apPut(`/vehicle-models/${draft.id}`, body);
      else await apPost("/vehicle-models", body);
      toast.success(t(editing ? "savedToast" : "addedToast", { name: `${body.make} ${body.model}` }));
      onSaved();
    } catch (error) {
      setProblem(describeApiError(error, t("saveFailed")));
      setBusy(false);
    }
  };

  return (
    <FormDialog
      size="sm"
      testId="auto-parts-vehicle-model-dialog"
      title={editing ? t("editTitle", { name: `${start.make} ${start.model}` }) : t("addTitle")}
      description={t("formText")}
      onClose={onClose}
      foot={<DialogFoot formId="auto-parts-vehicle-model-form" cancel={t("cancel")} verb={editing ? t("save") : t("addVerb")} onCancel={onClose} busy={busy} />}
    >
      <form id="auto-parts-vehicle-model-form" noValidate onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <FormSection>
          <FormField id="auto-parts-model-type" label={t("type")} error={wrong.has("type") ? t("typeNeeded") : null}>
            <NativeSelect id="auto-parts-model-type" value={draft.vehicleType} onChange={(event) => set("vehicleType", event.target.value as VehicleType)}>
              <option value="" disabled>{t("chooseType")}</option>
              {VEHICLE_TYPE_ORDER.map((value) => <option key={value} value={value}>{t(`types.${value}`)}</option>)}
            </NativeSelect>
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="auto-parts-model-make" label={t("make")} error={wrong.has("make") ? t("makeNeeded") : null}>
              <SuggestInput id="auto-parts-model-make" suggestions={makes} value={draft.make} onValueChange={(value) => set("make", value)} maxLength={80} />
            </FormField>
            <FormField id="auto-parts-model-model" label={t("model")} error={wrong.has("model") ? t("modelNeeded") : null}>
              <Input id="auto-parts-model-model" value={draft.model} maxLength={80} onChange={(event) => set("model", event.target.value)} />
            </FormField>
            <FormField id="auto-parts-model-from" label={t("yearFrom")} error={wrong.has("yearFrom") ? t("yearNeeded") : null}>
              <Input id="auto-parts-model-from" inputMode="numeric" placeholder="2012" value={draft.yearFrom} onChange={(event) => set("yearFrom", digits(event.target.value).slice(0, 4))} />
            </FormField>
            <FormField id="auto-parts-model-to" label={t("yearTo")} help={t("yearToHelp")} error={wrong.has("yearTo") ? t("yearToWrong") : null}>
              <Input id="auto-parts-model-to" inputMode="numeric" value={draft.yearTo} onChange={(event) => set("yearTo", digits(event.target.value).slice(0, 4))} />
            </FormField>
          </div>
        </FormSection>
        <FormSection title={t("partEngine")}>
          <div className="grid gap-4 sm:grid-cols-3">
            <FormField id="auto-parts-model-fuel" label={t("fuel")}>
              <NativeSelect id="auto-parts-model-fuel" value={draft.fuel} onChange={(event) => set("fuel", event.target.value)}>
                <option value="">{t("fuelAny")}</option>
                {VEHICLE_FUELS.map((value) => <option key={value} value={value}>{t(`fuels.${value}`)}</option>)}
              </NativeSelect>
            </FormField>
            <FormField id="auto-parts-model-engine" label={t("engine")}>
              <Input id="auto-parts-model-engine" value={draft.engine} maxLength={80} onChange={(event) => set("engine", event.target.value)} />
            </FormField>
            <FormField id="auto-parts-model-cc" label={t("cc")}>
              <Input id="auto-parts-model-cc" inputMode="numeric" value={draft.engineCc} onChange={(event) => set("engineCc", digits(event.target.value).slice(0, 5))} />
            </FormField>
          </div>
          <DialogProblem>{problem}</DialogProblem>
        </FormSection>
      </form>
    </FormDialog>
  );
}
