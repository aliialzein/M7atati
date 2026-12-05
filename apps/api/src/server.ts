import type { Server } from 'node:http';

import { configureLogging, logger } from './utils/logger.js';

let server: Server | undefined;
let prisma: (typeof import('./database/prisma.js'))['prisma'] | undefined;
let shuttingDown = false;
let stopPricingSync: (() => Promise<void>) | undefined;

async function shutdown(exitCode = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  process.exitCode = exitCode;
  const timeout = setTimeout(() => {
    logger.error('Graceful shutdown timed out', {
      event: 'app.shutdown.timed_out',
    });
    process.exit(1);
  }, 30000); // Permit the bounded reference fetch and transaction retries to finish.
  timeout.unref();

  try {
    const httpServer = server;
    if (httpServer?.listening) {
      await new Promise<void>((resolve, reject) => {
        httpServer.close((error) => (error ? reject(error) : resolve()));
      });
    }
  } catch (error) {
    logger.error('Failed to close the HTTP server', {
      event: 'app.shutdown.http_failed',
      error,
    });
    process.exitCode = 1;
  }
  try {
    await stopPricingSync?.();
    await prisma?.$disconnect();
  } catch (error) {
    logger.error('Failed to disconnect from the database', {
      event: 'database.disconnect.failed',
      error,
    });
    process.exitCode = 1;
  } finally {
    clearTimeout(timeout);
    logger.info('Application shutdown completed', {
      event: 'app.shutdown.completed',
      statusCode: process.exitCode,
    });
  }
}

async function start(): Promise<void> {
  let stage = 'environment validation';
  try {
    // Catch configuration failures without printing sensitive driver errors.
    const { env } = await import('./config/env.js');
    configureLogging(env);
    logger.info('Application starting', { event: 'app.starting' });
    stage = 'database initialization';
    ({ prisma } = await import('./database/prisma.js'));
    await prisma.$connect();
    await prisma.$queryRaw`SELECT 1`;
    logger.info('Database connection initialized', {
      event: 'database.connection.succeeded',
    });
    stage = 'HTTP server initialization';
    const { app } = await import('./app.js');
    const host = process.env.HOST?.trim();
    const httpServer = host ? app.listen(env.port, host) : app.listen(env.port);
    server = httpServer;
    await new Promise<void>((resolve, reject) => {
      httpServer.once('listening', resolve);
      httpServer.once('error', reject);
    });
    httpServer.on('error', (error) => fatal('app.server.failed', error));
    logger.info('API is listening', { event: 'app.listening', port: env.port });
    const { startPricingSync } =
      await import('./modules/fuel-prices/pricing.scheduler.js');
    stopPricingSync = startPricingSync();
    process.on('SIGINT', () => {
      void shutdown();
    });
    process.on('SIGTERM', () => {
      void shutdown();
    });
  } catch (error) {
    logger.error('API startup failed', {
      event: 'app.startup.failed',
      stage,
      error,
    });
    await shutdown(1);
  }
}

function fatal(event: string, error: unknown) {
  if (shuttingDown) return;
  logger.error('Fatal application error', { event, error });
  void shutdown(1);
}
process.on('unhandledRejection', (error) =>
  fatal('app.unhandled_rejection', error),
);
process.on('uncaughtException', (error) =>
  fatal('app.uncaught_exception', error),
);
void start();
