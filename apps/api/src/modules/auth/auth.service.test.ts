import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../../lib/errors.js';
import { createFakeAuthRepository } from '../../test/fake-auth.js';
import { createAuthService } from './auth.service.js';
import type * as PasswordModule from './password.js';
import { hashPassword, verifyPassword } from './password.js';

vi.mock('./password.js', async (importOriginal) => {
  const actual = await importOriginal<typeof PasswordModule>();
  return {
    ...actual,
    hashPassword: vi.fn(actual.hashPassword),
    verifyPassword: vi.fn(actual.verifyPassword),
  };
});

const PASSWORD = 'correct horse battery staple';

function setup() {
  const fake = createFakeAuthRepository();
  const service = createAuthService({ repository: fake.repository, sessionTtlSeconds: 3_600 });
  return { ...fake, service };
}

describe('auth service', () => {
  it('signs up, then authenticates with the issued token', async () => {
    const { service } = setup();
    const issued = await service.signup({ email: 'a@b.co', password: PASSWORD });
    expect(issued.user.email).toBe('a@b.co');
    expect(issued.user).not.toHaveProperty('passwordHash');
    expect((await service.authenticate(issued.token))?.id).toBe(issued.user.id);
  });

  it('rejects duplicate signups with EMAIL_ALREADY_REGISTERED', async () => {
    const { service } = setup();
    await service.signup({ email: 'a@b.co', password: PASSWORD });
    await expect(service.signup({ email: 'a@b.co', password: PASSWORD })).rejects.toMatchObject({
      status: 409,
      code: 'EMAIL_ALREADY_REGISTERED',
    });
  });

  it('runs one password verification for unknown emails too (timing parity)', async () => {
    const { service } = setup();
    await service.signup({ email: 'a@b.co', password: PASSWORD });
    const verify = vi.mocked(verifyPassword);
    verify.mockClear();

    const unknown = service.login({ email: 'nobody@b.co', password: PASSWORD });
    await expect(unknown).rejects.toBeInstanceOf(AppError);
    await expect(service.login({ email: 'a@b.co', password: 'wrong' })).rejects.toMatchObject({
      code: 'INVALID_CREDENTIALS',
    });
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it('revokes a presented session on login and signup (fixation defense)', async () => {
    const { service } = setup();
    const first = await service.signup({ email: 'a@b.co', password: PASSWORD });
    const second = await service.login({ email: 'a@b.co', password: PASSWORD }, first.token);

    expect(second.token).not.toBe(first.token);
    expect(await service.authenticate(first.token)).toBeNull();
    expect(await service.authenticate(second.token)).not.toBeNull();

    const other = await service.signup({ email: 'c@d.co', password: PASSWORD }, second.token);
    expect(await service.authenticate(second.token)).toBeNull();
    expect(await service.authenticate(other.token)).not.toBeNull();
  });

  it('logout revokes the session; malformed tokens never reach the repository', async () => {
    const { service, repository } = setup();
    const issued = await service.signup({ email: 'a@b.co', password: PASSWORD });
    await service.logout(issued.token);
    expect(await service.authenticate(issued.token)).toBeNull();

    const resolve = vi.spyOn(repository, 'resolveSession');
    expect(await service.authenticate('not a token')).toBeNull();
    expect(await service.authenticate(undefined)).toBeNull();
    expect(resolve).not.toHaveBeenCalled();
  });

  it('prepares the dummy hash at startup, so no login pays an extra Argon2 run', async () => {
    const hash = vi.mocked(hashPassword);
    hash.mockClear();
    const { service } = setup();
    expect(hash).toHaveBeenCalledTimes(1); // eager dummy hash

    hash.mockClear();
    await expect(service.login({ email: 'nobody@b.co', password: PASSWORD })).rejects.toMatchObject(
      {
        code: 'INVALID_CREDENTIALS',
      },
    );
    expect(hash).not.toHaveBeenCalled();
  });
});
