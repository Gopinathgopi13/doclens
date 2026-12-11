/** Cheap structural checks on raw bytes before any parser touches them. */

const PDF_SIGNATURE = Buffer.from('%PDF-', 'latin1');

/** PDF readers accept the header within the first 1024 bytes; so do we, no further. */
export function hasPdfSignature(bytes: Uint8Array): boolean {
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 1024));
  return head.indexOf(PDF_SIGNATURE) !== -1;
}

/**
 * True when the file declares a security handler (trailer or xref-stream /Encrypt entry).
 * This also catches owner-password-only encryption, which PDF.js opens without a password.
 */
export function declaresEncryption(bytes: Uint8Array): boolean {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
  return /\/Encrypt\s*(\d+\s+\d+\s+R|<<)/.test(text);
}
