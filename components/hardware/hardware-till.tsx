"use client";

import { useEffect, useState } from "react";
import { useShell } from "@/components/shell/shell-provider";
import { onTillSaleFinished, registerAddInterceptor, registerTillExtension, type TillExtensionContext } from "@/components/pos/till-extensions";
import { Button } from "@/components/restaurant/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { api, native } from "@/lib/api/native";
import { CHARGE_CODES, type Piece } from "@/lib/hardware/hardware-view";
import {
  blankCharge,
  chargeCartLine,
  chargeDraftProblems,
  chargeLabelOf,
  itemsWithPieces,
  pickedLength,
  pickerPieces,
  shouldPickPieces,
  togglePiece,
  type ChargeDraft,
  type PickPiece,
} from "@/lib/hardware/till-hardware";
import { setTillHardwareState, tillHardwareState, useTillHardwareState, type PendingPick } from "@/lib/hardware/till-hardware-store";
import { useHardwareT } from "./pickers";

/**
 * BT HF (D-761; 08-hardware.md "Cut pieces", "Transport, loading, cutting charges"): the browser till's hardware module,
 * mounted with the till's other modules (components/pos/pos-extensions.ts).
 *
 * - The piece picker: with `hardware.cut_pieces` on and the till online, an item that has pieces at the branch opens the
 *   picker as it is added (pieces by length, from the pieces route); the line sells the pieces picked, its quantity their
 *   total. "Sell by length" adds it as the till always did. The items with pieces are read once a till session, again after
 *   each sale; offline nothing is asked.
 * - The Charges button (Settings → Inventory "Invoice charges" on): transport, loading, cutting or other, an amount and a
 *   note, each the custom line the sale writer reads (`charge: { code }`), taxed and printed as the sale's custom lines are
 *   (a custom line needs the price override right, or a manager's approval, as at any till); removed like any line.
 */
const CUT_PIECES = "hardware.cut_pieces";
const CHARGE_WORDS: Record<(typeof CHARGE_CODES)[number], string> = { transport: "Transport charge", loading: "Loading charge", cutting: "Cutting charge", other: "Other charge" };

function useSwitches() {
  const shell = useShell();
  return { piecesOn: (shell?.features ?? []).includes(CUT_PIECES), chargesOn: (shell?.features ?? []).includes("charges") };
}

// BT port wave 2: each charge code's system product, read once a till session (online; a till offline adds no charge it never read).
// Posmic POS-107 (16ed5588c): with the group the sale taxes it at the till's branch, so the cart's total is the sale's.
type ChargeProducts = { products: Record<string, string>; taxGroups: Record<string, string | null> };
let chargeProducts: Promise<ChargeProducts> | null = null;
let chargeProductsBranch = "";
function chargeProductOf(code: string, branchId: string): Promise<{ productId: string; taxGroupId: string | null } | undefined> {
  if (chargeProductsBranch !== branchId) chargeProducts = null;
  chargeProductsBranch = branchId;
  chargeProducts ??= fetch(`/api/v1/invoice-charges/products?locationId=${encodeURIComponent(branchId)}`, { credentials: "same-origin" })
    .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
    .then((body: { data?: Partial<ChargeProducts> }) => ({ products: body.data?.products ?? {}, taxGroups: body.data?.taxGroups ?? {} }))
    .catch(() => {
      chargeProducts = null;
      return { products: {}, taxGroups: {} };
    });
  return chargeProducts.then(({ products, taxGroups }) => (products[code] ? { productId: products[code]!, taxGroupId: taxGroups[code] ?? null } : undefined));
}

async function readPieces(query: { locationId: string; productId?: string; variantId?: string; limit: number }): Promise<Piece[]> {
  const answer = (await native(api.GET("/api/v1/hardware/pieces", { params: { query } as never }))) as { pieces?: Piece[] };
  return answer.pieces ?? [];
}

// The add interceptor reads the store as the host last set it: a till that has not read the pieces yet asks nothing.
registerAddInterceptor("hardware-pieces", ({ product, variant, proceed }) => {
  const now = tillHardwareState();
  if (!shouldPickPieces({ on: now.piecesOn, offline: now.offline, available: now.available, productId: product._id, variantId: variant?._id ?? null })) return false;
  setTillHardwareState({ pick: { product, variant, proceed } });
  return true;
});

