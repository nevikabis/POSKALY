"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { MonitorSmartphone } from "@/components/icons/i/monitor-smartphone";
import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { KitchenScreenView } from "@/lib/restaurant/kitchen-screens";
import type { BranchChoice, Wire } from "@/lib/restaurant/restaurant-view";

/** A screen as the routes send it: the services' view with its times as ISO strings. */
type ScreenRow = Wire<KitchenScreenView>;
type Issued = { screen: ScreenRow; pairingCode: string; pairingExpiresAt: string };

const SCREENS = "/api/restaurant/kitchen/screens";

/**
 * RST13 (RG-11, D-371): Restaurant → Kitchen display → "Pair a screen" (`restaurant.manage`). A kitchen screen is named
 * for the branch and gets a one-use pairing code (shown once, never stored), typed on the kitchen's tablet at
 * `/kitchen-screen`, or used right here ("Use this screen"), after which this browser shows the branch's board with
 * no one signed in. The branch's screens are listed with their state: a paired one can be unpaired, one not paired now
 * gets a new code. This app has no Devices page for them, so the list is here.
 */
export function PairActions({ branch }: { branch: BranchChoice }) {
  const t = useTranslations("restaurant.kitchen.pair");
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="quiet" className="h-11 px-3 text-title-3" onClick={() => setOpen(true)} data-kitchen-pair-open="">
        <MonitorSmartphone className="size-5" aria-hidden />
        {t("open")}
      </Button>
      {open ? <PairDialog branch={branch} onOpenChange={setOpen} /> : null}
    </>
  );
}

function PairDialog({ branch, onOpenChange }: { branch: BranchChoice; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations("restaurant.kitchen.pair");
  const locale = useLocale();
  const router = useRouter();
  const [screens, setScreens] = useState<ScreenRow[] | null>(null);
  const [name, setName] = useState("");
  const [issued, setIssued] = useState<Issued | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [unpairing, setUnpairing] = useState<ScreenRow | null>(null);

  const reload = useCallback(async () => {
    try {
      const answer = await apiClient.get<{ screens: ScreenRow[] }>(SCREENS, { query: { locationId: branch.id } });
      setScreens(answer.screens);
    } catch (error) {
      setProblem(describeApiError(error, t("failed")));
      setScreens((current) => current ?? []);
    }
  }, [branch.id, t]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Runs one change with the dialog held busy; a refusal is said in the dialog, never lost. */
  async function run(change: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await change();
      await reload();
    } catch (error) {
      setProblem(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  const issue = () =>
    run(async () => {
      setIssued(await apiClient.post<Issued>(SCREENS, { locationId: branch.id, name: name.trim() }));
      setName("");
    });
  const newCode = (screen: ScreenRow) => run(async () => setIssued(await apiClient.post<Issued>(`${SCREENS}/${screen.id}/pairing-code`)));
  const unpair = (screen: ScreenRow) => run(async () => void (await apiClient.post(`${SCREENS}/${screen.id}/revoke`)));
  const pairHere = (code: string) =>
    run(async () => {
      await apiClient.post(`${SCREENS}/pair`, { code });
      router.push("/kitchen-screen");
    });

  // A screen's state is said by its own words, built from the state: `states.<state>` and `states.<state>Hint`.
  // i18n-keys: restaurant.kitchen.pair.states.paired, restaurant.kitchen.pair.states.waiting, restaurant.kitchen.pair.states.revoked, restaurant.kitchen.pair.states.pairedHint, restaurant.kitchen.pair.states.waitingHint, restaurant.kitchen.pair.states.revokedHint
  const timeOf = (instant: string | null) => (instant ? new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(new Date(instant)) : "");

  return (
    <>
      <Dialog open onOpenChange={(next) => !busy && onOpenChange(next)}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-kitchen-pair-dialog="">
          <DialogHeader>
            <DialogTitle>{t("title", { branch: branch.name })}</DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>

          {issued ? (
            <div className="space-y-3" data-kitchen-pair-issued="">
              <p className="text-small">{t("codeIntro", { name: issued.screen.name })}</p>
              <p className="rounded-control border bg-subtle py-4 text-center font-mono text-3xl tracking-[0.3em]" data-kitchen-pair-code="">
                {issued.pairingCode}
              </p>
              <p className="text-caption text-ink-3">{t("expires", { time: timeOf(issued.pairingExpiresAt) })}</p>
            </div>
          ) : (
            <>
              {screens === null ? (
                <p className="py-4 text-center text-small text-ink-3" aria-busy="true">
                  {t("loading")}
                </p>
              ) : screens.length === 0 ? (
                <p className="text-small text-ink-3">{t("empty")}</p>
              ) : (
                <ul className="divide-y rounded-control border" data-kitchen-pair-list="">
                  {screens.map((screen) => (
                    <li key={screen.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3" data-kitchen-pair-screen={screen.name}>
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium" title={screen.name}>
                          {screen.name}
                        </p>
                        <p className="text-caption text-ink-3">{screen.state === "paired" && screen.lastSeenAt ? t("lastSeen", { time: timeOf(screen.lastSeenAt) }) : t(`states.${screen.state}Hint`)}</p>
                      </div>
                      <Badge variant={screen.state === "paired" ? "success" : "secondary"}>{t(`states.${screen.state}`)}</Badge>
                      {screen.state === "paired" ? (
                        <Button type="button" variant="secondary" size="sm" className="min-h-10" disabled={busy} onClick={() => setUnpairing(screen)}>
                          {t("unpair")}
                        </Button>
                      ) : (
                        <Button type="button" variant="secondary" size="sm" className="min-h-10" disabled={busy} onClick={() => void newCode(screen)}>
                          {t("newCode")}
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <div className="space-y-2">
                <Label htmlFor="kitchen-screen-name">{t("name")}</Label>
                <Input id="kitchen-screen-name" value={name} maxLength={60} placeholder={t("namePlaceholder")} onChange={(event) => setName(event.target.value)} disabled={busy} />
              </div>
            </>
          )}

          {problem ? (
            <p role="alert" className="text-small text-status-danger-ink">
              {problem}
            </p>
          ) : null}

          <DialogFooter className="gap-2">
            {issued ? (
              <>
                <Button type="button" variant="secondary" onClick={() => void pairHere(issued.pairingCode)} disabled={busy} data-kitchen-pair-here="">
                  {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                  {t("useHere")}
                </Button>
                <Button type="button" onClick={() => setIssued(null)} disabled={busy}>
                  {t("done")}
                </Button>
              </>
            ) : (
              <Button type="button" onClick={() => void issue()} disabled={busy || !name.trim()} data-kitchen-pair-issue="">
                {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                {t("issue")}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={unpairing !== null}
        onOpenChange={(next) => !next && setUnpairing(null)}
        onConfirm={() => {
          const screen = unpairing;
          setUnpairing(null);
          if (screen) void unpair(screen);
        }}
        type="warning"
        title={t("unpairTitle", { name: unpairing?.name ?? "" })}
        description={t("unpairBody")}
        confirmText={t("unpair")}
        cancelText={t("cancel")}
      />
    </>
  );
}
