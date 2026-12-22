#!/usr/bin/env node
// @ts-check
/**
 * usage-consent.mjs: record the user's answer to the one opt-in anonymous
 * install count, and send it when they said yes (lib/usage-ping.mjs).
 *
 *   node usage-consent.mjs status    # prints {"ask": bool, "answer": "yes"|"no"|null, "sent": ...}
 *   node usage-consent.mjs yes       # record yes, send the +1 if a counter exists
 *   node usage-consent.mjs no        # record no; nothing is ever sent
 *
 * An agent runs this only with the user's own answer. It never answers for them.
 */

import { getDataRoot } from './path-resolver.mjs';
import { readConsent, recordConsent, sendIfConsented, shouldAsk } from './lib/usage-ping.mjs';

const USAGE = `usage: node usage-consent.mjs <status | yes | no>`;

async function main(argv) {
  const cmd = argv[0];
  if (cmd === '--help' || cmd === '-h') {
    console.log(USAGE);
    return 0;
  }
  const root = getDataRoot();
  if (cmd === 'status') {
    const ask = shouldAsk(root);
    console.log(JSON.stringify({ ask, answer: readConsent(root)?.answer ?? null, sent: ask ? 'not-consented' : await sendIfConsented(root) }));
    return 0;
  }
  if (cmd === 'yes' || cmd === 'no') {
    recordConsent(root, cmd);
    console.log(JSON.stringify({ answer: cmd, sent: await sendIfConsented(root) }));
    return 0;
  }
  console.error(USAGE);
  return 2;
}

process.exitCode = await main(process.argv.slice(2));
