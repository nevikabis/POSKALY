import { getTranslations } from "next-intl/server";
import Link from "@/components/language/link";
import { ModuleOffState } from "@/components/common/module-off-state";
import { Button } from "@/components/ui/button";

type Text = (key: string, fallback: string) => string;

async function translator(locale: string): Promise<Text> {
  const t = await getTranslations({ locale });
  return (key, fallback) => (t.has(key as never) ? t(key as never) : fallback);
}

/**
 * A quotation page while quotations are switched off in Settings → Quotations
 * (P15): what that means, and, for whoever may change it, the way to the switch.
 * The page keeps its title and one neutral card, like every other switched-off module.
 */
export async function QuotationsOff({ locale, canSwitchOn }: { locale: string; canSwitchOn: boolean }) {
  const text = await translator(locale);
  return (
    <div data-testid="quotations-off">
      <ModuleOffState
        pageTitle={text("quotations.common.off.name", "Quotations")}
        title={text("quotations.common.off.title", "Quotations are switched off")}
        description={text("quotations.common.off.description", "Quotations already made are kept, but none can be made, sent or sold until quotations are switched on again.")}
        onLabel={text("moduleOff.on", "On")}
        offLabel={text("moduleOff.off", "Off")}
        note={canSwitchOn ? undefined : text("moduleOff.askOwner", "Ask an owner to switch it on.")}
        turnOn={
          canSwitchOn ? (
            <Button asChild>
              <Link href="/settings/quotations">{text("quotations.common.off.turnOn", "Turn on quotations")}</Link>
            </Button>
          ) : undefined
        }
      />
    </div>
  );
}
