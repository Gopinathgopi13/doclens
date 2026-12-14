import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { parseRetryAfterMs } from '../../../lib/retry-after.js';
import { backoffDelayMs } from '../../ingestion/backoff.js';
import {
  ANSWER_JSON_SCHEMA,
  GenerationProviderError,
  type GenerationProvider,
} from './provider.js';

export interface OpenAIGenerationOptions {
  apiKey: string;
  baseUrl: string;
  model: string;
  timeoutMs: number;
  /** Retries after the first attempt, transient failures only. */
  maxRetries: number;
  maxOutputTokens: number;
  /** Request field for the output limit (default max_completion_tokens). */
  maxTokensField?: 'max_completion_tokens' | 'max_tokens';
  /** Omitted from the request when undefined (some reasoning models only accept the default). */
  temperature?: number;
  retryBaseMs?: number;
  fetchImpl?: typeof fetch;
}

const TRANSIENT_STATUS = new Set([408, 409, 429, 500, 502, 503, 504]);

const completionSchema = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullable().optional(),
        message: z.object({
          content: z.string().nullable().optional(),
          refusal: z.string().nullable().optional(),
        }),
      }),
    )
    .min(1),
});

/**
 * Chat Completions over the OpenAI-compatible HTTP API (OpenAI or any compatible service) with strict JSON-schema structured output, temperature 0 by default, bounded
 * output tokens, a per-request timeout and bounded retries for transient failures. 401/403 fail
 * immediately (misconfigured key: retrying would only waste time). Errors carry only the HTTP
 * status, never response bodies, which can echo prompt content.
 */
export function createOpenAIGenerationProvider(
  options: OpenAIGenerationOptions,
): GenerationProvider {
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = `${options.baseUrl.replace(/\/+$/, '')}/chat/completions`;

  async function attempt(
    messages: Parameters<GenerationProvider['generate']>[0],
    signal: AbortSignal,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${options.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: options.model,
          messages,
          ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
          [options.maxTokensField ?? 'max_completion_tokens']: options.maxOutputTokens,
          response_format: {
            type: 'json_schema',
            json_schema: { name: 'grounded_answer', strict: true, schema: ANSWER_JSON_SCHEMA },
          },
        }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)]),
      });
    } catch (error) {
      if (signal.aborted) throw error;
      const timedOut = (error as { name?: string }).name === 'TimeoutError';
      throw new GenerationProviderError(
        timedOut ? 'Generation request timed out' : 'Generation request failed',
        true,
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw Object.assign(
        new GenerationProviderError(
          `Generation provider returned HTTP ${String(response.status)}`,
          TRANSIENT_STATUS.has(response.status),
          response.status,
        ),
        {
          retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after'), 30_000),
        },
      );
    }
    const parsed = completionSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success)
      throw new GenerationProviderError('Generation response is malformed', false);
    const choice = parsed.data.choices[0];
    if (!choice) throw new GenerationProviderError('Generation response is malformed', false);
    if (choice.finish_reason === 'length' || choice.finish_reason === 'content_filter') {
      // Truncated or filtered output is not an answer. Returning an invalid structure lets the
      // caller's validation retry run, and then abstain, instead of reporting a provider outage.
      return { status: 'incomplete' };
    }
    if (choice.message.refusal || !choice.message.content) {
      // A refusal or empty answer is treated as "cannot answer from the evidence".
      return { status: 'insufficient_evidence', claims: [], explanation: '' };
    }
    try {
      return JSON.parse(choice.message.content) as unknown;
    } catch {
      throw new GenerationProviderError('Generation output is not valid JSON', false);
    }
  }

  return {
    model: options.model,
    async generate(messages, signal) {
      for (let retry = 0; ; retry += 1) {
        try {
          return await attempt(messages, signal);
        } catch (error) {
          const transient = error instanceof GenerationProviderError && error.transient;
          if (!transient || retry >= options.maxRetries || signal.aborted) throw error;
          const hinted = (error as { retryAfterMs?: number }).retryAfterMs;
          await sleep(
            hinted ?? backoffDelayMs(retry + 1, options.retryBaseMs ?? 500, 5_000),
            undefined,
            { signal },
          );
        }
      }
    },
  };
}
