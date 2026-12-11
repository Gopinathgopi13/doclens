import type { AuthRepository, UserRecord } from '../modules/auth/auth.repository.js';

/** In-memory AuthRepository for unit tests of the service and HTTP layer. */
export function createFakeAuthRepository() {
  const users = new Map<string, UserRecord & { passwordHash: string }>();
  const sessions = new Map<string, { userId: string; expiresAt: Date }>();
  const key = (hash: Buffer) => hash.toString('hex');

  const repository: AuthRepository = {
    createUser(email, passwordHash) {
      if (users.has(email)) return Promise.resolve(null);
      const user = { id: crypto.randomUUID(), email, createdAt: new Date(), passwordHash };
      users.set(email, user);
      const { passwordHash: _passwordHash, ...publicUser } = user;
      return Promise.resolve(publicUser);
    },
    findCredentials(email) {
      return Promise.resolve(users.get(email) ?? null);
    },
    createSession(userId, tokenHash, ttlSeconds) {
      const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
      sessions.set(key(tokenHash), { userId, expiresAt });
      return Promise.resolve(expiresAt);
    },
    resolveSession(tokenHash) {
      const session = sessions.get(key(tokenHash));
      if (!session || session.expiresAt <= new Date()) return Promise.resolve(null);
      const user = [...users.values()].find((u) => u.id === session.userId);
      if (!user) return Promise.resolve(null);
      const { passwordHash: _passwordHash, ...publicUser } = user;
      return Promise.resolve({ user: publicUser, expiresAt: session.expiresAt });
    },
    deleteSession(tokenHash) {
      sessions.delete(key(tokenHash));
      return Promise.resolve();
    },
  };
  return { repository, users, sessions };
}
