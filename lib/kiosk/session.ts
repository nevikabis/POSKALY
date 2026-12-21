/** A kiosk returns to its neutral start screen only after the saved idle period. */
export function kioskSessionIsIdle(input: { lastActivityAt: number; idleSeconds: number; now?: number }): boolean {
  const seconds = Math.max(30, Math.min(600, Math.trunc(input.idleSeconds) || 90));
  return (input.now ?? Date.now()) - input.lastActivityAt >= seconds * 1_000;
}
