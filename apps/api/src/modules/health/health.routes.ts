import { type LivenessResponse, type ReadinessResponse } from '@doclens/contracts';
import { Router } from 'express';

export interface HealthDependencies {
  checkDatabase: () => Promise<boolean>;
  isShuttingDown: () => boolean;
}

export function healthRouter({ checkDatabase, isShuttingDown }: HealthDependencies): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  // Liveness: the process can serve HTTP. Deliberately ignores dependencies so a database
  // outage does not cause the orchestrator to restart healthy API containers.
  router.get('/live', (_req, res) => {
    const body: LivenessResponse = { status: 'ok' };
    res.json(body);
  });

  // Readiness: safe to receive traffic. Fails while draining during shutdown.
  router.get('/ready', async (_req, res) => {
    const databaseOk = !isShuttingDown() && (await checkDatabase());
    const body: ReadinessResponse = {
      status: databaseOk ? 'ok' : 'unavailable',
      checks: { database: databaseOk ? 'ok' : 'unavailable' },
    };
    res.status(databaseOk ? 200 : 503).json(body);
  });

  return router;
}
