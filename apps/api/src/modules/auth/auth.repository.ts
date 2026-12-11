import type { PrismaClient } from '../../db/prisma.js';

export interface UserRecord {
  id: string;
  email: string;
  createdAt: Date;
}

export interface CredentialsRecord extends UserRecord {
  passwordHash: string;
}

export interface SessionRecord {
  user: UserRecord;
  expiresAt: Date;
}

/**
 * Persistence for authentication. Every call goes through the SECURITY DEFINER auth_*
 * functions (prisma/migrations/*_roles_rls_auth): the runtime role has no direct privileges
 * on users or sessions. All values are bound parameters.
 */
export interface AuthRepository {
  /** Returns null when the email is already registered. */
  createUser(email: string, passwordHash: string): Promise<UserRecord | null>;
  findCredentials(email: string): Promise<CredentialsRecord | null>;
  createSession(userId: string, tokenHash: Buffer, ttlSeconds: number): Promise<Date>;
  resolveSession(tokenHash: Buffer): Promise<SessionRecord | null>;
  deleteSession(tokenHash: Buffer): Promise<void>;
}

interface UserRow {
  id: string;
  email: string;
  created_at: Date;
}

const toUser = (row: UserRow): UserRecord => ({
  id: row.id,
  email: row.email,
  createdAt: row.created_at,
});

export function createAuthRepository(prisma: PrismaClient): AuthRepository {
  return {
    async createUser(email, passwordHash) {
      const rows = await prisma.$queryRaw<UserRow[]>`
        SELECT id, email, created_at FROM auth_create_user(${email}, ${passwordHash})`;
      return rows[0] ? toUser(rows[0]) : null;
    },

    async findCredentials(email) {
      const rows = await prisma.$queryRaw<(UserRow & { password_hash: string })[]>`
        SELECT id, email, password_hash, created_at FROM auth_find_credentials(${email})`;
      const row = rows[0];
      return row ? { ...toUser(row), passwordHash: row.password_hash } : null;
    },

    async createSession(userId, tokenHash, ttlSeconds) {
      const rows = await prisma.$queryRaw<{ expires_at: Date }[]>`
        SELECT auth_create_session(${userId}::uuid, ${tokenHash}, ${ttlSeconds}::integer) AS expires_at`;
      const expiresAt = rows[0]?.expires_at;
      if (!expiresAt) throw new Error('auth_create_session returned no expiry');
      return expiresAt;
    },

    async resolveSession(tokenHash) {
      const rows = await prisma.$queryRaw<(UserRow & { user_id: string; expires_at: Date })[]>`
        SELECT user_id, email, created_at, expires_at FROM auth_resolve_session(${tokenHash})`;
      const row = rows[0];
      return row
        ? {
            user: { id: row.user_id, email: row.email, createdAt: row.created_at },
            expiresAt: row.expires_at,
          }
        : null;
    },

    async deleteSession(tokenHash) {
      // $executeRaw: the function returns void, which $queryRaw cannot deserialize.
      await prisma.$executeRaw`SELECT auth_delete_session(${tokenHash})`;
    },
  };
}
