import { ApiError, ValidationError } from "@/lib/api/errors";

/**
 * A route that takes a file reads its body through here, never with a bare
 * `request.formData()`: that throws a TypeError on any other content type (a
 * JSON body, a missing header), which surfaced as a 500 and an "Unhandled
 * error" in the log for every such call (Q1's HTTP sweep; X1 saw three).
 * The wrong type is the caller's mistake: 415. A form that does not parse: 400.
 */

const FORM_CONTENT_TYPE = /^\s*(multipart\/form-data|application\/x-www-form-urlencoded)\b/i;

export class UnsupportedMediaTypeError extends ApiError {
  constructor(message = "Send this as a form upload (multipart/form-data)") {
    super(message, 415, "UNSUPPORTED_MEDIA_TYPE");
    this.name = "UnsupportedMediaTypeError";
  }
}

/** Refuses a body that is not a form before anything reads it. */
export function assertFormContentType(request: Pick<Request, "headers">): void {
  if (!FORM_CONTENT_TYPE.test(request.headers.get("content-type") ?? "")) {
    throw new UnsupportedMediaTypeError();
  }
}

/** The request's form: 415 for another content type, 400 for a form that does not parse. */
export async function readFormBody(request: Request): Promise<FormData> {
  assertFormContentType(request);
  try {
    return await request.formData();
  } catch {
    throw new ValidationError("The uploaded form could not be read");
  }
}
