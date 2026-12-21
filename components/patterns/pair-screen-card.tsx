"use client";

import * as React from "react";
import { Monitor } from "@/components/icons/i/monitor";
import { IconTile } from "@/components/common/icon-tile";
import { Button } from "@/components/restaurant/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/restaurant/ui/label";
import { useKitText } from "./kit-text";

/**
 * W6-P0 (E-D-2): the one card every screen that pairs with the till opens on (the self-order kiosk, the kitchen display, the
 * order board, the queue display). Five screens had five titles, icons and field sets. Here: an icon tile, "Pair this {screen}",
 * one line saying where the code comes from, a labelled code field (mono, 24 px), an optional name field, Pair as the one Primary,
 * and the language, when the screen has one, as a quiet control at the top right.
 */
export function PairScreenCard({
  screen,
  onPair,
  busy = false,
  error,
  withName = false,
  language,
  icon,
  help,
  maxLength = 8,
}: {
  /** What is being paired, in the screen's words: "kiosk", "kitchen screen", "order board". */
  screen: string;
  /** Called with the code (upper case) and the name typed, when the card asks for one. */
  onPair: (code: string, name: string) => void | Promise<void>;
  busy?: boolean;
  /** Why the last try failed, in the screen's words. */
  error?: string;
  /** Ask for a name for the screen (shown in the till's device list). */
  withName?: boolean;
  /** The language control, drawn quietly at the top right. */
  language?: React.ReactNode;
  icon?: React.ReactNode;
  /** Where the code comes from, when the default ("on the till, under Settings, Devices") is not true of this screen. */
  help?: string;
  maxLength?: number;
}) {
  const k = useKitText();
  const [code, setCode] = React.useState("");
  const [name, setName] = React.useState("");
  const ids = { code: React.useId(), name: React.useId(), error: React.useId() };
  const ready = code.trim().length > 0 && !busy;

  return (
    <section data-slot="pair-screen-card" className="mx-auto w-full max-w-[440px] rounded-card border border-border bg-card p-6 shadow-card">
      <div className="flex items-start justify-between gap-3">
        <IconTile icon={icon ?? <Monitor />} size="lg" />
        {language ? <div className="text-small text-ink-2">{language}</div> : null}
      </div>
      <h1 className="mt-4 text-title-2">{k("pair.title", { screen })}</h1>
      <p className="mt-1 text-small text-ink-2">{help ?? k("pair.codeHelp")}</p>
      <form
        className="mt-5 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) void onPair(code.trim().toUpperCase(), name.trim());
        }}
      >
        <div className="space-y-2">
          <Label htmlFor={ids.code}>{k("pair.codeLabel")}</Label>
          <Input
            id={ids.code}
            value={code}
            onChange={(event) => setCode(event.target.value.toUpperCase())}
            maxLength={maxLength}
            autoComplete="one-time-code"
            autoCapitalize="characters"
            spellCheck={false}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? ids.error : undefined}
            className="h-14 text-center font-mono text-2xl tracking-[0.25em]"
          />
        </div>
        {withName ? (
          <div className="space-y-2">
            <Label htmlFor={ids.name}>{k("pair.labelLabel")}</Label>
            <Input id={ids.name} value={name} onChange={(event) => setName(event.target.value)} maxLength={60} />
            <p className="text-caption text-ink-3">{k("pair.labelHelp")}</p>
          </div>
        ) : null}
        {error ? (
          <p id={ids.error} role="alert" className="text-small text-status-danger-ink">
            {error}
          </p>
        ) : null}
        <Button type="submit" size="lg" className="w-full" disabled={!ready}>
          {busy ? k("pair.pairing") : k("pair.pair")}
        </Button>
      </form>
    </section>
  );
}
