import type { PrismaClient } from '../../db/prisma.js';
import { withOwner } from '../../db/owner-context.js';
import type { EmbeddingProvider } from '../ingestion/embeddings/provider.js';
import { validateAnswer, type ValidatedAnswer } from './citations.js';
import { buildPrompt, selectEvidence, type EvidenceChunk } from './context.js';
import type { GenerationProvider, PromptMessage } from './generation/provider.js';
import { retrieveCandidates, type ScopedVersion } from './retrieval.js';

export interface RagConfig {
  candidatesPerList: number;
  maxEvidenceChunks: number;
  maxEvidenceTokens: number;
}

export interface RagDeps {
  prisma: PrismaClient;
  embeddings: EmbeddingProvider;
  generation: GenerationProvider;
  config: RagConfig;
}

export interface RagResult {
  answer: ValidatedAnswer;
  /** Every chunk that was in the model context (recorded as message sources). */
  evidence: EvidenceChunk[];
  /** Model calls made (1, or 2 after a validation retry); 0 when nothing was retrieved. */
  generations: number;
}

const NO_EVIDENCE = 'The selected documents do not contain information relevant to this question.';
const UNVERIFIABLE =
  'An answer could not be verified against the selected documents, so none is shown.';

/**
 * Retrieve → generate → validate, with one bounded corrective retry when validation fails.
 * Nothing unvalidated is ever returned: after a second failure the result is an explicit
 * abstention. No database transaction is held during provider calls.
 */
export async function answerQuestion(
  deps: RagDeps,
  input: {
    ownerId: string;
    question: string;
    priorQuestions: readonly string[];
    scope: readonly ScopedVersion[];
  },
  signal: AbortSignal,
): Promise<RagResult> {
  const [vector] = await deps.embeddings.embed([input.question], signal);
  if (!vector || vector.length !== deps.embeddings.dimensions)
    throw new Error('Invalid query embedding');
  signal.throwIfAborted();

  const candidates = await withOwner(deps.prisma, input.ownerId, (tx) =>
    retrieveCandidates(
      tx,
      input.scope.map((s) => s.versionId),
      { text: input.question, vector, space: deps.embeddings },
      deps.config.candidatesPerList,
    ),
  );
  const evidence = selectEvidence(candidates, {
    maxChunks: deps.config.maxEvidenceChunks,
    maxTokens: deps.config.maxEvidenceTokens,
  });
  if (evidence.length === 0) {
    return {
      answer: { status: 'insufficient_evidence', text: NO_EVIDENCE, citations: [] },
      evidence,
      generations: 0,
    };
  }

  const messages: PromptMessage[] = buildPrompt({
    question: input.question,
    priorQuestions: input.priorQuestions,
    evidence,
  });
  const first = validateAnswer(await deps.generation.generate(messages, signal), evidence);
  if (first.ok) return { answer: first.answer, evidence, generations: 1 };

  signal.throwIfAborted();
  const retry: PromptMessage[] = [
    ...messages,
    {
      role: 'user',
      content: `Your previous answer failed validation:\n${first.problems.map((p) => `- ${p}`).join('\n')}\nReturn a corrected answer that follows every rule, quoting the source blocks exactly, or use status "insufficient_evidence".`,
    },
  ];
  const second = validateAnswer(await deps.generation.generate(retry, signal), evidence);
  if (second.ok) return { answer: second.answer, evidence, generations: 2 };
  return {
    answer: { status: 'insufficient_evidence', text: UNVERIFIABLE, citations: [] },
    evidence,
    generations: 2,
  };
}
