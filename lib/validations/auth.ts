import * as z from "zod";

/**
 * The sign-in form's schema. Kept apart from a barrel because the form runs
 * in the browser: importing every server schema would drag their lib
 * dependencies into the sign-in page.
 *
 * No sign-up schema: accounts are created by the install wizard and the Team
 * page, never by the person signing in.
 */
export const LoginSchema = z.object({
  email: z
    .string()
    .trim()
    .email("Invalid email address")
    .transform((value) => value.toLowerCase()),
  password: z.string().min(1, "Password is required"),
});

export type LoginInput = z.infer<typeof LoginSchema>;
