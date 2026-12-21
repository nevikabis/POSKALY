"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { renderBarcodeSvg } from "@/lib/barcode/render";
import type { TagLabel } from "@/lib/tags/tags-view";

/**
 * BT Wave 1 Lane S (D-778): the tags' labels drawn in the browser (the same lines the `label` print job carries): the title, the
 * small line, a Code 128 barcode and a QR of the code, each as the format says. Printed with the page (`window.print()`), the
 * rest of the screen hidden by `print:hidden`.
 */

function barcodeOf(value: string | null): string | null {
  if (!value) return null;
  try {
    return renderBarcodeSvg(value, { format: "code128", heightMm: 9, includeText: true, scale: 2 });
  } catch {
    return null;
  }
}

function QrImage({ value }: { value: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    QRCode.toDataURL(value, { margin: 1, width: 160, errorCorrectionLevel: "M" })
      .then((url) => {
        if (live) setSrc(url);
      })
      .catch(() => setSrc(null));
    return () => {
      live = false;
    };
  }, [value]);
  return src ? <img src={src} alt={value} className="h-16 w-16" /> : <span className="inline-block h-16 w-16" />;
}

export function TagLabelSheet({ labels }: { labels: readonly TagLabel[] }) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 print:grid-cols-3 print:gap-1" data-testid="tag-label-sheet">
      {labels.map((label, index) => {
        const svg = barcodeOf(label.barcode);
        return (
          <article key={`${label.code}-${index}`} className="flex break-inside-avoid items-center gap-2 rounded-md border p-2 text-[11px] leading-tight">
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-semibold">{label.title}</p>
              {label.subtitle ? <p className="truncate text-ink-3">{label.subtitle}</p> : null}
              {svg ? <div className="mt-1 [&_svg]:h-10 [&_svg]:w-full" dangerouslySetInnerHTML={{ __html: svg }} /> : <p className="mt-1 font-mono text-[14px]">{label.code}</p>}
            </div>
            {label.qr ? <QrImage value={label.qr} /> : null}
          </article>
        );
      })}
    </div>
  );
}
