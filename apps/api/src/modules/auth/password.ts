import { argon2, randomBytes, timingSafeEqual, type Argon2Parameters } from 'node:crypto';

/**
 * Argon2id via Node's built-in implementation, encoded in the standard PHC string format:
 * $argon2id$v=19$m=<KiB>,t=<passes>,p=<lanes>$<salt>$<hash> (unpadded base64).
 * Parameters follow the OWASP minimum recommendation (19 MiB, 2 passes, 1 lane).
 */
const PARAMS = { memory: 19_456, passes: 2, parallelism: 1, tagLength: 32 } as const;
const SALT_BYTES = 16;
const PHC_PATTERN =
  /^\$argon2id\$v=19\$m=(\d{1,7}),t=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9+/]{16,})\$([A-Za-z0-9+/]{16,})$/;

function derive(
  password: string,
  nonce: Buffer,
  params: Omit<Argon2Parameters, 'message' | 'nonce'>,
) {
  return new Promise<Buffer>((resolve, reject) => {
    argon2('argon2id', { ...params, message: password, nonce }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

const b64 = (bytes: Buffer) => bytes.toString('base64').replace(/=+$/, '');

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const hash = await derive(password, salt, PARAMS);
  return `$argon2id$v=19$m=${String(PARAMS.memory)},t=${String(PARAMS.passes)},p=${String(PARAMS.parallelism)}$${b64(salt)}$${b64(hash)}`;
}

/** Constant-time comparison. Malformed or out-of-bounds hashes verify as false. */
export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const match = PHC_PATTERN.exec(encoded);
  if (!match) return false;
  const [, m, t, p, saltB64, hashB64] = match;
  const memory = Number(m);
  const passes = Number(t);
  const parallelism = Number(p);
  // Bound work so a tampered row cannot turn verification into a denial of service.
  if (
    memory < 8_192 ||
    memory > 262_144 ||
    passes < 1 ||
    passes > 10 ||
    parallelism < 1 ||
    parallelism > 8
  ) {
    return false;
  }
  const expected = Buffer.from(hashB64 ?? '', 'base64');
  const actual = await derive(password, Buffer.from(saltB64 ?? '', 'base64'), {
    memory,
    passes,
    parallelism,
    tagLength: expected.length,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
