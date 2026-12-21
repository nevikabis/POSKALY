"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { APPROVAL_ACTIONS } from "@/lib/access/role-limits";
import { ApiClientError } from "@/lib/api/client";

/**
 * Roles review 10: "Ask a manager" at the till.
 *
 * A till write the server refuses with APPROVAL_REQUIRED (lib/pos/manager-
 * approval.ts) is not a dead end: the colleague who may approve it picks
 * their name and types their register PIN on this screen, and the same
 * request goes again carrying `approval`. A wrong PIN, a locked one or an
 * approver whose own limit falls short answers APPROVAL_REFUSED: the dialog
 * comes back with the server's words. Nothing is kept: the PIN rides on that
 * one request only.
 *
 * `fetchWithManagerApproval` wraps any till fetch; `<ManagerApprovalHost />`,
 * mounted once by the terminal, shows the dialog. Without a host (or offline,
 * where the till does not offer what needs one) the refusal stands.
 */

export interface ManagerApproval {
  userId: string;
  pin: string;
}

const APPROVAL_CODES = new Set(["APPROVAL_REQUIRED", "APPROVAL_REFUSED"]);

interface ApprovalRequest {
  registerId: string;
  message: string;
  actions: string[];
  permissions: string[];
  /** The last try's refusal (a wrong PIN, an approver short of the limit). */
  error?: string;
  approverId?: string;
}

/**
 * What a write made through `apiClient` (which throws where `fetch` hands back a Response) asks of an approval: one is
 * needed (APPROVAL_REQUIRED, with the keys the approver must hold), the one given was refused (APPROVAL_REFUSED: a wrong
 * PIN, someone who may not), or the failure has nothing to do with one (null).
 */
export function approvalRefusalOf(error: unknown): { kind: "required"; message: string; permissions: string[] } | { kind: "refused"; message: string } | null {
  if (!(error instanceof ApiClientError) || !error.code || !APPROVAL_CODES.has(error.code)) return null;
  if (error.code !== "APPROVAL_REQUIRED") return { kind: "refused", message: error.message };
  const permissions = error.details?.permissions;
  return { kind: "required", message: error.message, permissions: Array.isArray(permissions) ? permissions.filter((key): key is string => typeof key === "string") : [] };
}

type Opener = (request: ApprovalRequest, resolve: (approval: ManagerApproval | null) => void) => void;

let opener: Opener | null = null;

/** Ask whoever is at the counter to approve; null when it is cancelled or nobody can. */
export function askManagerApproval(request: ApprovalRequest): Promise<ManagerApproval | null> {
  if (!opener) return Promise.resolve(null);
  const open = opener;
  return new Promise((resolve) => open(request, resolve));
}

const MAX_TRIES = 6;

/**
 * Send a till request; when it needs a manager, ask for one and send it again
 * with their approval, until it goes through, is refused for something else,
 * or the cashier gives up (the last answer is handed back to the caller then).
 * A fetch that throws (offline) throws as before.
 */
export async function fetchWithManagerApproval(
  send: (approval: ManagerApproval | null) => Promise<Response>,
  context: { registerId: string | null | undefined },
): Promise<Response> {
  let approval: ManagerApproval | null = null;
  let request: ApprovalRequest | null = null;
  for (let attempt = 0; ; attempt += 1) {
    const res = await send(approval);
    if (res.ok || attempt >= MAX_TRIES || !context.registerId) return res;
    const json = (await res.clone().json().catch(() => null)) as { code?: string; message?: string; details?: { actions?: string[]; permissions?: string[] } } | null;
    if (!json?.code || !APPROVAL_CODES.has(json.code)) return res;
    if (json.code === "APPROVAL_REQUIRED") {
      request = {
        registerId: context.registerId,
        message: json.message ?? "",
        actions: json.details?.actions ?? [],
        permissions: json.details?.permissions ?? [],
      };
    } else if (request !== null) {
      const previous: ApprovalRequest = request;
      request = { ...previous, error: json.message ?? "", approverId: approval?.userId };
    } else {
      return res;
    }
    approval = await askManagerApproval(request);
    if (!approval) return res;
  }
}

const KNOWN_ACTIONS = new Set<string>(APPROVAL_ACTIONS);

/** Someone who may approve at a register: their name, as the cashier switch shows it. */
export interface Approver {
  id: string;
  name: string;
}

const NO_PERMISSIONS: readonly string[] = [];

/** Whether a colleague and a PIN long enough to be one are given. */
export function approvalReady(approverId: string, pin: string): boolean {
  return approverId !== "" && pin.length >= 4;
}

/**
 * Who can approve at `registerId` what needs `permissions` (GET /api/pos/approvers): null while they are read, then the
 * list (empty when nobody can, or it could not be read). When exactly one person can, `onOnly` is told so the form can
 * choose them. Without a register nothing is read.
 */
export function useApprovers(registerId: string | null | undefined, permissions: readonly string[], onOnly?: (pick: (current: string) => string) => void): Approver[] | null {
  const [approvers, setApprovers] = React.useState<Approver[] | null>(null);
  const permissionsKey = permissions.join(",");
  const onOnlyRef = React.useRef(onOnly);
  React.useEffect(() => {
    onOnlyRef.current = onOnly;
  });
  React.useEffect(() => {
    if (!registerId) return;
    const controller = new AbortController();
    setApprovers(null);
    fetch(`/api/pos/approvers?${new URLSearchParams({ registerId, permissions: permissionsKey }).toString()}`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { data?: { approvers?: Approver[] } } | null) => {
        const list = json?.data?.approvers ?? [];
        setApprovers(list);
        if (list.length === 1) onOnlyRef.current?.((current) => current || list[0]!.id);
      })
      .catch(() => {
        if (!controller.signal.aborted) setApprovers([]);
      });
    return () => controller.abort();
  }, [registerId, permissionsKey]);
  return approvers;
}

