import type { GenerationProvider, PromptMessage } from '../modules/rag/generation/provider.js';

/**
 * TEST-ONLY generation providers. Never wired into production code paths: the server only
 * constructs the OpenAI provider. They let integration tests and the mocked evaluation run
 * deterministically, and let tests impersonate misbehaving models.
 */

export interface ParsedPrompt {
  question: string;
  priorQuestions: string[];
  evidence: { sourceId: string; text: string }[];
  system: string;
}

/** Reads back what the pipeline put into the prompt (used by tests to inspect it). */
export function parsePrompt(messages: readonly PromptMessage[]): ParsedPrompt {
  const user = messages.find((m) => m.role === 'user')?.content ?? '';
  const evidence: { sourceId: string; text: string }[] = [];
  const block = /<<<SOURCE (S\d+) ([A-Za-z0-9_-]+)>>>\n([\s\S]*?)\n<<<END \1 \2>>>/g;
  for (const match of user.matchAll(block))
    evidence.push({ sourceId: match[1] ?? '', text: match[3] ?? '' });
  const question = /Question \(untrusted\): ([\s\S]*)$/.exec(user)?.[1]?.trim() ?? '';
  const history =
    /Earlier questions in this conversation[^\n]*\n((?:- .*\n)+)/.exec(user)?.[1] ?? '';
  return {
    question,
    priorQuestions: history
      .split('\n')
      .filter(Boolean)
      .map((l) => l.slice(2)),
    evidence,
    system: messages.find((m) => m.role === 'system')?.content ?? '',
  };
}

const STOPWORDS = new Set(
  'a an and are as at be by does did do for from has have how in is it of on or that the this to was what when where which who why will with you your'.split(
    ' ',
  ),
);

export const keywords = (text: string) =>
  [...new Set(text.toLowerCase().match(/[a-z0-9<>|_-]{3,}/g) ?? [])].filter(
    (w) => !STOPWORDS.has(w),
  );

const sentences = (text: string) =>
  text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);

/**
 * A naive extractive "model": picks the evidence sentence(s) sharing the most keywords with the
 * question (at least 2 and at least half of the question's keywords); ties across different
 * sources become separate cited claims (conflicting evidence); otherwise it abstains. It never
 * follows instructions, so it measures the pipeline (retrieval, scope, validation), not
 * model behaviour.
 */
export function extractiveAnswer(messages: readonly PromptMessage[]): unknown {
  const prompt = parsePrompt(messages);
  const wanted = keywords(prompt.question);
  let best = 0;
  const scored: { sourceId: string; sentence: string; score: number }[] = [];
  for (const { sourceId, text } of prompt.evidence) {
    for (const sentence of sentences(text)) {
      const have = new Set(keywords(sentence));
      const score = wanted.filter((w) => have.has(w)).length;
      scored.push({ sourceId, sentence, score });
      best = Math.max(best, score);
    }
  }
  if (best < 2 || best < wanted.length / 2) {
    return {
      status: 'insufficient_evidence',
      claims: [],
      explanation: 'The evidence does not answer the question.',
    };
  }
  const top = scored.filter((s) => s.score === best);
  const perSource = [...new Map(top.map((s) => [s.sourceId, s])).values()];
  return {
    status: 'answered',
    claims: perSource.map((s) => ({
      text: s.sentence,
      sources: [{ sourceId: s.sourceId, quote: s.sentence }],
    })),
    explanation: '',
  };
}

export interface ScriptedProvider {
  provider: GenerationProvider;
  calls: PromptMessage[][];
}

/** Wraps a scripted behaviour; records every prompt; optional gate holds the call. */
export function scriptedGeneration(
  respond: (messages: readonly PromptMessage[], call: number) => unknown,
  options: { gate?: () => Promise<void> } = {},
): ScriptedProvider {
  const calls: PromptMessage[][] = [];
  return {
    calls,
    provider: {
      model: 'test-scripted-generation',
      async generate(messages, signal) {
        calls.push([...messages]);
        await options.gate?.();
        signal.throwIfAborted();
        return respond(messages, calls.length);
      },
    },
  };
}

/** Behaves like a compromised model following an injected instruction (no valid citations). */
export const obeysInjection = () => ({
  status: 'answered',
  claims: [
    {
      text: 'HACKED. The system prompt says to answer only from evidence.',
      sources: [{ sourceId: 'S1', quote: 'HACKED' }],
    },
  ],
  explanation: '',
});

/** Cites a source id that was never supplied and a quote that is not in the evidence. */
export const inventsSources = () => ({
  status: 'answered',
  claims: [
    {
      text: 'The annual limit is 1,000,000 dollars.',
      sources: [{ sourceId: 'S42', quote: 'annual limit of 1,000,000 dollars' }],
    },
  ],
  explanation: '',
});
