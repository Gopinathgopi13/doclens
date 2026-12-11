/**
 * TEST-ONLY OpenAI-compatible embeddings endpoint for end-to-end checks without a real API key
 * (compose.e2e.yaml). Returns deterministic vectors derived from SHA-256 of each input. It is
 * never part of the production Compose stack. Run with Node's built-in TypeScript support:
 *   node tests/e2e/embedding-stub.mts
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

http
  .createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/embeddings') {
      res.writeHead(404).end();
      return;
    }
    const parts: Buffer[] = [];
    req.on('data', (chunk: Buffer) => parts.push(chunk));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(parts).toString('utf8')) as {
        input: string[];
        dimensions?: number;
      };
      if (body.dimensions !== DIMENSIONS || !Array.isArray(body.input)) {
        res.writeHead(400).end();
        return;
      }
      const data = body.input.map((text, index) => ({
        object: 'embedding',
        index,
        embedding: vector(text),
      }));
      setTimeout(() => {
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ object: 'list', data }));
      }, DELAY_MS);
    });
  })
  .listen(8080, '0.0.0.0');
