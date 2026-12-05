import winston from 'winston';
import { loggingConfig } from '../config/logging.js';
import { requestContext } from './request-context.js';
import { safeError, safeMessage, safeMetadata } from './log-sanitizer.js';

function logFormat(json: boolean) {
  const sanitize = winston.format((info) => {
    try {
      return {
        [Symbol.for('level')]: info.level,
        level: info.level,
        message:
          info instanceof Error || typeof info.stack === 'string'
            ? 'Application error'
            : safeMessage(info.message),
        ...safeMetadata(info),
        ...(info instanceof Error ? { error: safeError(info) } : {}),
        ...safeMetadata(requestContext.getStore()),
      };
    } catch {
      return {
        [Symbol.for('level')]: info.level,
        level: info.level,
        message: 'Log metadata unavailable',
      };
    }
  });
  const output = json
    ? winston.format.json()
    : winston.format.printf(
        ({ timestamp, level, message, ...meta }) =>
          `${timestamp} ${level}: ${message} ${JSON.stringify(meta)}`,
      );
  return winston.format.combine(sanitize(), winston.format.timestamp(), output);
}
export function createLogger(options = loggingConfig()) {
  const instance = winston.createLogger({
    level: options.level,
    silent: options.silent,
    format: logFormat(options.json),
    transports: [
      new winston.transports.Console({ stderrLevels: ['error', 'warn'] }),
    ],
    exitOnError: false,
  });
  // A failed transport must not turn a committed business operation into an error.
  instance.on('error', () => {});
  return instance;
}
// Bootstrap logging must work even when application environment validation fails.
let initial: ReturnType<typeof loggingConfig>;
try {
  initial = loggingConfig();
} catch {
  initial = loggingConfig({ NODE_ENV: process.env.NODE_ENV });
}
export const logger = createLogger(initial);
export function configureLogging(options: ReturnType<typeof loggingConfig>) {
  logger.format = logFormat(options.json);
  logger.level = options.level;
  logger.silent = options.silent;
}
