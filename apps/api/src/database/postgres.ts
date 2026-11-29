/** Keep the adapter's UTC datetime parameters and timestamp reader unambiguous. */
export function utcDatabaseUrl(connectionString: string): string {
  const url = new URL(connectionString);
  // pg gives URL options precedence over PoolConfig.options. Preserve other
  // startup settings and put UTC last so an earlier timezone cannot override it.
  const options = url.searchParams.get('options');
  url.searchParams.set(
    'options',
    `${options ? `${options} ` : ''}-c timezone=UTC`,
  );
  return url.toString();
}
