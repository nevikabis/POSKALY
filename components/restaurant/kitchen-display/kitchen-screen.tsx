"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Monitor } from "@/components/icons/i/monitor";
import { useTranslations } from "next-intl";
import { IconTile } from "@/components/common/icon-tile";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast-notification";
import { ApiClientError, apiClient, describeApiError } from "@/lib/api/client";
import { isPairingCode, normalizePairingCode, PAIRING_CODE_LENGTH } from "@/lib/restaurant/kitchen-pairing";
import type { KitchenSetup } from "@/lib/restaurant/restaurant-view";
import { readSetup } from "./kitchen-client";
import { KitchenDisplay } from "./kitchen-display";

/** The paired screen as the server knows it (`GET /api/restaurant/kitchen/screens/me`): its name and its one branch. */
interface PairedKitchenScreen {
  id: string;
  name: string;
  locationId: string;
}

type State =
  | { kind: "starting" }
  | { kind: "unpaired"; notice: string | null }
  | { kind: "paired"; screen: PairedKitchenScreen; setup: KitchenSetup }
  | { kind: "unreachable"; screen: PairedKitchenScreen; message: string };

const SCREEN_API = "/api/restaurant/kitchen/screens";

/** A refusal that means the pairing is over: the screen was revoked, or its cookie is no longer known. */
function pairingEnded(error: unknown): boolean {
  return error instanceof ApiClientError && (error.status === 401 || error.status === 403);
}

/**
 * RST13 (RG-11, D-371): `/kitchen-screen`, a kitchen's tablet paired to one branch with no one signed in. Unpaired, it
 * asks for the code a manager made on Restaurant → Kitchen display; paired, it shows the branch's board (RST7's
 * KitchenDisplay) and the server's cookie rides on every call. A revoked or unpaired screen goes back to asking for a code.
 *
 * Posmic keeps the screen's device token in the browser and sends it from the page; here the server sets an httpOnly
 * cookie when the code is used (the page never holds the token), so what this component keeps is only what the server
 * answers: who the screen is (`/screens/me`) and its set-up.
 */
