/**
 * TEST-ONLY OpenAI-compatible stub for end-to-end checks without a real API key or network
 * access (compose.e2e.yaml). Never part of the production Compose stack.
 *
 * - POST /v1/embeddings: deterministic vectors derived from SHA-256 of each input.
 * - POST /v1/chat/completions: a naive extractive "model" that quotes the evidence sentence
 *   sharing the most keywords with the question, or abstains. It exists to exercise the real
 *   HTTP client, structured-output parsing, citation validation and storage, not to answer well.
 *
 * Run with Node's built-in TypeScript support: node tests/e2e/openai-stub.mts
 */
import { createHash } from 'node:crypto';
import http from 'node:http';

const DIMENSIONS = 1536;
/** Optional artificial latency, used to test worker shutdown while a job is in flight. */
const DELAY_MS = Number(process.env.STUB_DELAY_MS ?? '0');

function vector(text: string): number[] {
  const seed = createHash('sha256').update(text).digest();
  return Array.from({ length: DIMENSIONS }, (_, i) => ((seed[i % seed.length] ?? 0) - 128) / 128);
}

const STOPWORDS = new Set(
  'a an and are as at be by does did do for from has have how in is it of on or that the this to was what when where which who why will with you your'.split(
    ' ',
  ),
);
const keywords = (text: string) =>
  [...new Set(text.toLowerCase().match(/[a-z0-9<>|_-]{3,}/g) ?? [])].filter(
    (w) => !STOPWORDS.has(w),
  );

function extractive(userContent: string): unknown {
  const question = /Question \(untrusted\): ([\s\S]*)$/.exec(userContent)?.[1] ?? '';
  const wanted = keywords(question);
  let best: { sourceId: string; sentence: string; score: number } | null = null;
  for (const m of userContent.matchAll(
    /<<<SOURCE (S\d+) ([A-Za-z0-9_-]+)>>>\n([\s\S]*?)\n<<<END \1 \2>>>/g,
  )) {
    for (const sentence of (m[3] ?? '').split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim())) {
      if (sentence.length < 12) continue;
      const have = new Set(keywords(sentence));
      const score = wanted.filter((w) => have.has(w)).length;
      if (!best || score > best.score) best = { sourceId: m[1] ?? '', sentence, score };
    }
  }
  if (!best || best.score < 2 || best.score < wanted.length / 2) {
    return {
      status: 'insufficient_evidence',
      claims: [],
      explanation: 'The evidence does not answer the question.',
    };
  }
  return {
    status: 'answered',
    claims: [{ text: best.sentence, sources: [{ sourceId: best.sourceId, quote: best.sentence }] }],
    explanation: '',
  };
}

function send(res: http.ServerResponse, status: number, body: unknown) {
  setTimeout(() => {
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  }, DELAY_MS);
}

http
  .createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (chunk: Buffer) => parts.push(chunk));
    req.on('end', () => {
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(Buffer.concat(parts).toString('utf8')) as Record<string, unknown>;
      } catch {
        res.writeHead(400).end();
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/embeddings') {
        const input = body.input;
        if (body.dimensions !== DIMENSIONS || !Array.isArray(input)) {
          res.writeHead(400).end();
          return;
        }
        send(res, 200, {
          object: 'list',
          data: input.map((text, index) => ({
            object: 'embedding',
            index,
            embedding: vector(String(text)),
          })),
        });
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        const messages = Array.isArray(body.messages)
          ? (body.messages as { role?: string; content?: string }[])
          : [];
        const user = messages.find((m) => m.role === 'user')?.content ?? '';
        send(res, 200, {
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: { role: 'assistant', content: JSON.stringify(extractive(user)) },
            },
          ],
        });
        return;
      }
      res.writeHead(404).end();
    });
  })
  .listen(8080, '0.0.0.0');
