/** Read-only by default. Apply only after a human has approved the exact dry-run.
 * Uses genuine authenticated Stripe evidence; no fabricated webhook or raw SQL.
 */
import { stripeRecovery } from '../../src/modules/payments/stripe-recovery.js';
import { prisma } from '../../src/database/prisma.js';
import { HttpError } from '../../src/types/http-error.js';

const args = process.argv.slice(2);
const allowed = new Set([
  '--order',
  '--apply',
  '--approve-plan',
  '--expected-attempt',
  '--confirm-original-account',
]);
function value(name: string) {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}
function usage(): never {
  throw new Error(
    'Use --order ID; apply additionally requires --apply --approve-plan SHA256 --expected-attempt UUID --confirm-original-account acct_ID',
  );
}

try {
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (!allowed.has(flag) || args.indexOf(flag) !== i) usage();
    if (flag !== '--apply') {
      if (!args[i + 1] || args[i + 1].startsWith('--')) usage();
      i++;
    }
  }
  const rawOrder = value('--order');
  if (!rawOrder || !/^[1-9]\d*$/.test(rawOrder)) usage();
  const orderId = Number(rawOrder);
  if (!Number.isSafeInteger(orderId) || orderId > 2147483647) usage();
  const apply = args.includes('--apply');
  const digest = value('--approve-plan');
  const attempt = value('--expected-attempt');
  const accountId = value('--confirm-original-account');
  if (apply) {
    if (
      !digest ||
      !/^[a-f0-9]{64}$/.test(digest) ||
      !attempt ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        attempt,
      ) ||
      !accountId ||
      !/^acct_[A-Za-z0-9]+$/.test(accountId)
    )
      usage();
    const result = await stripeRecovery.apply(orderId, attempt, {
      digest,
      accountId,
      originalAccountConfirmed: true,
    });
    console.log(JSON.stringify({ mode: 'apply', ...result }, null, 2));
  } else {
    if (digest || attempt || accountId) usage();
    const report = await stripeRecovery.inspect(orderId);
    const command =
      report.payment?.attemptKey &&
      ['paid', 'expired', 'absent'].includes(report.kind)
        ? `./node_modules/.bin/tsx.cmd apps/api/scripts/qa/recover-payment.ts --order ${orderId} --apply --approve-plan ${report.digest} --expected-attempt ${report.payment.attemptKey} --confirm-original-account ${report.accountId}`
        : null;
    console.log(
      JSON.stringify(
        {
          mode: 'dry-run',
          ...report.summary,
          proposedAction:
            report.kind === 'paid'
              ? 'Confirm through the trusted genuine Stripe event workflow'
              : ['expired', 'absent'].includes(report.kind)
                ? 'Retire only this attempt; preserve the order/history; next customer checkout creates a fresh attempt'
                : 'No replacement permitted',
          authorizationRequired: command !== null,
          originalAccountConfirmationRequired:
            report.safety.requiresOriginalAccountConfirmation,
          recoveryCommand: command,
        },
        null,
        2,
      ),
    );
  }
} catch (error) {
  // Provider errors and payloads can contain payment URLs and credentials.
  const safeMessage =
    error instanceof HttpError && error.statusCode < 500
      ? error.message
      : error instanceof Error && error.message.startsWith('Use --order')
        ? error.message
        : 'Recovery could not verify provider evidence; no recovery was applied';
  console.error(
    JSON.stringify({
      error: safeMessage,
      statusCode: error instanceof HttpError ? error.statusCode : null,
    }),
  );
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
