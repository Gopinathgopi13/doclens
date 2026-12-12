import type { OwnerTransaction } from '../../db/owner-context.js';
import { AppError } from '../../lib/errors.js';
import type { Candidate } from './context.js';
import { reciprocalRankFusion } from './fusion.js';

export interface ScopedVersion {
  documentId: string;
  versionId: string;
}

/**
 * Resolves the requested documents to their active, ready versions under the caller's owner
 * context. Scope is explicit and never widened: every id must be visible (else 404, without
 * revealing whether it exists for someone else) and ready, with vectors from the configured
 * embedding model (else 409).
 */
export async function resolveScope(
  tx: OwnerTransaction,
  documentIds: readonly string[],
  embeddingModel: string,
): Promise<ScopedVersion[]> {
  const rows = await tx.$queryRaw<
    {
      document_id: string;
      version_id: string | null;
      status: string | null;
      embedding_model: string | null;
    }[]
  >`
    SELECT d.id AS document_id, v.id AS version_id, v.status::text AS status, v.embedding_model
    FROM documents d LEFT JOIN document_versions v ON v.id = d.active_version_id
    WHERE d.id = ANY(${[...documentIds]}::uuid[])`;
  if (rows.length !== documentIds.length)
    throw new AppError(404, 'NOT_FOUND', 'Document not found.');
  const scope: ScopedVersion[] = [];
  for (const row of rows) {
    if (!row.version_id || row.status !== 'ready') {
      throw new AppError(409, 'VERSION_CONFLICT', 'A selected document is not ready yet.');
    }
    if (row.embedding_model !== embeddingModel) {
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        'A selected document was indexed with a different embedding model and must be re-uploaded.',
      );
    }
    scope.push({ documentId: row.document_id, versionId: row.version_id });
  }
  return scope;
}

interface ChunkRow {
  id: string;
  version_id: string;
  document_id: string;
  page_number: number;
  text: string;
}

const toCandidate = (row: ChunkRow): Candidate => ({
  chunkId: row.id,
  versionId: row.version_id,
  documentId: row.document_id,
  pageNumber: row.page_number,
  text: row.text,
});

/**
 * Full-text candidates. The query is the OR of the question's own lexemes (to_tsvector removes
 * stop words and stems; quote_literal escapes each lexeme), evaluated with the 'simple'
 * configuration so lexemes are not stemmed twice. No user query syntax is interpreted, so a
 * "-term" cannot turn into a negation that matches everything else. ts_rank_cd still ranks
 * chunks matching more terms higher.
 */
export async function keywordCandidates(
  tx: OwnerTransaction,
  versionIds: string[],
  text: string,
  limit: number,
): Promise<ChunkRow[]> {
  return tx.$queryRaw<ChunkRow[]>`
    WITH q AS (
      SELECT to_tsquery('simple', coalesce(string_agg(quote_literal(lexeme), ' | '), '')) AS query
      FROM unnest(to_tsvector('english', ${text}))
    )
    SELECT c.id, c.version_id, c.document_id, c.page_number, c.text
    FROM document_chunks c, q
    WHERE c.version_id = ANY(${versionIds}::uuid[])
      AND numnode(q.query) > 0
      AND c.search_tsv @@ q.query
    ORDER BY ts_rank_cd(c.search_tsv, q.query) DESC, c.id
    LIMIT ${limit}`;
}

const vectorLiteral = (values: readonly number[]) => `[${values.join(',')}]`;

/**
 * Hybrid retrieval restricted to the scoped active versions *inside* the query (owner RLS plus
 * `version_id = ANY(...)`), so ranking never sees other owners' or obsolete chunks. Exact
 * cosine distance (no ANN index, so no filtered-recall loss) and full-text search each return
 * their top `perList` chunks; Reciprocal Rank Fusion (k = 60) merges them.
 */
export async function retrieveCandidates(
  tx: OwnerTransaction,
  versions: readonly string[],
  query: { text: string; vector: readonly number[] },
  perList: number,
): Promise<Candidate[]> {
  const versionIds = [...versions];
  const semantic = await tx.$queryRaw<ChunkRow[]>`
    SELECT id, version_id, document_id, page_number, text
    FROM document_chunks
    WHERE version_id = ANY(${versionIds}::uuid[])
    ORDER BY embedding <=> ${vectorLiteral(query.vector)}::vector, id
    LIMIT ${perList}`;
  const keyword = await keywordCandidates(tx, versionIds, query.text, perList);
  const byId = new Map<string, Candidate>();
  for (const row of [...semantic, ...keyword]) byId.set(row.id, toCandidate(row));
  return reciprocalRankFusion([semantic.map((r) => r.id), keyword.map((r) => r.id)]).flatMap(
    ({ id }) => {
      const candidate = byId.get(id);
      return candidate ? [candidate] : [];
    },
  );
}
