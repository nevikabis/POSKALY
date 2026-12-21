"use client";

import * as React from "react";
import { Eraser } from "@/components/icons/i/eraser";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { useKitText } from "./kit-text";
import { isFullSignature, strokesToPath, strokesToPng, textToPng, type SignatureStroke } from "./signature-capture";

export interface SignatureValue {
  svgPath: string;
  /** PNG data URL, black on transparent ("" where no canvas exists). */
  png: string;
  width: number;
  height: number;
  strokes: number;
  signedAt: string;
  signerName?: string;
  typed: boolean;
}

const WIDTH = 560;
const HEIGHT = 160;

/** K10 SignaturePad: draw (or, where the page allows, type) a signature. Pointer events only. */
export function SignaturePad({
  label,
  consent,
  value,
  onChange,
  allowTyped = false,
  signerName,
  signedLine,
  readOnly = false,
  error,
  phoneSheet = true,
}: {
  label: string;
  /** "By signing you agree to the payment plan above." */
  consent?: string;
  value?: SignatureValue | null;
  onChange: (value: SignatureValue | null) => void;
  allowTyped?: boolean;
  signerName?: string;
  /** "Abebe Kebede · 2 Dec 2026, 10:42": the page words the signer line of a signed pad. */
  signedLine?: string;
  readOnly?: boolean;
  error?: string;
  /** On a phone a "Sign" button opens a full-screen sheet; false draws the pad inline. */
  phoneSheet?: boolean;
}) {
  const k = useKitText();
  const [open, setOpen] = React.useState(false);
  const pad = <PadSurface label={label} consent={consent} value={value} onChange={onChange} allowTyped={allowTyped} signerName={signerName} signedLine={signedLine} readOnly={readOnly} error={error} />;

  if (!phoneSheet || readOnly) return <div data-slot="signature-pad">{pad}</div>;
  return (
    <div data-slot="signature-pad">
      <div className="max-sm:hidden">{pad}</div>
      <div className="sm:hidden">
        <p className="mb-1 text-small font-medium">{label}</p>
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger asChild>
            <Button variant="secondary" className="w-full">
              {value ? k("signature.signedChip") : k("signature.sign")}
            </Button>
          </SheetTrigger>
          <SheetContent side="bottom" className="h-full p-4">
            <SheetTitle>{label}</SheetTitle>
            <SheetDescription className="sr-only">{consent ?? label}</SheetDescription>
            <PadSurface label={label} consent={consent} value={value} onChange={onChange} allowTyped={allowTyped} signerName={signerName} signedLine={signedLine} readOnly={false} error={error} tall hideLabel />
            <SheetFooter className="flex-row justify-end">
              <Button onClick={() => setOpen(false)}>{k("signature.done")}</Button>
            </SheetFooter>
          </SheetContent>
        </Sheet>
      </div>
    </div>
  );
}

