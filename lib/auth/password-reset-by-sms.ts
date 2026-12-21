/**
 * G8: the forgot-password page's phone path. When codes by text are off (not
 * switched on, SMS not proved, or the day's codes used up) the routes refuse
 * with this code — about the store, the same for every number — and the page
 * offers what is left. No server imports: the page reads it too.
 */
export const PASSWORD_RESET_SMS_UNAVAILABLE = "PASSWORD_RESET_SMS_UNAVAILABLE";

export const PASSWORD_RESET_SMS_UNAVAILABLE_MESSAGE =
  "Password reset by text message isn't available for this store right now.";

/** The one answer to a phone request, whether or not the number has an account. */
export const SMS_CODE_SENT_IF_REGISTERED =
  "If that number is linked to an account, a code is on its way.";

/** The one answer to a wrong, old, spent or unknown code. */
export const SMS_CODE_INVALID = "That code is not right, or it has expired. Ask for a new one.";
