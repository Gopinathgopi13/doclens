import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger } from './logger.js';

function captureLogger() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(chunk.toString());
      callback();
    },
  });
  return { logger: createLogger({ level: 'info', service: 'api' }, stream), lines };
}

describe('createLogger', () => {
  it('emits structured JSON with service and level labels', () => {
    const { logger, lines } = captureLogger();
    logger.info({ requestId: 'r1' }, 'hello');
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({
      level: 'info',
      service: 'api',
      requestId: 'r1',
      msg: 'hello',
    });
  });

  it('redacts credentials passed in log objects', () => {
    const { logger, lines } = captureLogger();
    logger.info(
      {
        password: 'pw-1',
        user: { token: 'tok-1' },
        req: { headers: { cookie: 'sid=abc', authorization: 'Bearer xyz' } },
      },
      'oops',
    );
    const output = lines.join('');
    for (const secret of ['pw-1', 'tok-1', 'sid=abc', 'Bearer xyz']) {
      expect(output).not.toContain(secret);
    }
    expect(output).toContain('[REDACTED]');
  });
});

describe('error serialization', () => {
  it('keeps name, code, message and stack but drops driver detail fields', () => {
    const { logger, lines } = captureLogger();
    const dbError = Object.assign(new Error('duplicate key value violates unique constraint'), {
      code: '23505',
      detail: 'Key (text)=(private canary) already exists.',
      where: 'SQL statement with private canary',
      parameters: ['private canary'],
    });
    logger.error({ err: new Error('wrapped', { cause: dbError }) }, 'failed');

    const output = lines.join('');
    expect(output).not.toContain('private canary');
    const entry = JSON.parse(output) as { err: { message: string; cause: { code: string } } };
    expect(entry.err.message).toBe('wrapped');
    expect(entry.err.cause.code).toBe('23505');
  });
});
