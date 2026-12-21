import { getTranslations } from "next-intl/server";
import Link from "@/components/language/link";
import { ModuleOffState } from "@/components/common/module-off-state";
import { Button } from "@/components/ui/button";

/**
 * What the Gift cards pages show while gift cards are switched off in Settings → Gift cards: the cards keep their
 * money, nobody can use one, and, for whoever may change it, the way to the switch. The page keeps its place in the
 * shell (W5, B7): a title and one neutral card, never an error.
 */
export async function GiftCardsOff({ locale, canSwitchOn }: { locale: string; canSwitchOn: boolean }) {
  const t = await getTranslations({ locale });
  const text = (key: string, fallback: string) => (t.has(key as never) ? t(key as never) : fallback);
  return (
    <div data-testid="gift-cards-off">
      <ModuleOffState
        pageTitle={text("giftCards.off.name", "Gift cards")}
        title={text("giftCards.off.name", "Gift cards")}
        description={text(
          "giftCards.off.description",
          "Cards already sold keep their money, but nobody can sell, reload or spend one until gift cards are switched on again.",
        )}
        onLabel={text("moduleOff.on", "On")}
        offLabel={text("moduleOff.off", "Off")}
        note={canSwitchOn ? undefined : text("moduleOff.askOwner", "Ask an owner to switch it on.")}
        turnOn={
          canSwitchOn ? (
            <Button asChild>
              <Link href="/settings/gift-cards">{text("giftCards.off.turnOn", "Turn on gift cards")}</Link>
            </Button>
          ) : undefined
        }
      />
    </div>
  );
}