/**
 * The approver's two fields, wherever an approval is asked for (the till's own dialog, a restaurant order's cancel): who
 * approves, from those who can, and their PIN. While the list is read, or when nobody can, it says so instead.
 */
export function ApproverPinFields({
  approvers,
  approverId,
  onApproverChange,
  pin,
  onPinChange,
  disabled,
}: {
  approvers: Approver[] | null;
  approverId: string;
  onApproverChange: (id: string) => void;
  pin: string;
  onPinChange: (pin: string) => void;
  disabled?: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  if (approvers === null) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        {tSafe("pos.managerApproval.loading", "Finding who can approve…")}
      </div>
    );
  }
  if (approvers.length === 0) {
    return <p className="rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground">{tSafe("pos.managerApproval.nobody", "Nobody who may approve this works at this register with a PIN.")}</p>;
  }
  return (
    <div className="space-y-2">
      <NativeSelect className="h-11 w-full rounded-xl bg-background" value={approverId} onChange={(event) => onApproverChange(event.target.value)} aria-label={tSafe("pos.managerApproval.approver", "Who approves")} disabled={disabled}>
        <option value="">{tSafe("pos.managerApproval.chooseApprover", "Choose who approves")}</option>
        {approvers.map((person) => (
          <option key={person.id} value={person.id}>
            {person.name}
          </option>
        ))}
      </NativeSelect>
      <Input
        type="password"
        inputMode="numeric"
        autoComplete="off"
        autoFocus
        disabled={disabled}
        value={pin}
        onChange={(event) => onPinChange(event.target.value.replace(/\D/g, "").slice(0, 8))}
        aria-label={tSafe("pos.managerApproval.pin", "Their PIN")}
        placeholder={tSafe("pos.managerApproval.pin", "Their PIN")}
        className="h-11 rounded-xl text-center text-lg tracking-[0.4em]"
      />
    </div>
  );
}

/** The one dialog, mounted once at the till. */
export function ManagerApprovalHost() {
  const tSafe = useFallbackTranslator(useTranslations());
  const [request, setRequest] = React.useState<ApprovalRequest | null>(null);
  const resolveRef = React.useRef<((approval: ManagerApproval | null) => void) | null>(null);
  const [approverId, setApproverId] = React.useState("");
  const [pin, setPin] = React.useState("");

  React.useEffect(() => {
    opener = (next, resolve) => {
      // A dialog still open is answered "no" before the next one takes its place.
      resolveRef.current?.(null);
      resolveRef.current = resolve;
      setRequest(next);
      setPin("");
      setApproverId(next.approverId ?? "");
    };
    return () => {
      opener = null;
      resolveRef.current?.(null);
      resolveRef.current = null;
    };
  }, []);

  const approvers = useApprovers(request?.registerId, request?.permissions ?? NO_PERMISSIONS, setApproverId);

  if (!request || typeof document === "undefined") return null;

  const finish = (approval: ManagerApproval | null) => {
    const resolve = resolveRef.current;
    resolveRef.current = null;
    setRequest(null);
    setPin("");
    resolve?.(approval);
  };
  const ready = approvalReady(approverId, pin);
  const actions = request.actions.filter((action) => KNOWN_ACTIONS.has(action));

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-scrim p-4 animate-in fade-in duration-200"
      onClick={(event) => {
        if (event.target === event.currentTarget) finish(null);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pos-manager-approval-title"
        className="bg-background w-full max-w-sm rounded-2xl border shadow-2xl animate-in zoom-in-95 slide-in-from-bottom-2 duration-300"
      >
        <div className="flex items-center justify-between border-b px-5 py-4">
          <h2 id="pos-manager-approval-title" className="flex items-center gap-2 text-base font-semibold">
            <ShieldCheck className="h-4 w-4 text-action-ink" />
            {tSafe("pos.managerApproval.title", "Ask a manager")}
          </h2>
          <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full" onClick={() => finish(null)} aria-label={tSafe("pos.managerApproval.cancel", "Cancel")}>
            <X className="h-4 w-4" />
          </Button>
        </div>
        <form
          className="space-y-4 p-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) finish({ userId: approverId, pin });
          }}
        >
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">{tSafe("pos.managerApproval.intro", "This needs someone who may approve it. They pick their name and type their PIN here.")}</p>
            {actions.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {actions.map((action) => (
                  <span key={action} className="rounded-full bg-status-warning/10 px-2.5 py-1 text-xs font-medium text-status-warning-ink">
                    {tSafe(`pos.managerApproval.actions.${action}`, action)}
                  </span>
                ))}
              </div>
            ) : null}
            {request.message ? <p className="text-xs text-muted-foreground">{request.message}</p> : null}
          </div>
          <ApproverPinFields approvers={approvers} approverId={approverId} onApproverChange={setApproverId} pin={pin} onPinChange={setPin} />
          {request.error ? <p className="text-sm text-destructive" role="alert">{request.error}</p> : null}
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" className="rounded-xl" onClick={() => finish(null)}>
              {tSafe("pos.managerApproval.cancel", "Cancel")}
            </Button>
            <Button variant="strong" type="submit" className="rounded-xl px-5" disabled={!ready}>
              {tSafe("pos.managerApproval.approve", "Approve")}
            </Button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
