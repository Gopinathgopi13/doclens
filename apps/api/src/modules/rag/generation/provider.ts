/** A chat message sent to the generation model. */
export interface PromptMessage {
  role: 'system' | 'user';
  content: string;
}

/**
 * Answer generation boundary. Implementations return the model's structured output as parsed
 * JSON (unvalidated); the caller validates it. No tools, browsing or function calling: the
 * model only ever sees the supplied evidence.
 */
export interface GenerationProvider {
  readonly model: string;
  generate(messages: readonly PromptMessage[], signal: AbortSignal): Promise<unknown>;
}

/** Content-free provider failure. `transient` failures are retried a bounded number of times. */
export class GenerationProviderError extends Error {
  constructor(
    message: string,
    readonly transient: boolean,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'GenerationProviderError';
  }
}

/** JSON schema for structured output (OpenAI strict mode). Validated again with Zod. */
export const ANSWER_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['status', 'claims', 'explanation'],
  properties: {
    status: { type: 'string', enum: ['answered', 'insufficient_evidence'] },
    claims: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'sources'],
        properties: {
          text: { type: 'string' },
          sources: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['sourceId', 'quote'],
              properties: { sourceId: { type: 'string' }, quote: { type: 'string' } },
            },
          },
        },
      },
    },
    explanation: { type: 'string' },
  },
} as const;
