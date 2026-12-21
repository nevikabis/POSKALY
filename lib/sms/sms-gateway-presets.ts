/**
 * Gym & Club fixes (G27): the Bangladesh SMS gateway, BulkSMSBD's request (POST a form to its API with the key, the sender ID, the
 * number without its plus and the text). Settings → SMS offers it as a starting point for the HTTP gateway; the key stays a stored
 * secret (it fills `{{api_key}}`), never shown back.
 */
export const BANGLADESH_SMS_GATEWAY = {
  url: "https://bulksmsbd.net/api/smsapi",
  method: "POST" as const,
  encoding: "form" as const,
  authHeaderName: "",
  bodyTemplate: "api_key={{api_key}}&type=text&number={{to_digits}}&senderid={{from}}&message={{body}}",
  messageIdPath: "",
};
