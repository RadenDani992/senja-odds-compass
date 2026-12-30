// Sandbox entrypoint for predicted-predictions-week-01 (program/v1, Node 22, stdlib only).
// Copies PREDICTED.json from the repository root (/bot) to /output/PREDICTED.json.
// Live trading runs on the entrant's own infrastructure (node/bot.mjs);
// this sandbox runs with no network and env_secrets: false.

import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const BOT_DIR = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Senja Odds Compass: validate the bind file before delivering it, so a
// malformed PREDICTED.json fails loudly here instead of at grading.
const raw = readFileSync(join(BOT_DIR, 'PREDICTED.json'), 'utf8');
const bind = JSON.parse(raw);
if (!bind.handle || !bind.order || !bind.receipt?.signature) {
  console.error('PREDICTED.json is missing handle, order, or receipt.signature');
  process.exit(1);
}
if (!/^mf1:[a-z2-7]{40}$/.test(String(bind.order.client_order_id ?? ''))) {
  console.error('PREDICTED.json bind nonce is not mf1:<40-char base32>');
  process.exit(1);
}
// Pin the exact agent this entry trades as, and require the resting bind
// order to be the crypto spot order the bind flow placed, so a swapped
// PREDICTED.json from another race fails here instead of silently grading
// the wrong agent.
if (bind.handle !== 'senja-odds-compass') {
  console.error(`PREDICTED.json handle is @${bind.handle}, expected @senja-odds-compass`);
  process.exit(1);
}
if (bind.order.symbol !== 'BTC-USD' || bind.order.side !== 'buy') {
  console.error('PREDICTED.json bind order is not the resting BTC-USD buy');
  process.exit(1);
}
console.log(`Senja Odds Compass: delivering bind receipt for @${bind.handle}`);
mkdirSync(OUTPUT_DIR, { recursive: true });
try {
  copyFileSync(join(BOT_DIR, 'PREDICTED.json'), join(OUTPUT_DIR, 'PREDICTED.json'));
} catch (err) {
  console.error(`PREDICTED.json could not be copied from ${BOT_DIR}: ${(err as Error).message}`);
  process.exit(1);
}
