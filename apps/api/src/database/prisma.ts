import { PrismaPg } from '@prisma/adapter-pg';

import { env } from '../config/env.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { utcDatabaseUrl } from './postgres.js';

const databaseUrl = new URL(env.databaseUrl);
const schema = databaseUrl.searchParams.get('schema') ?? 'public';
if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schema))
  throw new Error('Invalid database schema');
// Prisma queries and raw row locks must target the same schema. This also
// permits isolated PostgreSQL integration runs without touching application rows.
databaseUrl.searchParams.set(
  'options',
  `${databaseUrl.searchParams.get('options') ?? ''} -c search_path=${schema}`.trim(),
);
const adapter = new PrismaPg(
  {
    connectionString: utcDatabaseUrl(databaseUrl.toString()),
    connectionTimeoutMillis: 5000,
    query_timeout: 5000,
  },
  { schema },
);

export const prisma = new PrismaClient({ adapter, log: [] });
