import { decode, encode as encodeWithOptions } from 'gpt-tokenizer/encoding/cl100k_base';

/**
 * cl100k_base tokenizer (text-embedding-3-*). Text is untrusted, so strings such as
 * "<|endoftext|>" are always counted as ordinary text, as the embeddings API does, never
 * rejected or treated as control tokens. Shared by chunking and query/context building.
 */
const PLAIN_TEXT = { disallowedSpecial: new Set<string>() };

export const encodeTokens = (text: string): number[] => encodeWithOptions(text, PLAIN_TEXT);
export const countTokens = (text: string): number => encodeTokens(text).length;
export const decodeTokens = (tokens: number[]): string => decode(tokens);
