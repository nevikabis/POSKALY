/**
 * Who may use the media library. One business, one library: the question is
 * only whether the account edits anything that carries an image.
 *
 * Deleting a stored file breaks every record that still points at it, so
 * that stays with the storage section's permission, where the library's
 * management page lives.
 */
export const MEDIA_UPLOAD_PERMISSIONS = [
  "products.create",
  "products.edit",
  "customers.create",
  "customers.edit",
  "suppliers.create",
  "suppliers.edit",
  "settings.general",
  // The receipt's logo (Settings → Receipt) and the pictures in print templates.
  "settings.receipt",
  // The maintenance page's background image.
  "settings.maintenance",
  // The till's advertisement (Settings → POS, or the till's Aisle layout).
  "settings.pos",
  "settings.storage",
  // posify-cloud (POS-146): the pictures of a hotel's room types and rooms.
  "hotel.setup",
] as const;

export const MEDIA_DELETE_PERMISSIONS = ["settings.storage"] as const;
