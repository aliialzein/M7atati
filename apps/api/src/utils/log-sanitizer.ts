// Allowlisted metadata only. Never inspect request bodies, user records or provider
// payloads. Discard arbitrary error messages: drivers often embed SQL/credentials.
const numbers = new Set([
  'userId',
  'actorId',
  'targetId',
  'stationId',
  'employeeId',
  'orderId',
  'attendanceId',
  'paymentId',
  'shiftId',
  'deviceId',
  'durationMs',
  'statusCode',
  'count',
  'recordCount',
  'attempt',
  'port',
  'managerId',
  'tariffId',
  'referenceId',
  'policyVersion',
  'fuelTypeId',
]);
const labels = new Set([
  'currency',
  'event',
  'module',
  'operation',
  'reason',
  'errorCode',
  'dataSource',
  'provider',
  'method',
  'role',
  'format',
  'stage',
  'outcome',
]);
export function safeError(value: unknown, depth = 0): Record<string, unknown> {
  if (!(value instanceof Error) || depth > 2) return { name: 'Error' };
  const name = [
    'Error',
    'TypeError',
    'RangeError',
    'SyntaxError',
    'HttpError',
    'ZodError',
    'AbortError',
    'PrismaClientKnownRequestError',
    'PrismaClientInitializationError',
    'StripeError',
  ].includes(value.name)
    ? value.name
    : 'Error';
  // Keep application source locations, never the error's first line or arbitrary
  // function names, SQL, URLs, provider data or local absolute home directory.
  const stack = (value.stack ?? '')
    .slice(0, 8000)
    .split('\n')
    .slice(1, 20)
    .flatMap((line) => {
      const location = line.match(
        /[/\\]((?:src|scripts)[/\\][a-zA-Z0-9_./\\-]+:\d+:\d+)/,
      );
      return location ? [location[1].replaceAll('\\', '/')] : [];
    })
    .slice(0, 8);
  const code =
    'code' in value &&
    typeof value.code === 'string' &&
    /^(?:P\d{4}|EACCES|EPERM|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|40001|40P01)$/.test(
      value.code,
    )
      ? value.code
      : undefined;
  return {
    name,
    ...(code ? { errorCode: code } : {}),
    ...('type' in value &&
    typeof value.type === 'string' &&
    [
      'StripeConnectionError',
      'StripeAuthenticationError',
      'StripePermissionError',
      'StripeInvalidRequestError',
      'StripeAPIError',
      'StripeIdempotencyError',
      'StripeRateLimitError',
    ].includes(value.type)
      ? {
          providerErrorType: value.type,
          ...('code' in value &&
          typeof value.code === 'string' &&
          /^[a-z_]{1,80}$/.test(value.code)
            ? { providerErrorCode: value.code }
            : {}),
          ...('param' in value &&
          typeof value.param === 'string' &&
          [
            'expires_at',
            'allowed_payment_method_types',
            'payment_method_types',
            'currency',
            'line_items',
          ].includes(value.param)
            ? { providerParameter: value.param }
            : {}),
          ...('statusCode' in value && typeof value.statusCode === 'number'
            ? { providerStatusCode: value.statusCode }
            : {}),
          ...('detail' in value && value.detail instanceof Error
            ? { network: safeError(value.detail, depth + 1) }
            : {}),
        }
      : {}),
    stack,
    ...(value.cause ? { cause: safeError(value.cause, depth + 1) } : {}),
  };
}
export function safeMetadata(
  value: unknown,
  depth = 0,
  seen = new WeakSet<object>(),
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || depth > 3 || seen.has(value))
    return {};
  seen.add(value);
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(value).slice(0, 40)) {
    // Getters and custom serializers are never executed by the logger.
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor)) continue;
    const item: unknown = descriptor.value;
    if (['managerId', 'stationId'].includes(key) && item === null)
      result[key] = null;
    else if (
      numbers.has(key) &&
      typeof item === 'number' &&
      Number.isFinite(item)
    )
      result[key] = item;
    else if (
      labels.has(key) &&
      typeof item === 'string' &&
      /^[a-zA-Z0-9_. -]{1,100}$/.test(item)
    )
      result[key] = item;
    else if (
      key === 'providerEventId' &&
      typeof item === 'string' &&
      /^evt_[A-Za-z0-9_]{1,100}$/.test(item)
    )
      result[key] = item;
    else if (
      key === 'requestId' &&
      typeof item === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        item,
      )
    )
      result[key] = item;
    else if (
      key === 'route' &&
      typeof item === 'string' &&
      /^[/a-zA-Z0-9_:\-*]{1,200}$/.test(item)
    )
      result[key] = item;
    else if (key === 'error') result.error = safeError(item);
    else if (key === 'metadata')
      result.metadata = safeMetadata(item, depth + 1, seen);
    else if (
      ['replayed', 'isActive'].includes(key) &&
      typeof item === 'boolean'
    )
      result[key] = item;
  }
  return result;
}
export function safeMessage(value: unknown) {
  if (typeof value !== 'string') return 'Application event';
  return Array.from(value.slice(0, 300))
    .map((character) => {
      const point = character.charCodeAt(0);
      return point < 32 || point === 127 || point === 8232 || point === 8233
        ? ' '
        : character;
    })
    .join('')
    .replace(
      /(?:[a-z]+:\/\/|Bearer\s+|(?:password|token|secret|key)\s*[=:]\s*)\S+/gi,
      '[REDACTED]',
    )
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED]');
}
