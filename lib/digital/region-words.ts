/**
 * BT T3 Digital Goods (D-773): the region words and the daily limit's bounds as the web reads them (client-safe; the web reaches
 * the database package only through core's client-safe modules). The words live in `@posify/db/vocab/digital/regions`.
 */
export { DIGITAL_REGIONS, MAX_DAILY_LIMIT, REGION_NAMES, REGION_NOTE_MAX, isDigitalRegion, regionLineOf, regionWarns, type DigitalRegion } from "@/lib/pg/vocab/digital/regions";