function PadSurface({
  label,
  consent,
  value,
  onChange,
  allowTyped,
  signerName,
  signedLine,
  readOnly,
  error,
  tall = false,
  hideLabel = false,
}: {
  label: string;
  consent?: string;
  value?: SignatureValue | null;
  onChange: (value: SignatureValue | null) => void;
  allowTyped: boolean;
  signerName?: string;
  signedLine?: string;
  readOnly: boolean;
  error?: string;
  tall?: boolean;
  hideLabel?: boolean;
}) {
  const k = useKitText();
  const height = tall ? 240 : HEIGHT;
  const box = React.useRef<HTMLDivElement>(null);
  const [strokes, setStrokes] = React.useState<SignatureStroke[]>([]);
  const [drawing, setDrawing] = React.useState(false);
  const [typing, setTyping] = React.useState(false);
  const [typedName, setTypedName] = React.useState(signerName ?? "");
  const [tooShort, setTooShort] = React.useState(false);
  const signed = Boolean(value);

  const pointOf = (event: React.PointerEvent): { x: number; y: number } => {
    const rect = box.current?.getBoundingClientRect();
    return { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) };
  };

  const finish = (all: SignatureStroke[]) => {
    if (!isFullSignature(all)) {
      setTooShort(all.length > 0);
      return;
    }
    setTooShort(false);
    const rect = box.current?.getBoundingClientRect();
    const width = Math.round(rect?.width || WIDTH);
    onChange({
      svgPath: strokesToPath(all),
      png: strokesToPng(all, width, height),
      width,
      height,
      strokes: all.length,
      signedAt: new Date().toISOString(),
      signerName,
      typed: false,
    });
  };

  const clear = () => {
    setStrokes([]);
    setTooShort(false);
    setTyping(false);
    onChange(null);
  };

  const commitTyped = () => {
    const name = typedName.trim();
    if (!name) return;
    const width = Math.round(box.current?.getBoundingClientRect().width || WIDTH);
    onChange({ svgPath: "", png: textToPng(name, width, height), width, height, strokes: 0, signedAt: new Date().toISOString(), signerName: name, typed: true });
  };

  const locked = signed || readOnly;
  const path = strokesToPath(strokes);

  return (
    <div className="space-y-2">
      {!hideLabel ? <p className="text-small font-medium">{label}</p> : null}
      {consent ? <p className="text-caption text-ink-2">{consent}</p> : null}
      <div
        ref={box}
        role="img"
        tabIndex={locked ? -1 : 0}
        aria-label={locked ? label : k("signature.padLabel")}
        data-state={signed ? "signed" : drawing ? "signing" : "empty"}
        style={{ height, touchAction: "none" }}
        className={cn(
          "relative w-full max-w-[560px] overflow-hidden rounded-xl border bg-card outline-none focus-visible:ring-[3px] focus-visible:ring-ring-soft",
          error ? "border-status-danger" : "border-border-strong",
          readOnly && "border-transparent",
          drawing && "ring-[3px] ring-ring-soft",
        )}
        onKeyDown={(event) => {
          if (locked) return;
          if (event.key === "Enter" && allowTyped) {
            event.preventDefault();
            setTyping(true);
          } else if (event.key === "Delete") clear();
        }}
        onPointerDown={(event) => {
          if (locked || typing) return;
          event.currentTarget.setPointerCapture?.(event.pointerId);
          setDrawing(true);
          setTooShort(false);
          setStrokes((all) => [...all, [pointOf(event)]]);
        }}
        onPointerMove={(event) => {
          if (!drawing) return;
          const point = pointOf(event);
          setStrokes((all) => all.map((stroke, index) => (index === all.length - 1 ? [...stroke, point] : stroke)));
        }}
        onPointerUp={() => {
          if (!drawing) return;
          setDrawing(false);
          finish(strokes);
        }}
        onPointerCancel={() => setDrawing(false)}
      >
        {!locked ? (
          <>
            <span aria-hidden className="pointer-events-none absolute start-3 text-ink-3" style={{ top: height - 32 - 10 }}>
              ×
            </span>
            <span aria-hidden className="pointer-events-none absolute inset-x-3 border-t border-dashed border-border" style={{ top: height - 32 }} />
          </>
        ) : null}
        {strokes.length === 0 && !typing && !signed ? <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-small text-ink-3">{k("signature.signHere")}</span> : null}
        {signed && value?.typed ? <span className="absolute inset-0 flex items-center ps-4 text-title-1 italic">{value.signerName}</span> : null}
        {signed && !value?.typed && value?.svgPath ? (
          <svg aria-hidden className="absolute inset-0 size-full" viewBox={`0 0 ${value.width} ${value.height}`} preserveAspectRatio="xMidYMid meet">
            <path d={value.svgPath} fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ) : null}
        {!signed && path ? (
          <svg aria-hidden className="pointer-events-none absolute inset-0 size-full">
            <path d={path} fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ) : null}
        {signed && !value?.typed && !value?.svgPath && value?.png ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={value.png} alt="" className="absolute inset-0 size-full object-contain dark:invert" />
        ) : null}
      </div>

      {typing && !signed ? (
        <div className="flex max-w-[560px] gap-2">
          <Input aria-label={k("signature.fullName")} placeholder={k("signature.fullName")} value={typedName} onChange={(event) => setTypedName(event.target.value)} autoFocus />
          <Button onClick={commitTyped} disabled={!typedName.trim()}>
            {k("signature.done")}
          </Button>
        </div>
      ) : null}

      {signed ? (
        <div className="flex max-w-[560px] items-center justify-between gap-3">
          <p className="inline-flex items-center gap-2 text-caption text-ink-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2 py-0.5 font-medium">
              <span aria-hidden className="size-2 rounded-full bg-status-success" />
              {k("signature.signedChip")}
            </span>
            {signedLine}
          </p>
          {!readOnly ? (
            <Button variant="ghost" size="sm" onClick={clear}>
              {k("signature.clearSignAgain")}
            </Button>
          ) : null}
        </div>
      ) : !readOnly ? (
        <div className="flex max-w-[560px] items-center justify-between">
          <Button variant="ghost" size="sm" onClick={clear} disabled={strokes.length === 0 && !typing}>
            <Eraser aria-hidden /> {k("signature.clear")}
          </Button>
          {allowTyped ? (
            <Button variant="link" onClick={() => (typing ? (setTyping(false), setTypedName("")) : setTyping(true))}>
              {typing ? k("signature.drawInstead") : k("signature.typeInstead")}
            </Button>
          ) : null}
        </div>
      ) : null}

      {tooShort ? (
        <p role="alert" className="text-caption text-status-danger-ink">
          {k("signature.tooShort")}
        </p>
      ) : error ? (
        <p role="alert" className="text-caption text-status-danger-ink">
          {error}
        </p>
      ) : null}
    </div>
  );
}
