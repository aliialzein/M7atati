export type LogLevel = 'error' | 'warn' | 'info' | 'debug';
export function loggingConfig(source: NodeJS.ProcessEnv = process.env) {
  const nodeEnv = source.NODE_ENV ?? 'development';
  const override = source.LOG_LEVEL;
  if (
    override !== undefined &&
    !['error', 'warn', 'info', 'debug'].includes(override)
  )
    throw new Error('LOG_LEVEL must be error, warn, info, or debug');
  return {
    level: (override ??
      (nodeEnv === 'production'
        ? 'info'
        : nodeEnv === 'test'
          ? 'error'
          : 'debug')) as LogLevel,
    silent: nodeEnv === 'test' && override === undefined,
    json: nodeEnv === 'production',
  };
}
