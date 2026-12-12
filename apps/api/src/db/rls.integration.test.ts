import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asOwner,
  createOwnedGraph,
  createUser,
  poolFor,
  type OwnedGraph,
} from '../test/db-helpers.js';
import { withOwner } from './owner-context.js';
import { createPrismaClient } from './prisma.js';

const OWNED_TABLES = [
  'documents',
  'document_versions',
  'document_chunks',
  'ingestion_jobs',
  'conversations',
  'conversation_documents',
  'messages',
  'message_sources',
  'message_citations',
  'chat_requests',
] as const;

/** PostgreSQL error code for insufficient privilege / RLS violations. */
const INSUFFICIENT_PRIVILEGE = '42501';

let admin: pg.Pool;
let app: pg.Pool;
let worker: pg.Pool;
let userA: string;
let userB: string;
let graphA: OwnedGraph;
let graphB: OwnedGraph;

beforeAll(async () => {
  admin = poolFor('migration', 2);
  app = poolFor('app');
  worker = poolFor('worker');
  userA = await createUser(app, 'a');
  userB = await createUser(app, 'b');
  graphA = await createOwnedGraph(admin, userA);
  graphB = await createOwnedGraph(admin, userB);
});

afterAll(async () => {
  await Promise.all([admin.end(), app.end(), worker.end()]);
});

