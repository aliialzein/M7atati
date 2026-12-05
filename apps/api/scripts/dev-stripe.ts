/** Optional normal-development webhook forwarding. Never logs keys/payloads. */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Stripe from 'stripe';
import { STRIPE_API_VERSION } from '../src/modules/payments/stripe.config.js';

async function main() {
  const file = fileURLToPath(new URL('../.env', import.meta.url));
  const secret = process.env.STRIPE_SECRET_KEY ?? '';
  if (!secret.startsWith('sk_test_'))
    throw Error('Configure a backend sandbox STRIPE_SECRET_KEY first');
  const sync = process.argv.includes('--sync-secret');
  if (process.argv.slice(2).some((a) => a !== '--sync-secret'))
    throw Error('Only --sync-secret is supported');
  const client = new Stripe(secret, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 0,
    timeout: 10000,
  });
  const account = await client.accounts.retrieve(null);
  let binary = 'stripe';
  if (
    process.platform === 'win32' &&
    process.env.APPDATA &&
    existsSync(
      resolve(
        process.env.APPDATA,
        'npm/node_modules/@stripe/cli/platforms.json',
      ),
    )
  ) {
    const shim = resolve(
      process.env.APPDATA!,
      'npm/node_modules/@stripe/cli/bin/shim.js',
    );
    const require = createRequire(shim);
    const platforms = require('../platforms.json') as Record<
      string,
      { pkg: string; bin: string }
    >;
    const platform = platforms[`${process.platform}-${process.arch}`];
    try {
      binary = resolve(
        dirname(require.resolve(`${platform.pkg}/package.json`)),
        'bin',
        platform.bin,
      );
    } catch {
      binary = resolve(dirname(shim), '../vendor/bin', platform.bin);
    }
  }
  const child = spawn(
    binary,
    [
      'listen',
      '--skip-update',
      '--events',
      'checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired',
      '--forward-to',
      'http://127.0.0.1:4000/api/payments/stripe/webhook',
    ],
    {
      windowsHide: true,
      env: { ...process.env, STRIPE_API_KEY: secret },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let buffer = '',
    ready = false;
  const timeout = setTimeout(() => {
    console.error(
      'Stripe listener did not become ready. Check CLI installation, sandbox access and network connectivity.',
    );
    process.exitCode = 1;
    stop();
  }, 30000);
  function stop() {
    clearTimeout(timeout);
    child.kill();
  }
  function output(chunk: Buffer) {
    buffer = (buffer + String(chunk)).slice(-20000);
    if (!ready) {
      const signing = buffer.match(/whsec_[A-Za-z0-9]+/)?.[0];
      if (signing) {
        const matches = signing === process.env.STRIPE_WEBHOOK_SECRET;
        if (!matches && !sync) {
          console.error(
            'Listener signing secret differs from API configuration. Stop the app, run npm run dev:stripe -- --sync-secret, then start the app. No secret was printed.',
          );
          process.exitCode = 1;
          stop();
          return;
        }
        if (!matches) {
          let text = readFileSync(file, 'utf8');
          text = /^STRIPE_WEBHOOK_SECRET=.*$/m.test(text)
            ? text.replace(
                /^STRIPE_WEBHOOK_SECRET=.*$/m,
                `STRIPE_WEBHOOK_SECRET=${signing}`,
              )
            : `${text}\nSTRIPE_WEBHOOK_SECRET=${signing}\n`;
          writeFileSync(file, text);
        }
        ready = true;
        buffer = '';
        clearTimeout(timeout);
        console.log(
          JSON.stringify({
            event: 'payments.dev_listener.ready',
            accountId: account.id,
            sandbox: true,
            port: 4000,
            signingSecretMatches: matches,
            configurationUpdated: !matches,
            requiresApiRestart: !matches,
          }),
        );
      }
    } else {
      for (const match of String(chunk).matchAll(/\[(\d{3})\]\s+POST/g))
        console.log(
          JSON.stringify({
            event: 'payments.dev_listener.forwarded',
            statusCode: Number(match[1]),
          }),
        );
      buffer = '';
    }
  }
  child.stdout.on('data', output);
  child.stderr.on('data', output);
  child.on('error', () => {
    clearTimeout(timeout);
    console.error(
      'Stripe CLI could not start. Install/authenticate the official CLI; see the payment audit.',
    );
    process.exitCode = 1;
  });
  child.on('exit', (code) => {
    clearTimeout(timeout);
    if (!ready)
      console.error(
        'Stripe listener stopped before becoming ready. Check sandbox access and CLI configuration.',
      );
    if (code && !process.exitCode) process.exitCode = code;
  });
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
main().catch(() => {
  console.error(
    'Could not verify the configured Stripe sandbox account. Check sandbox credentials, network and development configuration. No credentials were printed.',
  );
  process.exitCode = 1;
});
