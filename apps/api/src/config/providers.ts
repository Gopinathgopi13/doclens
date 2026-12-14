import { createOpenAIEmbeddingProvider } from '../modules/ingestion/embeddings/openai.js';
import type { EmbeddingProvider } from '../modules/ingestion/embeddings/provider.js';
import { createOpenAIGenerationProvider } from '../modules/rag/generation/openai.js';
import type { GenerationProvider } from '../modules/rag/generation/provider.js';
import { embeddingEndpoint, generationEndpoint, type providerSettingsSchema } from './env.js';
import type { z } from 'zod';

type ProviderSettings = z.infer<typeof providerSettingsSchema>;
type EmbeddingSettings = Pick<
  ProviderSettings,
  | 'OPENAI_API_KEY'
  | 'OPENAI_BASE_URL'
  | 'EMBEDDING_API_KEY'
  | 'EMBEDDING_BASE_URL'
  | 'EMBEDDING_MODEL'
  | 'EMBEDDING_DIMENSIONS'
  | 'EMBEDDING_SEND_DIMENSIONS'
>;

/** The configured embedding provider, or null when no embedding key is set. */
export function embeddingProviderFromEnv(
  env: EmbeddingSettings,
  bounds: { timeoutMs: number; maxRetries: number },
): EmbeddingProvider | null {
  const { apiKey, baseUrl } = embeddingEndpoint(env);
  if (!apiKey) return null;
  return createOpenAIEmbeddingProvider({
    apiKey,
    baseUrl,
    model: env.EMBEDDING_MODEL,
    dimensions: env.EMBEDDING_DIMENSIONS,
    sendDimensions: env.EMBEDDING_SEND_DIMENSIONS,
    ...bounds,
  });
}

/** The configured generation provider, or null when no generation key or model is set. */
export function generationProviderFromEnv(env: ProviderSettings): GenerationProvider | null {
  const { apiKey, baseUrl } = generationEndpoint(env);
  if (!apiKey || !env.GENERATION_MODEL) return null;
  return createOpenAIGenerationProvider({
    apiKey,
    baseUrl,
    model: env.GENERATION_MODEL,
    timeoutMs: env.GENERATION_TIMEOUT_MS,
    maxRetries: env.GENERATION_MAX_RETRIES,
    maxOutputTokens: env.GENERATION_MAX_OUTPUT_TOKENS,
    maxTokensField: env.GENERATION_MAX_TOKENS_FIELD,
    ...(env.GENERATION_TEMPERATURE === 'omit' ? {} : { temperature: env.GENERATION_TEMPERATURE }),
  });
}
