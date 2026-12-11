import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

// Host development convenience: load the repo-root .env if present (Compose/CI pass real
// environment variables instead). Prisma 7 no longer loads .env files itself.
const rootEnv = new URL('../../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

// Prisma CLI configuration (migrate/generate). Migrations run as the privileged migration
// role; runtime processes never use this file. `generate` needs no database URL.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.MIGRATION_DATABASE_URL ?? '' },
});
