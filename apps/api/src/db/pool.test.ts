import { describe, expect, it } from 'vitest';
import { createLogger } from '../infrastructure/logger.js';
import { checkDatabase, createPool } from './pool.js';

describe('checkDatabase', () => {
  it('returns false instead of throwing when the database is unreachable', async () => {
    // Port 1 on loopback refuses connections immediately.
    const pool = createPool(
      'postgres://nobody:nothing@127.0.0.1:1/none',
      createLogger({ level: 'silent', service: 'api' }),
      'test',
    );
    try {
      await expect(checkDatabase(pool, 3_000)).resolves.toBe(false);
    } finally {
      await pool.end();
    }
  });
});
