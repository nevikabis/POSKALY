import "server-only";

/**
 * The QZ Tray key pair, from the environment: `QZ_TRAY_CERTIFICATE` (the
 * certificate each till's QZ Tray is told to trust) and `QZ_TRAY_PRIVATE_KEY`
 * (the key that signs its print requests). PEM text; a value written on one
 * line with `\n` escapes (as most `.env` files and container panels need) is
 * turned back into lines. Empty when not set.
 */
export function qzTrayPem(name: "QZ_TRAY_CERTIFICATE" | "QZ_TRAY_PRIVATE_KEY"): string {
  return (process.env[name] || "").replace(/\\n/g, "\n").trim();
}
