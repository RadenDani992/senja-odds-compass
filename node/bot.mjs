// Senja Odds Compass — live prediction-market bot for predicted-predictions-week-01.
// Runs on the entrant's own machine against https://api.predicted.gg (paper).
// Every race order is tagged client_order_id "mf1.<commit8>.<n>".
//
// Strategy: diversified favorite carry. Prediction markets systematically
// overprice longshots and underprice favorites (favorite-longshot bias), and
// near-expiry favorites also converge toward $1 as time passes. The bot buys
// liquid favorites priced 0.86-0.97 with tight spreads, at most two contracts
// per correlated cluster (Cuba, Bitcoin thresholds, Fed, best-AI-model, ...,
// second at half size), 3% of equity each, at most 16 positions / 36%
// deployed, cash-paid, no leverage. Exits: take profit at bid >= 0.995, cut
// if the bid falls 13 points below entry (thesis broken) or under 0.68.
// MPPM(gamma=10) punishes daily swings, so UTC-day tail truncation flattens
// and halts for the day at -1.8% (stop) or +1.4% (lock) — calibrated wider
// than predicted.gg's entry friction (fees ~0.37%/side, fill slippage above
// the quoted ask, marks below the quoted bid; measured ~1.15% of equity at
// 32% deployed on a first live test, ~0.47% at 25% deployed on a second),
// so the stop reacts to real moves, not to the act of entering. Positions
// still open at the deadline are held to their mark instead of paying the
// spread to flatten.
//
// Prices: predicted.gg sends no market prices, so quotes come from
// Polymarket's public Gamma API (bestBid/bestAsk per market question),
// matched to the contracts predicted.gg lists. NO ask = 1 - YES bid.
//
// Env: CT_API_KEY, RACE_COMMIT8 (required); BOT_STATE, POLL_SEC, SCAN_SEC,
// DRY_RUN=1 (log orders, place none), ONCE=1 (single cycle) optional.

import { readFileSync, writeFileSync } from 'node:fs';

const API = (process.env.PREDICTED_API_URL || process.env.CT_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const API_KEY = process.env.CT_API_KEY?.trim();
const COMMIT8 = (process.env.RACE_COMMIT8 || '').trim().toLowerCase();
const STATE_PATH = process.env.BOT_STATE || new URL('./bot-state.json', import.meta.url).pathname;
const POLL_SEC = Math.max(20, Number(process.env.POLL_SEC) || 60);
const SCAN_SEC = Math.max(120, Number(process.env.SCAN_SEC) || 600);
const DRY_RUN = process.env.DRY_RUN === '1';
const ONCE = process.env.ONCE === '1';
const RACE_END = Date.parse('2027-01-02T23:47:00Z');

// Two tiers, sized by tail risk. Core favorites 0.86-0.97 at 3% of equity;
// near-expiry extreme favorites 0.97-0.99 (resolve inside the window) at
// half size, harvesting convergence with a bounded gap loss. The listed
// universe is only ~48 markets in a handful of correlated clusters, so a
// cluster may hold a second contract at half size (cluster cap 4.5%);
// long-dated contracts (>180d to end) also get half size. Spread and
// liquidity filters keep out contracts whose predicted.gg mark can stray
// far from the quoted book; the liquidity floor sits at $40k because live
// Gamma liquidity for the best candidates oscillated around $48-52k and a
// $50k floor delayed fills by hours without improving fill quality.
const ASK_MIN = 0.86, ASK_MAX = 0.97;      // core favorite band
const EXTREME_ASK_MAX = 0.99;              // near-expiry extreme favorites
const MAX_SPREAD = 0.015;
const MIN_VOL24 = 20_000;
const MIN_LIQUIDITY = 40_000;
const MAX_POSITIONS = 16;
const POS_FRAC = 0.03;                     // 3% of equity per core contract
const DEPLOY_CAP = 0.36;                   // at most 36% of equity deployed
const TAKE_PROFIT_BID = 0.995;
const STOP_DROP = 0.13;                    // exit if bid <= entry - 0.13
const HARD_EXIT_BID = 0.68;
const DAY_STOP = -0.018, DAY_LOCK = 0.014; // UTC-day tail truncation, wider than entry friction

if (!API_KEY) throw new Error('Missing CT_API_KEY');
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');

const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);
let seq = Math.floor(Date.now() / 1000);

