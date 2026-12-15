// Scoring. Runs in the browser, so long histories are not limited by server timeouts.
(function (exports) {
const DAY = 86400;
const JEET_SECONDS = 15 * 60;
const WSOL = 'So11111111111111111111111111111111111111112';
const CHAINS = {
  solana: {
    coin: 'coingecko:solana', dex: 'solana',
    stables: ['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'],
    wrapped: WSOL,
  },
  ethereum: {
    coin: 'coingecko:ethereum', dex: 'ethereum', rpc: 'eth-mainnet',
    stables: ['0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', '0xdac17f958d2ee523a2206206994597c13d831ec7', '0x6b175474e89094c44da98b954eedeac495271d0f'],
    wrapped: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
  },
  base: {
    coin: 'coingecko:ethereum', dex: 'base', rpc: 'base-mainnet',
    stables: ['0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', '0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca', '0x50c5725949a6f0c72e6c4a641f24049a917db0cb'],
    wrapped: '0x4200000000000000000000000000000000000006',
  },
  // Added chains. rpc = Alchemy network name, dex = DexScreener chain id.
  // UNVERIFIED: robinhood and elysium rpc names, all dex ids except hyperevm, and stable/wrapped addresses.
  robinhood: { coin: 'coingecko:ethereum', dex: 'robinhood', rpc: 'robinhood-mainnet', stables: [], wrapped: '' },
  arc: { coin: 'usd', dex: 'arc', rpc: 'arc-mainnet', stables: ['0x3600000000000000000000000000000000000000'], wrapped: '' }, // gas token is USDC, so the native coin is worth $1
  hyperevm: {
    coin: 'coingecko:hyperliquid', dex: 'hyperevm', rpc: 'hyperliquid-mainnet',
    stables: ['0xb88339cb7199b77e23db6e890353e22632ba630f', '0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb'],
    wrapped: '0x5555555555555555555555555555555555555555',
  },
  elysium: { coin: 'coingecko:hyperliquid', dex: 'elysium', rpc: 'elysium-mainnet', stables: [], wrapped: '' },
};

async function getJson(url, opts) {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url, opts);
    if (r.status === 429 && attempt < 4) {
      await new Promise(s => setTimeout(s, 800 * (attempt + 1)));
      continue;
    }
    if (!r.ok) throw new Error(`Data provider returned ${r.status}`);
    return r.json();
  }
}

// Daily native-coin price in USD, so old trades are valued at the time they happened
async function priceHistory(coin, from) {
  if (coin === 'usd') return () => 1;
  const points = [];
  const now = Date.now() / 1000;
  for (let start = Math.floor(from - DAY); start < now; start += 500 * DAY) {
    const span = Math.min(500, Math.ceil((now - start) / DAY) + 1);
    const data = await getJson(`https://coins.llama.fi/chart/${coin}?start=${start}&span=${span}&period=1d`);
    points.push(...(data.coins?.[coin]?.prices || []));
  }
  if (!points.length) throw new Error('Price history unavailable');
  return time => {
    let lo = 0, hi = points.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (points[mid].timestamp <= time) lo = mid; else hi = mid - 1;
    }
    return points[lo].price;
  };
}

// Turn raw transactions into one position per token
function buildPositions(txs, chain, priceAt) {
  const stables = new Set(CHAINS[chain].stables);
  const positions = {};
  for (const tx of [...txs].sort((a, b) => a.time - b.time)) {
    let usd = tx.native * priceAt(tx.time);
    const moved = [];
    for (const [id, amt] of Object.entries(tx.tokens)) {
      if (!amt) continue;
      if (stables.has(id)) usd += amt;
      else moved.push([id, amt]);
    }
    for (const [id, amt] of moved) {
      // only a single token against money is a clean buy or sell
      const clean = moved.length === 1 && Math.abs(usd) >= 1;
      const p = positions[id];
      if (amt > 0 && clean && usd < 0) {
        const pos = p || (positions[id] = { id, qty: 0, cost: 0, avgTime: 0, firstBuy: tx.time, bought: 0, sold: 0, spent: 0, realized: 0, sells: 0, exitTime: null, holdWeighted: 0 });
        pos.avgTime = (pos.avgTime * pos.qty + tx.time * amt) / (pos.qty + amt);
        pos.qty += amt;
        pos.cost += -usd;
        pos.bought += amt;
        pos.spent += -usd;
      } else if (amt < 0 && p && p.qty > 0) {
        const out = Math.min(-amt, p.qty);
        const costOut = p.cost * (out / p.qty);
        if (clean && usd > 0) {
          p.realized += usd * (out / -amt) - costOut;
          p.holdWeighted += (tx.time - p.avgTime) * out;
          p.sold += out;
          p.sells += 1;
          if (p.exitTime === null && p.sold >= 0.8 * p.bought) p.exitTime = tx.time;
        }
        p.cost -= costOut;
        p.qty -= out;
      }
    }
  }
  return Object.values(positions);
}

