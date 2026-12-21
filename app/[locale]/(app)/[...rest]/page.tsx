import { notFound } from "next/navigation";

/**
 * An address under the back office that is no page (`/invoice-templates`, `/products/does-not-exist`). With no route to match,
 * Next answered with its own bare 404 outside every layout. Here the `(app)` layout runs first (a visitor signs in) and a
 * member gets the shell's not-found page (`../not-found.tsx`). A catch-all is the last route Next tries, so every real page,
 * the sign-in pages and the full-screen groups keep their own addresses; it names no record and holds no data.
 */
export default function UnknownBackOfficePage(): never {
  notFound();
}
