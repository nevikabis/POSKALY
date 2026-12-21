import { itemFieldText, moreRowsText, piecesWord } from "@/lib/invoice-templates/bindings";
import { formatDigits } from "@/lib/invoice-templates/formats";
import { bindingOptions } from "../render-context";
import { mm } from "../styles";
import type { ElementRenderProps } from "../types";
import { visibleRows } from "./product-table";

/** Compact one-line rows ("Cotton T-shirt · TSH-BLU-M ×2"), with "+ N more" when they don't fit and flow is off (main-app §5.7). */
export function ProductRowsElement(props: ElementRenderProps<"productRows">) {
  const { element, context, design, placed } = props;
  const options = bindingOptions(element, design, context);
  const { fields, quantityFormat, showMore } = element.config;
  const rows = visibleRows(props);
  const total = context.items.length;
  // Without flow, a row makes way for the "+ N more" line.
  const truncated = !placed.rows && rows.end < total;
  const end = truncated && showMore ? Math.max(0, rows.end - 1) : rows.end;
  const more = total - end;
  return (
    <div className="it-rows" style={{ display: "flex", flexDirection: "column" }}>
      {context.items.slice(rows.start, end).map((item, index) => {
        const parts: string[] = [];
        for (const key of fields) {
          if (key === "item.qty") {
            const qty = formatDigits(String(item.qty), options.format.digits);
            // A unit that isn't a plain count says itself ("1.25 kg"); pieces read "×2" or "2 pcs".
            parts.push(item.unit ? `${qty} ${item.unit}` : quantityFormat === "pcs" ? `${qty} ${piecesWord(context.words)}` : `×${qty}`);
            continue;
          }
          const text = itemFieldText(key, item, context, options);
          if (text !== null && key !== "item.image") parts.push(text);
        }
        return (
          <div
            key={rows.start + index}
            className={item.row === "comboPart" ? "it-row it-combo-part" : "it-row"}
            data-row={rows.start + index}
            dir="auto"
            style={{
              paddingBottom: mm(element.style.gapMm),
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
              // A combo's part (docs/COMBO_PLAN.md P9): smaller, set in under the combo.
              ...(item.row === "comboPart" ? { fontSize: "0.85em", paddingInlineStart: "1.5em" } : {}),
            }}
          >
            {parts.join(" · ")}
          </div>
        );
      })}
      {truncated && showMore && more > 0 && (
        <div className="it-rows-more" dir="auto" style={{ fontStyle: "italic" }}>
          {moreRowsText(context.words, more, options.format.digits)}
        </div>
      )}
    </div>
  );
}
