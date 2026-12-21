"use client";

import { IconTile } from "@/components/common/icon-tile";
import { useEffect, useState } from "react";
import { Building2 } from "@/components/icons/i/building-2";
import { Button, PlainButton } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PublicStateCard } from "@/components/patterns/public-page";
import { b2b, PUBLIC, refusalCode } from "../b2b-api";
import { useB2bText } from "../b2b-text";
import type { Account } from "./b2b-wire";

type Step = { kind: "address" } | { kind: "code"; channel: "sms" | "email"; resendAt: number };

/**
 * CG3 W3-T10 (COM-B3): the B2B portal's sign-in: the address the business has for the contact, then the six-digit code it
 * sent. The answer is the same for an address the business does not know. A contact of two or more companies then
 * chooses an account (`B2bAccountChoice`).
 */
export function B2bSignIn({ storeName, onSignedIn }: { storeName: string; onSignedIn: () => void }) {
  const bt = useB2bText();
  const [step, setStep] = useState<Step>({ kind: "address" });
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (step.kind !== "code") return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [step.kind]);

  const words = (error: unknown): string => {
    switch (refusalCode(error)) {
      case "PORTAL_CODE_INVALID":
        return bt("signIn.invalid", "The code is not right or no longer works. Ask for a new one.");
      case "RATE_LIMIT_EXCEEDED":
        return bt("signIn.tooMany", "Too many tries. Wait a little and try again.");
      case "VALIDATION_ERROR":
        return bt("signIn.badAddress", "Type your mobile number or your email address.");
      default:
        return bt("signIn.failed", "Something went wrong. Try again.");
    }
  };

  const ask = async () => {
    if (!address.trim()) return setProblem(bt("signIn.badAddress", "Type your mobile number or your email address."));
    setBusy(true);
    setProblem(null);
    try {
      const answer = await b2b<{ channel: "sms" | "email"; resendAfterSeconds: number }>(`${PUBLIC}/session/code`, { method: "POST", body: { address: address.trim() } });
      setCode("");
      setNow(Date.now());
      setStep({ kind: "code", channel: answer.channel, resendAt: Date.now() + answer.resendAfterSeconds * 1000 });
    } catch (error) {
      setProblem(words(error));
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await b2b(`${PUBLIC}/session/sign-in`, { method: "POST", body: { address: address.trim(), code: code.trim() } });
      onSignedIn();
    } catch (error) {
      setProblem(words(error));
    } finally {
      setBusy(false);
    }
  };

  const wait = step.kind === "code" ? Math.max(0, Math.ceil((step.resendAt - now) / 1000)) : 0;

  return (
    <div className="mx-auto flex w-full max-w-[420px] flex-col gap-6 py-10" data-testid="b2b-sign-in">
      <div className="flex flex-col gap-2">
        <IconTile icon={<Building2 />} size="lg" className="self-start" />
        <h1 className="text-title-1">{bt("signIn.title", "Order from {shop}", { shop: storeName })}</h1>
        <p className="text-body text-ink-2">{step.kind === "address" ? bt("signIn.hint", "Type the email address or mobile number {shop} has for you. We send a code: there is no password.", { shop: storeName }) : bt("signIn.codeSent", "We sent a six-digit code to {address}.", { address: address.trim() })}</p>
      </div>
      {step.kind === "address" ? (
        <form method="post" className="flex flex-col gap-4" onSubmit={(event) => { event.preventDefault(); void ask(); }}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="b2b-address" required>{bt("signIn.address", "Email or mobile number")}</Label>
            <Input id="b2b-address" autoComplete="username" inputMode="email" value={address} onChange={(event) => setAddress(event.target.value)} autoFocus />
          </div>
          {problem ? <p role="alert" className="text-small text-status-danger-ink">{problem}</p> : null}
          <Button type="submit" size="lg" disabled={busy}>{bt("signIn.sendCode", "Send me a code")}</Button>
        </form>
      ) : (
        <form method="post" className="flex flex-col gap-4" onSubmit={(event) => { event.preventDefault(); void verify(); }}>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="b2b-code" required>{bt("signIn.code", "Code")}</Label>
            <Input id="b2b-code" autoComplete="one-time-code" inputMode="numeric" maxLength={8} className="font-mono tracking-[0.3em]" value={code} onChange={(event) => setCode(event.target.value)} autoFocus />
          </div>
          {problem ? <p role="alert" className="text-small text-status-danger-ink">{problem}</p> : null}
          <Button type="submit" size="lg" disabled={busy || code.trim().length < 6}>{bt("signIn.signIn", "Sign in")}</Button>
          <div className="flex items-center justify-between">
            <Button type="button" variant="quiet" onClick={() => { setStep({ kind: "address" }); setProblem(null); }}>{bt("signIn.change", "Use another address")}</Button>
            <Button type="button" variant="quiet" disabled={busy || wait > 0} onClick={() => void ask()}>{wait > 0 ? bt("signIn.resendIn", "Send again in {n}s", { n: wait }) : bt("signIn.resend", "Send again")}</Button>
          </div>
        </form>
      )}
    </div>
  );
}

/** "Choose an account": the person is a contact of two or more companies. */
export function B2bAccountChoice({ accounts, onChosen, signOut }: { accounts: Account[]; onChosen: () => void; signOut: () => void }) {
  const bt = useB2bText();
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const choose = async (portalUserId: string) => {
    setBusy(portalUserId);
    setFailed(false);
    try {
      await b2b(`${PUBLIC}/session/account`, { method: "POST", body: { portalUserId } });
      onChosen();
    } catch {
      setFailed(true);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="mx-auto flex w-full max-w-[560px] flex-col gap-4 py-10" data-testid="b2b-account-choice">
      <h1 className="text-title-1">{bt("home.chooseAccount", "Choose an account")}</h1>
      <ul className="flex flex-col gap-2">
        {accounts.map((account) => (
          <li key={account.portalUserId}>
            <PlainButton type="button" disabled={busy !== null} onClick={() => void choose(account.portalUserId)} className="flex w-full items-center gap-3 rounded-xl border border-border-strong bg-card p-4 text-start shadow-e1 hover:border-ink-3 focus-visible:ring-[3px] focus-visible:ring-ring-soft">
              <IconTile icon={<Building2 />} size="md" />
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{account.companyName}</span>
                <span className="block text-small text-ink-2">{account.contactName} · {account.role === "buyer" ? bt("portalUsers.buyer", "Buyer") : account.role === "approver" ? bt("portalUsers.approver", "Approver") : bt("portalUsers.viewer", "Viewer")}</span>
              </span>
            </PlainButton>
          </li>
        ))}
      </ul>
      {failed ? <PublicStateCard kind="error" /> : null}
      <Button variant="quiet" className="self-start" onClick={signOut}>{bt("home.signOut", "Sign out")}</Button>
    </div>
  );
}
