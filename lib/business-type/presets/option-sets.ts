import type { PresetOptionTemplate } from "../preset";

/**
 * P3E (D-673): option templates several trades share (Products → Options, offered by the product form's variant manager).
 * English: the business's own rows once written, renamed or extended like any other.
 */

export const COLOUR: PresetOptionTemplate = {
  name: "Colour",
  type: "color",
  values: [
    { value: "Black", colorCode: "#111111" },
    { value: "White", colorCode: "#ffffff" },
    { value: "Grey", colorCode: "#8a8a8a" },
    { value: "Red", colorCode: "#c62828" },
    { value: "Blue", colorCode: "#1e5bd8" },
    { value: "Green", colorCode: "#2e7d32" },
    { value: "Brown", colorCode: "#6d4c41" },
    { value: "Beige", colorCode: "#d8c3a5" },
  ],
};

export const CLOTHING_SIZE: PresetOptionTemplate = { name: "Size", values: ["XS", "S", "M", "L", "XL", "XXL"] };

export const SHOE_SIZE: PresetOptionTemplate = { name: "Shoe size", values: ["36", "37", "38", "39", "40", "41", "42", "43", "44", "45"] };

export const DEVICE_COLOUR: PresetOptionTemplate = {
  name: "Colour",
  type: "color",
  values: [
    { value: "Black", colorCode: "#111111" },
    { value: "White", colorCode: "#ffffff" },
    { value: "Silver", colorCode: "#c0c0c0" },
    { value: "Gold", colorCode: "#d4af37" },
    { value: "Blue", colorCode: "#1e5bd8" },
  ],
};

export const STORAGE: PresetOptionTemplate = { name: "Storage", values: ["64 GB", "128 GB", "256 GB", "512 GB", "1 TB"] };
