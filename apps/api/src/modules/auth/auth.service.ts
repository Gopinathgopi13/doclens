import type { LoginRequest, SignupRequest } from '@doclens/contracts';
import { randomBytes } from 'node:crypto';
import { AppError } from '../../lib/errors.js';
import type { AuthRepository, UserRecord } from './auth.repository.js';
import { hashPassword, verifyPassword } from './password.js';
import {
  generateSessionToken,
  hashSessionToken,
  isWellFormedSessionToken,
} from './session-token.js';

export interface IssuedSession {
  user: UserRecord;
  /** Raw token for the cookie. Never logged, never returned in a response body. */
  token: string;
  expiresAt: Date;
}

export interface AuthService {
  signup(input: SignupRequest, currentToken?: string): Promise<IssuedSession>;
  login(input: LoginRequest, currentToken?: string): Promise<IssuedSession>;
  logout(currentToken?: string): Promise<void>;
  authenticate(token: string | undefined): Promise<UserRecord | null>;
}

export interface AuthServiceOptions {
  repository: AuthRepository;
  sessionTtlSeconds: number;
}

const invalidCredentials = () =>
  new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');

export function createAuthService({
  repository,
  sessionTtlSeconds,
}: AuthServiceOptions): AuthService {
  // Verified against when the email is unknown, so both failure paths cost exactly one Argon2
  // run and response timing does not reveal which emails are registered. Computed eagerly at
  // startup so even the first unknown-email login does not pay an extra hash.
  const dummyHash = hashPassword(randomBytes(32).toString('hex'));
  dummyHash.catch(() => undefined); // surfaced when awaited; never an unhandled rejection

  /** Always mints a new token (session fixation defense) and revokes any presented one. */
  async function issueSession(user: UserRecord, currentToken?: string): Promise<IssuedSession> {
    if (currentToken !== undefined && isWellFormedSessionToken(currentToken)) {
      await repository.deleteSession(hashSessionToken(currentToken));
    }
    const token = generateSessionToken();
    const expiresAt = await repository.createSession(
      user.id,
      hashSessionToken(token),
      sessionTtlSeconds,
    );
    return { user, token, expiresAt };
  }

  return {
    async signup({ email, password }, currentToken) {
      const passwordHash = await hashPassword(password);
      const user = await repository.createUser(email, passwordHash);
      if (!user) {
        throw new AppError(
          409,
          'EMAIL_ALREADY_REGISTERED',
          'An account with this email already exists.',
        );
      }
      return issueSession(user, currentToken);
    },

    async login({ email, password }, currentToken) {
      const credentials = await repository.findCredentials(email);
      if (!credentials) {
        await verifyPassword(password, await dummyHash);
        throw invalidCredentials();
      }
      if (!(await verifyPassword(password, credentials.passwordHash))) throw invalidCredentials();
      const { passwordHash: _passwordHash, ...user } = credentials;
      return issueSession(user, currentToken);
    },

    async logout(currentToken) {
      if (currentToken !== undefined && isWellFormedSessionToken(currentToken)) {
        await repository.deleteSession(hashSessionToken(currentToken));
      }
    },

    async authenticate(token) {
      // Malformed tokens are rejected without a database round trip.
      if (token === undefined || !isWellFormedSessionToken(token)) return null;
      const session = await repository.resolveSession(hashSessionToken(token));
      return session?.user ?? null;
    },
  };
}
