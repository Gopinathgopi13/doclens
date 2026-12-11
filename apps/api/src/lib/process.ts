import type { Logger } from '../infrastructure/logger.js';

/**
 * Runs a process entry point. Startup failures (including invalid configuration) are written
 * as a single structured line and exit non-zero so the container restarts visibly.
 */
export function runMain(service: string, main: () => Promise<void> | void): void {
  const fail = (msg: string) => (error: unknown) => {
    const err = error instanceof Error ? { name: error.name, message: error.message } : {};
    console.error(JSON.stringify({ level: 'fatal', service, msg, err }));
    process.exit(1);
  };
  // Unhandled failures leave the process in an unknown state: log one structured line and
  // exit so the container restarts.
  process.on('unhandledRejection', fail('unhandled promise rejection'));
  process.on('uncaughtException', fail('uncaught exception'));
  Promise.resolve().then(main).catch(fail('startup failed'));
}

/**
 * Registers graceful shutdown on SIGTERM/SIGINT. `cleanup` should stop intake and release
 * resources; if it does not finish within `timeoutMs` the process exits anyway.
 */
export function onShutdown(logger: Logger, timeoutMs: number, cleanup: () => Promise<void>) {
  let started = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (started) return;
    started = true;
    logger.info({ signal }, 'shutting down');
    setTimeout(() => {
      logger.error({ timeoutMs }, 'shutdown timed out; forcing exit');
      process.exit(1);
    }, timeoutMs).unref();
    cleanup().then(
      () => process.exit(0),
      (error: unknown) => {
        logger.error({ err: error }, 'shutdown failed');
        process.exit(1);
      },
    );
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
