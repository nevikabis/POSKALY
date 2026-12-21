/**
 * Forgot-password when the store has no email set up: the page shows why
 * instead of the form, and the route refuses with this code rather than say
 * "Check your email" for a link that never goes out. The refusal is the same
 * for every address — it is about the store, never about an account.
 *
 * No server imports here: the client page reads the code too.
 */
export const PASSWORD_RESET_EMAIL_UNAVAILABLE = "PASSWORD_RESET_EMAIL_UNAVAILABLE";

export const PASSWORD_RESET_EMAIL_UNAVAILABLE_MESSAGE =
  "Password reset by email isn't available for this store. Ask your store owner or a manager to reset your password.";
