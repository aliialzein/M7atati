import assert from 'node:assert/strict';
import type { Prisma } from '../../src/generated/prisma/client.js';

export type Manifest = Record<string, number[] | string[]>;
export type Receipt = {
  key: string;
  reference_date: string;
  fingerprint: string;
  manifest: Manifest;
};
export async function requireCompatibleTarget(
  tx: Prisma.TransactionClient,
  manifest: Manifest,
  emails: string[],
) {
  for (const [table, ids] of Object.entries(manifest)) {
    if (table === 'fuel_types') continue; // Resolved and validated by unique code.
    assert(/^[a-z_]+$/.test(table), 'Invalid fixture table identifier');
    const rows = await tx.$queryRawUnsafe<Array<{ id: number | string }>>(
      `SELECT id FROM public."${table}"`,
    );
    const expected = new Set(ids.map(String));
    assert(
      !rows.some((row) => expected.has(String(row.id))),
      `Fixture ID collision in ${table}`,
    );
  }
  const existing = await tx.$queryRaw<
    Array<{ email: string }>
  >`SELECT lower(email) AS email FROM public.users`;
  assert(
    !existing.some((row) => emails.includes(row.email)),
    'QA email collision; existing accounts will not be overwritten',
  );
  // Other fixture unique keys involve new station/employee IDs and cannot
  // collide once those parent IDs are checked. Order/pricing keys are checked
  // separately because fuel IDs are intentionally shared with existing data.
}

export async function verifyReceipt(
  tx: Prisma.TransactionClient,
  receipt: Receipt,
  manifest: Manifest,
  fingerprint: string,
  explicitDay?: string,
) {
  assert(
    receipt.fingerprint === fingerprint,
    'QA fixture definitions changed since insertion; refuse to modify existing data',
  );
  assert.deepEqual(receipt.manifest, manifest, 'QA receipt manifest differs');
  if (explicitDay)
    assert(
      explicitDay === receipt.reference_date,
      'Explicit reference date differs from existing QA receipt',
    );
  for (const [table, ids] of Object.entries(manifest)) {
    assert(/^[a-z_]+$/.test(table), 'Invalid fixture table identifier');
    const rows = await tx.$queryRawUnsafe<Array<{ id: number | string }>>(
      `SELECT id FROM public."${table}"`,
    );
    const actual = new Set(rows.map((r) => String(r.id)));
    assert(
      ids.every((id) => actual.has(String(id))),
      `Missing fixture identities in ${table}; replay will not recreate them`,
    );
  }
  // Mutable order, workforce, station, permission and password state belongs
  // to testers after insertion. Replays verify ownership evidence and IDs only.
}
