/**
 * PostgreSQL rejects NUL in text and jsonb, and jsonb rejects lone UTF-16 surrogates. Broken
 * font encodings can produce both, so every extracted string is normalized before storage.
 */
export function sanitizeExtractedText(text: string): string {
  return text.toWellFormed().split('\u0000').join('');
}
