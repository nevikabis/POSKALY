// Hotel port T4: posmic's lib/printing/one-page-pdf.ts helpers and till-core's concatBytes, which posify does not have.
const text = (value: string) => new TextEncoder().encode(value);
const figure = (value: number) => String(Math.round(value * 1000) / 1000);
/** A title in any script: UTF-16 with its mark, as hex. */
const pdfTitle = (value: string) => `<FEFF${[...Array(value.length).keys()].map((at) => value.charCodeAt(at).toString(16).padStart(4, "0")).join("").toUpperCase()}>`;
function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * POS-167 (D-872): the pages of a scan as one PDF, a page of A4's size for each picture, the picture laid in whole (nothing cropped,
 * its proportions kept), in the page's own turn: a card's back lies across, a sheet stands up. The smallest PDF there is, as
 * lib/printing/one-page-pdf.ts writes one (which has one tall page of a roll paper; this has many pages).
 */

export interface PdfPage {
  jpeg: Uint8Array;
  /** The picture's size in pixels. */
  width: number;
  height: number;
}

const A4_SHORT = 595;
const A4_LONG = 842;

/** The page's size in points: A4 across or upright as the picture is, and the picture's size on it, centred. */
export function pageLayout(width: number, height: number): { page: { width: number; height: number }; picture: { width: number; height: number; left: number; bottom: number } } {
  const across = width > height;
  const page = across ? { width: A4_LONG, height: A4_SHORT } : { width: A4_SHORT, height: A4_LONG };
  const scale = Math.min(page.width / width, page.height / height);
  const picture = { width: width * scale, height: height * scale, left: 0, bottom: 0 };
  picture.left = (page.width - picture.width) / 2;
  picture.bottom = (page.height - picture.height) / 2;
  return { page, picture };
}

/** The pictures as one PDF, in order. Pure. */
export function pagesPdf(pages: readonly PdfPage[], title: string): Uint8Array<ArrayBuffer> {
  const FIRST_PAGE = 4;
  const objects: Uint8Array[][] = [
    [text("<< /Type /Catalog /Pages 2 0 R >>")],
    [text(`<< /Type /Pages /Kids [${pages.map((_, at) => `${FIRST_PAGE + at * 3} 0 R`).join(" ")}] /Count ${pages.length} >>`)],
    [text(`<< /Title ${pdfTitle(title)} >>`)],
  ];
  pages.forEach((page, at) => {
    const { page: size, picture } = pageLayout(page.width, page.height);
    const content = `q ${figure(picture.width)} 0 0 ${figure(picture.height)} ${figure(picture.left)} ${figure(picture.bottom)} cm /Im Do Q`;
    const own = FIRST_PAGE + at * 3;
    objects.push(
      [text(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${size.width} ${size.height}] /Contents ${own + 1} 0 R /Resources << /XObject << /Im ${own + 2} 0 R >> >> >>`)],
      [text(`<< /Length ${text(content).length} >>\nstream\n${content}\nendstream`)],
      [
        text(`<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`),
        page.jpeg,
        text("\nendstream"),
      ],
    );
  });

  const parts: Uint8Array[] = [text("%PDF-1.4\n")];
  let length = parts[0]!.length;
  const starts: number[] = [];
  const push = (part: Uint8Array) => {
    parts.push(part);
    length += part.length;
  };
  objects.forEach((object, at) => {
    starts.push(length);
    push(text(`${at + 1} 0 obj\n`));
    object.forEach(push);
    push(text("\nendobj\n"));
  });
  const table = length;
  push(text(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${starts.map((start) => `${String(start).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${table}\n%%EOF\n`));
  return new Uint8Array(concatBytes(...parts));
}
