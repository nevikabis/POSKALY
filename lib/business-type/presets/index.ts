// CG3 W4-T11: one file per new industry preset; the catalogue appends them in this order. BT T1 Clinic (D-754): Clinic after Salon & Spa,
// so Salon & Spa stays the industry whose seeds an owner's added services vertical brings (industry-starter.ts seedIndustryOf).
import type { Industry } from "../catalogue";
import { AUTO_PARTS } from "./auto-parts";
import { CLINIC } from "./clinic";
import { DIGITAL_GOODS } from "./digital-goods";
import { ELECTRONICS_INSTALLMENTS } from "./electronics-installments";
import { GYM } from "./gym";
import { HARDWARE } from "./hardware";
import { HOTEL } from "./hotel";
import { LAUNDRY } from "./laundry";
import { SALON_CLINIC } from "./salon-clinic";
import { WHOLESALE } from "./wholesale";
// Catering port (D-805): Catering last, so the restaurant stays the industry whose seeds an added restaurant vertical brings.
import { CATERING } from "./catering";

export const CG3_INDUSTRIES: readonly Industry[] = [WHOLESALE, SALON_CLINIC, CLINIC, DIGITAL_GOODS, ELECTRONICS_INSTALLMENTS, HARDWARE, GYM, HOTEL, LAUNDRY, AUTO_PARTS, CATERING];