const countVisible = (client: pg.PoolClient, table: string) =>
  client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`).then((r) => r.rows[0]?.n);

const ownersVisible = (client: pg.PoolClient, table: string) =>
  client
    .query<{ owner_id: string }>(`SELECT DISTINCT owner_id FROM ${table}`)
    .then((r) => r.rows.map((row) => row.owner_id));

describe('two-user isolation (runtime role doclens_app)', () => {
  it.each(OWNED_TABLES)('owner A sees only A rows in %s', async (table) => {
    await asOwner(app, userA, async (c) => {
      expect(await ownersVisible(c, table)).toEqual([userA]);
    });
  });

  it("B cannot read A's rows even by exact id", async () => {
    await asOwner(app, userB, async (c) => {
      for (const [table, id] of [
        ['documents', graphA.documentId],
        ['document_versions', graphA.versionId],
        ['document_chunks', graphA.chunkId],
        ['conversations', graphA.conversationId],
        ['messages', graphA.messageId],
      ] as const) {
        const { rowCount } = await c.query(`SELECT 1 FROM ${table} WHERE id = $1`, [id]);
        expect(rowCount, table).toBe(0);
      }
    });
  });

  it("B's updates and deletes of A's rows affect nothing", async () => {
    await asOwner(app, userB, async (c) => {
      const update = await c.query("UPDATE documents SET title = 'pwned' WHERE id = $1", [
        graphA.documentId,
      ]);
      const del = await c.query('DELETE FROM conversations WHERE id = $1', [graphA.conversationId]);
      expect(update.rowCount).toBe(0);
      expect(del.rowCount).toBe(0);
    });
    const { rows } = await admin.query<{ title: string }>(
      'SELECT title FROM documents WHERE id = $1',
      [graphA.documentId],
    );
    expect(rows[0]?.title).toBe('Policy');
    const { rowCount } = await admin.query('SELECT 1 FROM conversations WHERE id = $1', [
      graphA.conversationId,
    ]);
    expect(rowCount).toBe(1);
  });

  it('B cannot insert rows owned by A', async () => {
    await expect(
      asOwner(app, userB, (c) =>
        c.query("INSERT INTO conversations (owner_id, title) VALUES ($1, 'x')", [userA]),
      ),
    ).rejects.toMatchObject({ code: INSUFFICIENT_PRIVILEGE });
  });

  it('B cannot move its own rows to A (owner_id is not updatable)', async () => {
    await expect(
      asOwner(app, userB, (c) =>
        c.query('UPDATE documents SET owner_id = $1 WHERE id = $2', [userA, graphB.documentId]),
      ),
    ).rejects.toMatchObject({ code: INSUFFICIENT_PRIVILEGE });
  });

  it('B cannot attach its conversation to A’s document (cross-owner foreign key)', async () => {
    // owner_id must be B to pass RLS, and (A's document, B) does not exist.
    await expect(
      asOwner(app, userB, (c) =>
        c.query(
          'INSERT INTO conversation_documents (owner_id, conversation_id, document_id) VALUES ($1, $2, $3)',
          [userB, graphB.conversationId, graphA.documentId],
        ),
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('allows normal owner-scoped writes', async () => {
    const id = await asOwner(app, userA, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        "INSERT INTO conversations (owner_id, title) VALUES ($1, 'Mine') RETURNING id",
        [userA],
      );
      return rows[0]?.id;
    });
    expect(id).toBeDefined();
  });
});

describe('missing or invalid owner context', () => {
  it.each(OWNED_TABLES)('%s is empty without owner context', async (table) => {
    await asOwner(app, null, async (c) => {
      expect(await countVisible(c, table)).toBe(0);
    });
  });

  it('denies inserts without owner context', async () => {
    await expect(
      asOwner(app, null, (c) =>
        c.query("INSERT INTO conversations (owner_id, title) VALUES ($1, 'x')", [userA]),
      ),
    ).rejects.toMatchObject({ code: INSUFFICIENT_PRIVILEGE });
  });

  it('treats an empty owner context as no access', async () => {
    await asOwner(app, '', async (c) => {
      expect(await countVisible(c, 'documents')).toBe(0);
    });
  });

  it('fails closed on a malformed owner context', async () => {
    await expect(
      asOwner(app, 'not-a-uuid', (c) => countVisible(c, 'documents')),
    ).rejects.toMatchObject({ code: '22P02' });
  });
});

describe('pooled connections never leak owner context', () => {
  it('context ends at COMMIT and at ROLLBACK on the same physical connection', async () => {
    const single = poolFor('app', 1);
    try {
      const pids = new Set<number>();
      await asOwner(single, userA, async (c) => {
        pids.add(
          (await c.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid ?? 0,
        );
        expect(await countVisible(c, 'documents')).toBeGreaterThan(0);
      });
      await expect(
        asOwner(single, userA, async (c) => {
          pids.add(
            (await c.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid ?? 0,
          );
          await c.query("INSERT INTO conversations (owner_id, title) VALUES ($1, 'rolled back')", [
            userA,
          ]);
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');

      const client = await single.connect();
      try {
        pids.add(
          (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid ?? 0,
        );
        const setting = await client.query<{ v: string | null }>(
          "SELECT current_setting('app.current_owner_id', true) AS v",
        );
        expect(setting.rows[0]?.v ?? '').toBe('');
        expect(await countVisible(client, 'documents')).toBe(0);
      } finally {
        client.release();
      }
      expect(pids.size).toBe(1); // genuinely the same reused connection

      const { rowCount } = await admin.query(
        "SELECT 1 FROM conversations WHERE owner_id = $1 AND title = 'rolled back'",
        [userA],
      );
      expect(rowCount).toBe(0);
    } finally {
      await single.end();
    }
  });

  it('withOwner (Prisma) scopes queries and leaves nothing behind', async () => {
    const single = poolFor('app', 1);
    const prisma = createPrismaClient(single);
    try {
      const mine = await withOwner(prisma, userA, (tx) => tx.document.findMany());
      expect(mine.map((d) => d.ownerId)).toEqual([userA]);

      await expect(
        withOwner(prisma, userA, async (tx) => {
          await tx.conversation.create({ data: { ownerId: userA, title: 'prisma rollback' } });
          throw new Error('abort');
        }),
      ).rejects.toThrow('abort');

      // Outside withOwner there is no owner context: nothing is visible.
      expect(await prisma.document.findMany()).toEqual([]);
      const { rowCount } = await admin.query(
        "SELECT 1 FROM conversations WHERE title = 'prisma rollback'",
      );
      expect(rowCount).toBe(0);
    } finally {
      await prisma.$disconnect();
      await single.end();
    }
  });

  it('withOwner rejects a non-UUID owner id before touching the database', async () => {
    const prisma = createPrismaClient(app);
    await expect(
      withOwner(prisma, "x' OR '1'='1", (tx) => tx.document.findMany()),
    ).rejects.toThrow();
  });
});

describe('row-level security bypass attempts', () => {
  const asApp = <T>(work: (c: pg.PoolClient) => Promise<T>) => asOwner(app, userB, work);

  it.each([
    [
      'disable row security for the session',
      'SET LOCAL row_security = off; SELECT * FROM documents',
    ],
    ['disable RLS on a table', 'ALTER TABLE documents DISABLE ROW LEVEL SECURITY'],
    ['drop a policy', 'DROP POLICY documents_owner_isolation ON documents'],
    ['assume the auth function owner role', 'SET LOCAL ROLE doclens_auth'],
    ['assume the worker role', 'SET LOCAL ROLE doclens_worker'],
    ['read users directly', 'SELECT * FROM users'],
    ['read sessions directly', 'SELECT * FROM sessions'],
    ['read migration history', 'SELECT * FROM _prisma_migrations'],
    ['create objects in public', 'CREATE TABLE sneaky (id int)'],
    [
      'replace the owner function',
      'CREATE OR REPLACE FUNCTION app_current_owner() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$',
    ],
    ['update a chunk', "UPDATE document_chunks SET text = 'x'"],
  ])('cannot %s', async (_label, sql) => {
    await expect(asApp((c) => c.query(sql))).rejects.toMatchObject({
      code: INSUFFICIENT_PRIVILEGE,
    });
  });
});

describe('worker role (doclens_worker)', () => {
  it('sees nothing without owner context and only that owner with it', async () => {
    await asOwner(worker, null, async (c) => {
      expect(await countVisible(c, 'documents')).toBe(0);
    });
    await asOwner(worker, userA, async (c) => {
      expect(await ownersVisible(c, 'documents')).toEqual([userA]);
    });
  });

  it.each([
    'SELECT * FROM users',
    'SELECT * FROM sessions',
    'SELECT content FROM messages',
    "INSERT INTO documents (owner_id, title) VALUES ('00000000-0000-0000-0000-000000000000', 'x')",
    "SELECT * FROM auth_find_credentials('a@b.co')",
  ])('is denied: %s', async (sql) => {
    await expect(asOwner(worker, userA, (c) => c.query(sql))).rejects.toMatchObject({
      code: INSUFFICIENT_PRIVILEGE,
    });
  });
});