function ChargesButton(context: TillExtensionContext) {
  const t = useHardwareT();
  const { chargesOn } = useSwitches();
  if (!chargesOn || !context.addLine) return null;
  return (
    <Button type="button" variant="secondary" size="sm" onClick={() => setTillHardwareState({ chargesOpen: true })} data-testid="hardware-charges-button">
      {t("hardware.till.charges", "Charges")}
    </Button>
  );
}

function ChargesDialog(context: TillExtensionContext) {
  const t = useHardwareT();
  const [draft, setDraft] = useState<ChargeDraft>(blankCharge());
  const [shown, setShown] = useState(false);
  const [failed, setFailed] = useState(false);
  const problems = chargeDraftProblems(draft);
  const close = () => {
    setDraft(blankCharge());
    setShown(false);
    setTillHardwareState({ chargesOpen: false });
  };
  const add = async () => {
    setShown(true);
    if (Object.keys(problems).length > 0 || !context.addLine) return;
    const product = await chargeProductOf(draft.code, context.branchId);
    if (!product) {
      setFailed(true);
      return;
    }
    const kind = t(`hardware.till.charge.${draft.code}`, CHARGE_WORDS[draft.code]);
    context.addLine(chargeCartLine(draft, chargeLabelOf(kind, draft.note), `${draft.code}-${Date.now().toString(36)}`, product.productId, product.taxGroupId));
    close();
  };
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : close())}>
      <DialogContent className="max-w-md" data-testid="hardware-charges-dialog">
        <DialogHeader>
          <DialogTitle>{t("hardware.till.chargesTitle", "Add a charge")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <NativeSelect aria-label={t("hardware.till.chargeKind", "Charge")} value={draft.code} onChange={(event) => setDraft({ ...draft, code: event.target.value as ChargeDraft["code"] })}>
            {CHARGE_CODES.map((code) => (
              <option key={code} value={code}>
                {t(`hardware.till.charge.${code}`, CHARGE_WORDS[code])}
              </option>
            ))}
          </NativeSelect>
          <Input aria-label={t("hardware.till.amount", "Amount")} inputMode="decimal" placeholder={t("hardware.till.amount", "Amount")} value={draft.amount} onChange={(event) => setDraft({ ...draft, amount: event.target.value })} />
          {shown && problems.amount ? <p className="text-sm text-destructive">{t("hardware.till.amountProblem", problems.amount)}</p> : null}
          <Input aria-label={t("hardware.till.note", "Note")} placeholder={t("hardware.till.notePlaceholder", "Note (printed on the line)")} maxLength={200} value={draft.note} onChange={(event) => setDraft({ ...draft, note: event.target.value })} />
          <p className="text-xs text-muted-foreground">{t("hardware.till.chargeHint", "Taxed and printed as the sale's other lines. Remove it from the cart before paying if it was a mistake.")}</p>
          {failed ? <p className="text-sm text-destructive">{t("hardware.till.chargeUnavailable", "The charge could not be added: try again online.")}</p> : null}
          {context.isOffline ? <p className="text-xs text-muted-foreground">{t("hardware.till.chargeOffline", "Offline: the charge goes with the sale when it syncs.")}</p> : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={close}>
            {t("hardware.common.cancel", "Cancel")}
          </Button>
          <Button type="button" onClick={add} data-testid="hardware-charges-add">
            {t("hardware.till.addCharge", "Add charge")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PiecePicker({ pick, context }: { pick: PendingPick; context: TillExtensionContext }) {
  const t = useHardwareT();
  const [pieces, setPieces] = useState<PickPiece[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const productId = pick.product._id;
  const variantId = pick.variant?._id ?? null;
  useEffect(() => {
    let live = true;
    readPieces({ locationId: context.branchId, productId, ...(variantId ? { variantId } : {}), limit: 200 })
      .then((rows) => {
        if (!live) return;
        const list = pickerPieces(rows, { productId, variantId });
        // None left (sold since the till read them): the item sells by length, nothing asked.
        if (list.length === 0) finish(null);
        else setPieces(list);
      })
      .catch(() => {
        if (live) finish(null);
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productId, variantId, context.branchId]);
  function finish(extra: { pieces: Array<{ id: string; code?: string; length: number }> } | null) {
    setTillHardwareState({ pick: null });
    pick.proceed(extra);
  }
  const total = pieces ? pickedLength(pieces, picked) : 0;
  const unit = pieces?.[0]?.unitSymbol ?? pick.product.unit.symbol;
  const take = () => {
    if (!pieces || picked.length === 0) return;
    finish({ pieces: pieces.filter((piece) => picked.includes(piece.id)).map((piece) => ({ id: piece.id, code: piece.code, length: piece.length })) });
  };
  const name = pick.variant?.name ? `${pick.product.name} ${pick.variant.name}` : pick.product.name;
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : setTillHardwareState({ pick: null }))}>
      <DialogContent className="max-w-md" data-testid="hardware-piece-picker">
        <DialogHeader>
          <DialogTitle>{t("hardware.till.piecesTitle", "Pieces of {name}", { name })}</DialogTitle>
        </DialogHeader>
        {pieces === null ? (
          <p className="text-sm text-muted-foreground">{t("hardware.till.loading", "Loading…")}</p>
        ) : (
          <ul className="max-h-[320px] space-y-1 overflow-y-auto" aria-label={t("hardware.till.piecesList", "Pieces, shortest first")}>
            {pieces.map((piece) => (
              <li key={piece.id}>
                <label className="flex cursor-pointer items-center gap-3 rounded-control border px-3 py-2 text-sm">
                  <input type="checkbox" checked={picked.includes(piece.id)} onChange={() => setPicked((now) => togglePiece(now, piece.id))} data-testid={`hardware-piece-${piece.code}`} />
                  <span className="font-medium tabular-nums">
                    {piece.length} {piece.unitSymbol}
                  </span>
                  <span className="text-muted-foreground">{piece.code}</span>
                  {piece.remnant ? <span className="rounded bg-muted px-1.5 text-xs">{t("hardware.till.remnant", "Remnant")}</span> : null}
                  {piece.bin ? <span className="ms-auto text-xs text-muted-foreground">{piece.bin}</span> : null}
                </label>
              </li>
            ))}
          </ul>
        )}
        <p className="text-sm tabular-nums" data-testid="hardware-piece-total">
          {t("hardware.till.piecesTotal", "Picked: {total} {unit}", { total, unit })}
        </p>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => finish(null)} data-testid="hardware-piece-by-length">
            {t("hardware.till.byLength", "Sell by length")}
          </Button>
          <Button type="button" onClick={take} disabled={picked.length === 0} data-testid="hardware-piece-take">
            {t("hardware.till.takePieces", "Sell these pieces")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function HardwareHost(context: TillExtensionContext) {
  const { piecesOn, chargesOn } = useSwitches();
  const { pick, chargesOpen } = useTillHardwareState();
  const branchId = context.branchId;

  useEffect(() => {
    setTillHardwareState({ piecesOn, offline: context.isOffline });
  }, [piecesOn, context.isOffline]);

  // The items with pieces at the branch: once a till session, again after each sale (online, pieces on).
  useEffect(() => {
    if (!piecesOn || context.isOffline || !branchId) {
      setTillHardwareState({ available: null });
      return;
    }
    let live = true;
    const load = () =>
      readPieces({ locationId: branchId, limit: 500 })
        .then((rows) => {
          if (live) setTillHardwareState({ available: itemsWithPieces(rows) });
        })
        .catch(() => {
          if (live) setTillHardwareState({ available: null });
        });
    void load();
    const stop = onTillSaleFinished(() => void load());
    return () => {
      live = false;
      stop();
    };
  }, [piecesOn, context.isOffline, branchId]);

  return (
    <>
      {pick ? <PiecePicker key={`${pick.product._id}:${pick.variant?._id ?? ""}`} pick={pick} context={context} /> : null}
      {chargesOn && chargesOpen ? <ChargesDialog {...context} /> : null}
    </>
  );
}

registerTillExtension({ name: "hardware-till", toolbar: ChargesButton, host: HardwareHost });