// Current price of bags still held, so dead tokens don't count as diamond hands
async function markBags(positions, chain) {
  const held = positions.filter(p => p.qty > p.bought * 0.05).sort((a, b) => b.cost - a.cost);
  const found = {};
  for (let i = 0; i < held.length; i += 30) {
    const ids = held.slice(i, i + 30).map(p => p.id);
    let pairs;
    try {
      pairs = await getJson(`https://api.dexscreener.com/tokens/v1/${CHAINS[chain].dex}/${ids.join(',')}`);
    } catch {
      continue; // price unknown: leave those bags unmarked
    }
    for (const id of ids) found[id] = { price: 0, liq: -1, symbol: null };
    for (const pair of pairs) {
      const key = ids.find(id => id.toLowerCase() === pair.baseToken.address.toLowerCase());
      const liq = pair.liquidity?.usd || 0;
      if (key && liq > found[key].liq) found[key] = { price: Number(pair.priceUsd) || 0, liq, symbol: pair.baseToken.symbol };
    }
  }
  for (const p of held) {
    const f = found[p.id];
    if (!f) continue;
    p.value = p.qty * f.price;
    p.dead = p.value < p.cost * 0.1;
    if (f.symbol) p.symbol = f.symbol;
  }
}

function classify(positions, now = Date.now() / 1000) {
  const share = (list, test) => (list.length ? list.filter(test).length / list.length : 0);
  const mature = positions.filter(p => now - p.firstBuy >= 30 * DAY);
  const closedOrMarked = positions.filter(p => p.sells > 0 || p.value !== undefined);
  const result = p => p.realized + (p.value !== undefined ? p.value - p.cost : 0);

  const spent = positions.reduce((s, p) => s + p.spent, 0);
  const realized = positions.reduce((s, p) => s + p.realized, 0);
  const net = positions.reduce((s, p) => s + result(p), 0);
  const lossRatio = spent && net < 0 ? Math.min(1, (-net / spent) * 2) : 0;

  const scores = {
    diamond: share(mature, p => !p.dead && (p.exitTime ?? now) - p.firstBuy >= 30 * DAY && (p.exitTime !== null || p.qty >= p.bought * 0.5)),
    profit: share(positions.filter(p => p.sells > 0), p => p.realized > 0),
    jeet: share(positions, p => p.exitTime !== null && p.exitTime - p.firstBuy <= JEET_SECONDS),
    donator: (share(closedOrMarked, p => result(p) < 0) + lossRatio) / 2,
  };
  for (const k in scores) scores[k] = Math.round(scores[k] * 100);

  const [top, topScore] = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];
  const sold = positions.reduce((s, p) => s + p.sold, 0);
  const holds = positions.filter(p => p.sold > 0).map(p => p.holdWeighted / p.sold / DAY).sort((a, b) => a - b);
  const typicalHold = holds.length ? holds[Math.floor(holds.length / 2)] : null; // in days
  // Flipping within minutes makes a wallet a Jeet, even when the flips are profitable
  const quickFlipper = typicalHold !== null && typicalHold * DAY <= JEET_SECONDS;
  const identity = positions.length < 3 ? 'unknown' : quickFlipper ? 'jeet' : topScore < 30 ? 'mixed' : top;

  return {
    identity,
    scores,
    stats: {
      tokens: positions.length,
      spentUsd: Math.round(spent),
      realizedUsd: Math.round(realized),
      netUsd: Math.round(net),
      winRate: sold ? Math.round(share(positions.filter(p => p.sells > 0), p => p.realized > 0) * 100) : null,
      medianHoldDays: typicalHold === null ? null : Math.round(typicalHold * 10000) / 10000,
    },
  };
}

// Batches can split one transaction in two, so join them by id
function mergeTxs(map, txs) {
  for (const t of txs) {
    const have = map.get(t.id);
    if (!have) { map.set(t.id, t); continue; }
    have.native += t.native;
    for (const k in t.tokens) have.tokens[k] = (have.tokens[k] || 0) + t.tokens[k];
  }
}

async function analyse(txs, symbols, chain) {
  let positions = [];
  if (txs.length) {
    const priceAt = await priceHistory(CHAINS[chain].coin, Math.min(...txs.map(t => t.time)));
    positions = buildPositions(txs, chain, priceAt);
    await markBags(positions, chain);
  }
  const top = [...positions].sort((a, b) => b.spent - a.spent).slice(0, 8).map(p => ({
    symbol: p.symbol || symbols[p.id] || `${p.id.slice(0, 4)}…${p.id.slice(-4)}`,
    spentUsd: Math.round(p.spent),
    resultUsd: Math.round(p.realized + (p.value !== undefined ? p.value - p.cost : 0)),
  }));
  return { ...classify(positions), top, transactions: txs.length };
}

Object.assign(exports, { CHAINS, getJson, buildPositions, classify, mergeTxs, analyse, priceHistory });
})(typeof module === 'object' ? module.exports : (window.Score = {}));
