/** A per-device choice, read once hydrated; a private window or blocked storage reads nothing. */
export function stored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function store(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Not kept on this device: the choice holds for this visit.
  }
}