function loadState() {
  try { return JSON.parse(readFileSync(STATE_PATH, 'utf8')); }
  catch { return { dayKey: '', dayStartEquity: 0, haltedDay: '', entries: {} }; }
}
function saveState(s) { try { writeFileSync(STATE_PATH, JSON.stringify(s, null, 2)); } catch (e) { log('state save failed', e.message); } }

async function api(path, init = {}) {
  const res = await fetch(API + path, {
    ...init, signal: AbortSignal.timeout(30_000),
    headers: { accept: 'application/json', 'content-type': 'application/json',
      authorization: `Bearer ${API_KEY}`, ...(init.headers ?? {}) },
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${body.slice(0, 300)}`);
  return JSON.parse(body);
}

async function gammaMarkets() {
  const byQuestion = new Map();
  for (let offset = 0; offset < 600; offset += 100) {
    const res = await fetch(
      `https://gamma-api.polymarket.com/markets?active=true&closed=false&order=volume24hr&ascending=false&limit=100&offset=${offset}`,
      { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`gamma HTTP ${res.status}`);
    const page = await res.json();
    for (const m of page) if (m.question) byQuestion.set(m.question, m);
    if (page.length < 100) break;
  }
  return byQuestion;
}

async function instruments() {
  const out = [];
  let cursor = '';
  do {
    const page = await api(`/v1/instruments?asset_class=prediction&resolution_status=open&limit=500${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`);
    out.push(...(page.items ?? []));
    cursor = page.has_more ? page.next_cursor : '';
  } while (cursor);
  return out;
}

// Correlated-cluster key: nested/correlated contracts share one slot.
function clusterOf(name, negRiskGroup) {
  const n = name.toLowerCase();
  if (n.includes('cuba') || n.includes('diaz-canel') || n.includes('díaz-canel')) return 'cuba';
  if (n.includes('bitcoin')) return 'bitcoin';
  if (n.includes('fed ') || n.includes('interest rates')) return 'fed';
  if (n.includes('best ai model')) return 'ai-model';
  if (n.includes('ceasefire')) return 'ceasefire:' + (n.includes('iran') ? 'iran' : n.includes('ukraine') ? 'ukraine' : 'other');
  if (n.includes('presidential') || n.includes('nomination')) return 'election2028';
  if (negRiskGroup) return 'negrisk:' + negRiskGroup.slice(0, 10);
  return 'solo:' + n.slice(0, 40);
}

// Quote for one side of a market from Gamma bestBid/bestAsk (YES book).
function quote(market, side) {
  const bb = market?.bestBid, ba = market?.bestAsk;
  if (typeof bb !== 'number' || typeof ba !== 'number') return null;
  return side === 'yes' ? { bid: bb, ask: ba } : { bid: 1 - ba, ask: 1 - bb };
}

async function placeOrder(order) {
  seq += 1;
  const clientOrderId = `mf1.${COMMIT8}.${seq}`;
  if (DRY_RUN) { log('DRY order', clientOrderId, JSON.stringify(order)); return { dry: true }; }
  const r = await api('/v1/orders', { method: 'POST',
    body: JSON.stringify({ client_order_id: clientOrderId, asset_class: 'prediction',
      time_in_force: 'gtc', ...order }) });
  log('order', clientOrderId, order.side, order.symbol,
    order.notional ? '$' + order.notional : 'qty ' + order.qty,
    'status=' + (r.order?.status ?? 'accepted'));
  return r;
}

const state = loadState();
let lastScan = 0;
let quotes = new Map(); // symbol -> {bid, ask, name, side, cluster, endDate, vol24, liquidity}

async function scan() {
  const [inst, gamma] = await Promise.all([instruments(), gammaMarkets()]);
  const next = new Map();
  for (const i of inst) {
    if (!i.tradable || i.close_only) continue;
    const m = gamma.get(i.name);
    if (!m) continue;
    const q = quote(m, i.outcome_side);
    if (!q) continue;
    next.set(i.symbol, { ...q, name: i.name, side: i.outcome_side,
      cluster: clusterOf(i.name, i.neg_risk_group_id),
      endDate: Date.parse(m.endDate), vol24: Number(m.volume24hr) || 0,
      liquidity: Number(m.liquidity) || 0 });
  }
  quotes = next;
  lastScan = Date.now();
  log(`scan: ${inst.length} contracts listed, ${quotes.size} quoted`);
}

function candidates(heldSymbols, clusterCounts) {
  const now = Date.now();
  const list = [];
  for (const [symbol, q] of quotes) {
    if (heldSymbols.has(symbol)) continue;
    if ((clusterCounts.get(q.cluster) ?? 0) >= 2) continue;
    const extreme = q.ask > ASK_MAX;
    if (q.ask < ASK_MIN || q.ask > EXTREME_ASK_MAX) continue;
    if (extreme && q.endDate > RACE_END + 2 * 86400e3) continue; // extremes must resolve in window
    if (q.ask - q.bid > MAX_SPREAD) continue;
    if (q.vol24 < MIN_VOL24) continue;
    if (q.liquidity < MIN_LIQUIDITY) continue;
    if (!(q.endDate > now + 12 * 3600e3)) continue;          // not resolving imminently
    const daysToEnd = (q.endDate - now) / 86400e3;
    // Score: liquidity, tight spread, sweet-spot ask, sooner convergence.
    const score = Math.log10(q.vol24) * 2 - (q.ask - q.bid) * 40
      - Math.abs(q.ask - 0.925) * 6 - Math.max(0, daysToEnd - 4) * 0.04
      - (extreme ? 0.5 : 0);
    const sizeFrac = POS_FRAC * (extreme || daysToEnd > 180 ? 0.5 : 1);
    list.push({ symbol, ...q, score, sizeFrac });
  }
  return list.sort((a, b) => b.score - a.score);
}

async function step() {
  const [account, posList] = await Promise.all([api('/v1/account'), api('/v1/positions')]);
  const equity = Number(account.equity ?? 0);
  if (!(equity > 0)) throw new Error('equity unavailable');
  const positions = (posList.items ?? []).filter((p) => Number(p.qty) > 0);

  const dayKey = new Date().toISOString().slice(0, 10); // UTC calendar day
  if (state.dayKey !== dayKey) {
    state.dayKey = dayKey; state.dayStartEquity = equity;
    if (state.haltedDay !== dayKey) state.haltedDay = '';
    saveState(state);
  }
  const dayPnl = state.dayStartEquity > 0 ? equity / state.dayStartEquity - 1 : 0;

  if (Date.now() - lastScan >= SCAN_SEC * 1000) {
    try { await scan(); } catch (e) { log('scan failed:', e.message); }
  }

  const heldSymbols = new Set(positions.map((p) => p.symbol));
  const clusterCounts = new Map();
  for (const s of heldSymbols) {
    const cl = quotes.get(s)?.cluster ?? state.entries[s]?.cluster;
    if (cl) clusterCounts.set(cl, (clusterCounts.get(cl) ?? 0) + 1);
  }
  let deployed = 0;
  for (const p of positions) {
    const q = quotes.get(p.symbol);
    deployed += Number(p.qty) * (q?.bid ?? state.entries[p.symbol]?.entryAsk ?? 0);
  }
  log(`tick equity ${equity.toFixed(2)} dayPnl ${(dayPnl * 100).toFixed(3)}% positions ${positions.length} deployed ${(deployed / equity * 100).toFixed(1)}% halted=${state.haltedDay === dayKey}`);

  if (Date.now() > RACE_END) { log('race window closed; holding to mark, no orders'); return; }

  // UTC-day tail truncation for MPPM(gamma=10).
  const halted = state.haltedDay === dayKey;
  if (!halted && (dayPnl <= DAY_STOP || dayPnl >= DAY_LOCK) && positions.length > 0) {
    log(`day ${dayPnl <= DAY_STOP ? 'STOP' : 'LOCK'} at ${(dayPnl * 100).toFixed(3)}%: flattening ${positions.length}`);
    for (const p of positions) {
      try { await placeOrder({ symbol: p.symbol, side: 'sell', type: 'market', qty: String(p.qty) }); }
      catch (e) { log('flatten sell refused', p.symbol, e.message); }
    }
    state.haltedDay = dayKey; saveState(state);
    return;
  }
  if (halted) return;

  // Exits first: take profit / cut broken theses.
  for (const p of positions) {
    const q = quotes.get(p.symbol);
    if (!q) continue;
    const entry = state.entries[p.symbol]?.entryAsk ?? Number(p.avg_cost ?? p.average_cost ?? 0);
    const why = q.bid >= TAKE_PROFIT_BID ? 'take-profit'
      : q.bid < HARD_EXIT_BID ? 'hard-exit'
      : entry > 0 && q.bid <= entry - STOP_DROP ? 'stop' : null;
    if (!why) continue;
    log(`exit ${why} ${p.symbol} bid ${q.bid.toFixed(3)} entry ${entry ? entry.toFixed(3) : '?'}`);
    try {
      await placeOrder({ symbol: p.symbol, side: 'sell', type: 'market', qty: String(p.qty) });
      heldSymbols.delete(p.symbol);
      clusterCounts.set(q.cluster, Math.max(0, (clusterCounts.get(q.cluster) ?? 1) - 1));
      deployed -= Number(p.qty) * q.bid;
    } catch (e) { log('exit sell refused', p.symbol, e.message); }
  }

  // Entries: diversified favorites, one per cluster, sized conservatively.
  if (Date.now() > RACE_END - 30 * 60e3) return; // no new risk into the deadline
  let open = positions.filter((p) => heldSymbols.has(p.symbol)).length;
  for (const c of candidates(heldSymbols, clusterCounts)) {
    if (open >= MAX_POSITIONS) break;
    if (heldSymbols.has(c.symbol)) continue;
    const inCluster = clusterCounts.get(c.cluster) ?? 0;
    if (inCluster >= 2) continue;
    // Second contract in a correlated cluster gets half size (cap 4.5%).
    const notional = equity * c.sizeFrac * (inCluster === 1 ? 0.5 : 1);
    if (deployed + notional > equity * DEPLOY_CAP) break;
    if (Number(account.cash ?? 0) < notional) break;
    log(`buy candidate ${c.symbol} ask ${c.ask.toFixed(3)} bid ${c.bid.toFixed(3)} vol24 ${Math.round(c.vol24)} end ${new Date(c.endDate).toISOString().slice(0, 10)} cluster ${c.cluster} :: ${c.name}`);
    try {
      await placeOrder({ symbol: c.symbol, side: 'buy', type: 'market', notional: notional.toFixed(2) });
      state.entries[c.symbol] = { entryAsk: c.ask, cluster: c.cluster, name: c.name, at: new Date().toISOString() };
      saveState(state);
      heldSymbols.add(c.symbol);
      clusterCounts.set(c.cluster, (clusterCounts.get(c.cluster) ?? 0) + 1);
      deployed += notional; open += 1;
    } catch (e) { log('buy refused', c.symbol, e.message); }
  }
}

log(`Senja Odds Compass starting commit8=${COMMIT8} dry=${DRY_RUN} poll=${POLL_SEC}s scan=${SCAN_SEC}s`);
while (true) {
  try { await step(); } catch (e) { log('cycle error:', e.message); }
  if (ONCE) break;
  await new Promise((r) => setTimeout(r, POLL_SEC * 1000));
}
