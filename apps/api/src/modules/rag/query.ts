import { AppError } from '../../lib/errors.js';
import { countTokens } from '../ingestion/tokens.js';
import { sanitizeExtractedText } from '../ingestion/text.js';

/** Far above any real question; bounds embedding input and prompt size. */
export const QUESTION_MAX_TOKENS = 600;

/**
 * Questions are untrusted input like document text: remove NUL/lone surrogates, collapse
 * whitespace, and bound the token count (special-token-looking text is plain text).
 */
export function normalizeQuestion(raw: string): string {
  const question = sanitizeExtractedText(raw).replace(/\s+/g, ' ').trim();
  if (!question) throw new AppError(400, 'VALIDATION_ERROR', 'Enter a question.');
  if (countTokens(question) > QUESTION_MAX_TOKENS) {
    throw new AppError(400, 'VALIDATION_ERROR', 'The question is too long.');
  }
  return question;
}
