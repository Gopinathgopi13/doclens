import type { OwnerTransaction } from '../../db/owner-context.js';
import { AppError } from '../../lib/errors.js';
import type { Candidate } from './context.js';
import { reciprocalRankFusion } from './fusion.js';

export interface ScopedVersion {
  documentId: string;
  versionId: string;
}

/** The embedding model and vector length questions are embedded with. */
export interface EmbeddingSpace {
  model: string;
  dimensions: number;
}

/**
 * Resolves the requested documents to their active, ready versions under the caller's owner
 * context. Scope is explicit and never widened: every id must be visible (else 404, without
 * revealing whether it exists for someone else) and ready, with vectors from the configured
 * embedding model and length (else 409: the worker re-embeds such documents in the
 * background after a model change, so the conflict is temporary).
 */
export async function resolveScope(
  tx: OwnerTransaction,
  documentIds: readonly string[],
  space: EmbeddingSpace,
): Promise<ScopedVersion[]> {
  const rows = await tx.$queryRaw<
    {
      document_id: string;
      version_id: string | null;
      status: string | null;
      embedding_model: string | null;
      embedding_dimensions: number | null;
    }[]
  >`
    SELECT d.id AS document_id, v.id AS version_id, v.status::text AS status, v.embedding_model,
           v.embedding_dimensions
    FROM documents d LEFT JOIN document_versions v ON v.id = d.active_version_id
    WHERE d.id = ANY(${[...documentIds]}::uuid[])`;
  if (rows.length !== documentIds.length)
    throw new AppError(404, 'NOT_FOUND', 'Document not found.');
  const scope: ScopedVersion[] = [];
  for (const row of rows) {
    if (!row.version_id || row.status !== 'ready') {
      throw new AppError(409, 'VERSION_CONFLICT', 'A selected document is not ready yet.');
    }
    if (row.embedding_model !== space.model || row.embedding_dimensions !== space.dimensions) {
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        'A selected document is being re-indexed for the current search model. Please try again in a few minutes.',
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
  query: { text: string; vector: readonly number[]; space: EmbeddingSpace },
  perList: number,
): Promise<Candidate[]> {
  const versionIds = [...versions];
  // The version's recorded model and length are re-checked in the query itself: a version that
  // was re-embedded (or not yet) since the scope was resolved contributes no vector
  // candidates, instead of being compared in a different vector space.
  const semantic = await tx.$queryRaw<ChunkRow[]>`
    SELECT c.id, c.version_id, c.document_id, c.page_number, c.text
    FROM document_chunks c
    JOIN document_versions v ON v.id = c.version_id
    WHERE c.version_id = ANY(${versionIds}::uuid[])
      AND v.embedding_model = ${query.space.model}
      AND v.embedding_dimensions = ${query.space.dimensions}::int
    ORDER BY c.embedding <=> ${vectorLiteral(query.vector)}::vector, c.id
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
