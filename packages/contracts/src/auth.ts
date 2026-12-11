import { z } from 'zod';

export const EMAIL_MAX_LENGTH = 254;
export const PASSWORD_MIN_LENGTH = 12;
/** Upper bound keeps Argon2 work per request predictable (and passphrases still fit). */
export const PASSWORD_MAX_LENGTH = 128;

/**
 * Emails are normalized by trimming and lower-casing the whole address. Provider-specific
 * rewriting (dots, plus-tags) is deliberately not applied: those can be distinct mailboxes.
 */
export const emailSchema = z.string().trim().toLowerCase().max(EMAIL_MAX_LENGTH).pipe(z.email());

export const signupRequestSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH),
});
export type SignupRequest = z.infer<typeof signupRequestSchema>;

/** Login does not re-check the signup policy, so policy changes never lock users out. */
export const loginRequestSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const publicUserSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  createdAt: z.iso.datetime(),
});
export type PublicUser = z.infer<typeof publicUserSchema>;

export const authUserResponseSchema = z.object({ user: publicUserSchema });
export type AuthUserResponse = z.infer<typeof authUserResponseSchema>;
