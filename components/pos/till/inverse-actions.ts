/**
 * W6-T1 (E-T-5): the till's button rule on a dark surface. Blue is money; every other main step is the dark pill. On a surface that is
 * the dark pill's own colour (the Review summary card, the floating order bar) the pill is drawn the other way round: light fill, dark
 * words. Money stays the accent on every surface.
 */
export const STRONG_ON_INVERSE =
  "bg-ink-fill-foreground text-ink-fill shadow-none hover:bg-ink-fill-foreground/90 active:bg-ink-fill-foreground/80 [&:disabled:not([aria-busy])]:bg-ink-fill-foreground/10 [&:disabled:not([aria-busy])]:text-ink-fill-foreground/40";