export function KitchenScreen() {
  const t = useTranslations("restaurant.kitchen.screen");
  const [state, setState] = useState<State>({ kind: "starting" });
  const [busy, setBusy] = useState(false);
  // "Unpair this screen" is asked first: a tap on a wall tablet must not end its pairing (a manager has to make a new code).
  const [confirming, setConfirming] = useState(false);

  const open = useCallback(
    async (screen: PairedKitchenScreen) => {
      try {
        setState({ kind: "paired", screen, setup: await readSetup(screen.locationId) });
      } catch (error) {
        if (pairingEnded(error)) setState({ kind: "unpaired", notice: t("revoked") });
        else setState({ kind: "unreachable", screen, message: describeApiError(error, t("unreachable")) });
      }
    },
    [t],
  );

  useEffect(() => {
    let live = true;
    apiClient.get<{ screen: PairedKitchenScreen }>(`${SCREEN_API}/me`).then(
      (answer) => live && void open(answer.screen),
      (error: unknown) => live && setState(pairingEnded(error) ? { kind: "unpaired", notice: null } : { kind: "unpaired", notice: describeApiError(error, t("unreachable")) }),
    );
    return () => {
      live = false;
    };
  }, [open, t]);

  async function pair(entered: string) {
    if (busy) return;
    const typed = normalizePairingCode(entered);
    if (!isPairingCode(typed)) {
      setState({ kind: "unpaired", notice: t("badCode") });
      return;
    }
    setBusy(true);
    try {
      const paired = await apiClient.post<{ screen: PairedKitchenScreen }>(`${SCREEN_API}/pair`, { code: typed });
      await open(paired.screen);
    } catch (error) {
      setState({ kind: "unpaired", notice: describeApiError(error, t("failed")) });
    } finally {
      setBusy(false);
    }
  }

  async function unpair() {
    setConfirming(false);
    if (busy) return;
    setBusy(true);
    try {
      await apiClient.delete(`${SCREEN_API}/me`);
      setState({ kind: "unpaired", notice: null });
    } catch (error) {
      // A screen the server no longer knows is as good as unpaired; anything else leaves the board up and says so.
      if (pairingEnded(error)) setState({ kind: "unpaired", notice: null });
      else toast.error(describeApiError(error, t("unpairFailed")));
    } finally {
      setBusy(false);
    }
  }

  if (state.kind === "starting") {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-card">
        <Loader2 className="size-6 animate-spin text-ink-3" aria-label={t("starting")} />
      </main>
    );
  }

  if (state.kind === "unpaired") {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-subtle p-4" data-kitchen-screen="unpaired">
        <PairCard busy={busy} notice={state.notice} onPair={(code) => void pair(code)} />
      </main>
    );
  }

  const confirmUnpair = (
    <ConfirmDialog
      open={confirming}
      onOpenChange={setConfirming}
      onConfirm={() => void unpair()}
      type="warning"
      title={t("unpairTitle")}
      description={t("unpairBody")}
      confirmText={t("unpair")}
      cancelText={t("cancel")}
    />
  );

  if (state.kind === "unreachable") {
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-card p-4 text-center" data-kitchen-screen="unreachable">
        <p role="alert" className="text-title-3 text-foreground">
          {state.message}
        </p>
        <div className="flex gap-3">
          <Button type="button" size="lg" className="min-h-12" onClick={() => void open(state.screen)}>
            {t("retry")}
          </Button>
          <Button type="button" size="lg" variant="quiet" className="min-h-12" onClick={() => setConfirming(true)} disabled={busy}>
            {t("unpair")}
          </Button>
        </div>
        {confirmUnpair}
      </main>
    );
  }

  const branch = { id: state.screen.locationId, name: state.screen.name };
  return (
    <main className="flex min-h-dvh flex-col bg-card lg:h-dvh" data-kitchen-screen="paired">
      <KitchenDisplay branches={[branch]} branch={branch} setup={state.setup} subtitle={state.screen.name} paired onPairingEnded={() => setState((current) => (current.kind === "paired" ? { kind: "unpaired", notice: t("revoked") } : current))} />
      <div className="flex shrink-0 justify-end px-3 pb-1">
        <Button type="button" variant="quiet" size="lg" className="min-h-12" onClick={() => setConfirming(true)} disabled={busy} data-kitchen-screen-unpair="">
          {t("unpair")}
        </Button>
      </div>
      {confirmUnpair}
    </main>
  );
}

/** The one card an unpaired screen shows: where the code comes from, one big field, Pair as the one primary. */
function PairCard({ busy, notice, onPair }: { busy: boolean; notice: string | null; onPair: (code: string) => void }) {
  const t = useTranslations("restaurant.kitchen.screen");
  const [code, setCode] = useState("");
  const ids = { code: useId(), error: useId() };
  const ready = code.trim().length > 0 && !busy;
  return (
    <section className="mx-auto w-full max-w-[440px] rounded-card border border-border bg-card p-6 shadow-card">
      <IconTile icon={<Monitor />} size="lg" />
      <h1 className="mt-4 text-title-2">{t("pairTitle")}</h1>
      <p className="mt-1 text-small text-ink-2">{t("pairDescription")}</p>
      <form
        className="mt-5 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) onPair(code);
        }}
      >
        <div className="space-y-2">
          <Label htmlFor={ids.code}>{t("code")}</Label>
          <Input
            id={ids.code}
            value={code}
            onChange={(event) => setCode(event.target.value.toUpperCase())}
            maxLength={PAIRING_CODE_LENGTH + 4}
            autoComplete="one-time-code"
            autoCapitalize="characters"
            spellCheck={false}
            aria-invalid={notice ? true : undefined}
            aria-describedby={notice ? ids.error : undefined}
            className="h-14 text-center font-mono text-2xl tracking-[0.25em]"
          />
        </div>
        {notice ? (
          <p id={ids.error} role="alert" className="text-small text-status-danger-ink">
            {notice}
          </p>
        ) : null}
        <Button type="submit" size="lg" className="min-h-12 w-full" disabled={!ready}>
          {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          {t("pair")}
        </Button>
      </form>
    </section>
  );
}
