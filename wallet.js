// GET /api/wallet?address=...&chain=solana|ethereum|base|robinhood|arc|hyperevm|elysium&months=6|12&cursor=...
// Returns one batch of the last 6 or 12 months of history. The browser keeps asking until cursor is null.
// Env vars: HELIUS_API_KEY (Solana), ALCHEMY_API_KEY (Ethereum, Base)
const CHAINS = { ethereum: { rpc: 'eth-mainnet', wrapped: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2' }, base: { rpc: 'base-mainnet', wrapped: '0x4200000000000000000000000000000000000006' },
  robinhood: { rpc: 'robinhood-mainnet', wrapped: '' },
  arc: { rpc: 'arc-mainnet', wrapped: '' },
  hyperevm: { rpc: 'hyperliquid-mainnet', wrapped: '0x5555555555555555555555555555555555555555' },
  elysium: { rpc: 'elysium-mainnet', wrapped: '' },
  solana: {},
};

async function getJson(url, opts) {
  const r = await fetch(url, opts);
  if (!r.ok) throw new Error(`Data provider returned ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

const WSOL = 'So11111111111111111111111111111111111111112';
const HISTORY_DAYS = { 6: 183, 12: 365 };
const PAGES_PER_CALL = 2; // keeps each call well under the function time limit

async function solanaBatch(address, key, cursor, since) {
  const txs = [];
  let before = cursor;
  for (let page = 0; page < PAGES_PER_CALL; page++) {
    const batch = await getJson(`https://api.helius.xyz/v0/addresses/${address}/transactions?api-key=${key}&limit=100${before ? `&before=${encodeURIComponent(before)}` : ''}`);
    if (!batch.length) return { txs, symbols: {}, cursor: null };
    for (const tx of batch) {
      if (tx.timestamp < since) return { txs, symbols: {}, cursor: null };
      if (tx.transactionError) continue;
      let native = 0;
      const tokens = {};
      for (const acc of tx.accountData || []) {
        if (acc.account === address) native += acc.nativeBalanceChange / 1e9;
        for (const c of acc.tokenBalanceChanges || []) {
          if (c.userAccount !== address) continue;
          const amt = Number(c.rawTokenAmount.tokenAmount) / 10 ** c.rawTokenAmount.decimals;
          if (c.mint === WSOL) native += amt;
          else tokens[c.mint] = (tokens[c.mint] || 0) + amt;
        }
      }
      txs.push({ id: tx.signature, time: tx.timestamp, native, tokens });
    }
    before = batch[batch.length - 1].signature;
  }
  return { txs, symbols: {}, cursor: before };
}

async function evmBatch(address, chain, key, cursor, since) {
  const transfers = [];
  let pageKey = cursor;
  for (let page = 0; page < PAGES_PER_CALL; page++) {
    const body = await getJson(`https://api.g.alchemy.com/data/v1/${key}/transfers/by-address`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // "internal" covers ETH received from a router when a token is sold
      body: JSON.stringify({
        address, direction: 'both', networks: [CHAINS[chain].rpc],
        category: ['external', 'internal', 'erc20'], order: 'desc', maxCount: 100,
        fromTimestamp: new Date(since * 1000).toISOString(),
        ...(pageKey && { pageKey }),
      }),
    });
    // a partial reply would silently drop trades, so fail and let the browser retry
    if (body.error) throw new Error('Alchemy transfers error');
    transfers.push(...body.transfers);
    pageKey = body.pageKey;
    if (!pageKey) break;
  }
  return { ...groupTransfers(transfers, address, chain), cursor: pageKey || null };
}

// Net each transaction into one native amount and one amount per token
function groupTransfers(transfers, address, chain) {
  const byHash = new Map();
  const symbols = {};
  for (const t of transfers) {
    const sign = (t.to?.toLowerCase() === address ? 1 : 0) - (t.from?.toLowerCase() === address ? 1 : 0);
    const tx = byHash.get(t.hash) || { id: t.hash, time: Date.parse(t.blockTimestamp) / 1000, native: 0, tokens: {} };
    byHash.set(t.hash, tx);
    const amt = sign * Number(t.fungible?.value || 0);
    const contract = t.contractAddress?.toLowerCase();
    if (t.category !== 'erc20' || contract === CHAINS[chain].wrapped) tx.native += amt;
    else {
      tx.tokens[contract] = (tx.tokens[contract] || 0) + amt;
      if (t.fungible?.asset) symbols[contract] = t.fungible.asset;
    }
  }
  return { txs: [...byHash.values()], symbols };
}

async function handler(req, res) {
  const { address = '', chain = 'solana', cursor = '', months = '12' } = req.query;
  const solana = chain === 'solana';
  const valid = solana ? /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address) : /^0x[0-9a-fA-F]{40}$/.test(address);
  if (!CHAINS[chain] || !valid) return res.status(400).json({ error: 'Enter a valid wallet address for that chain.' });

  if (!HISTORY_DAYS[months]) return res.status(400).json({ error: 'Choose 6 or 12 months.' });

  const key = solana ? process.env.HELIUS_API_KEY : process.env.ALCHEMY_API_KEY;
  if (!key) return res.status(500).json({ error: `Missing ${solana ? 'HELIUS' : 'ALCHEMY'}_API_KEY on the server.` });

  const since = Math.floor(Date.now() / 1000) - HISTORY_DAYS[months] * 86400;
  try {
    const batch = solana
      ? await solanaBatch(address, key, cursor, since)
      : await evmBatch(address.toLowerCase(), chain, key, cursor, since);
    res.status(200).json(batch);
  } catch (e) {
    console.error(e.message);
    res.status(502).json({ error: 'Could not read this wallet right now. Try again in a minute.', detail: e.message });
  }
}

module.exports = handler;
module.exports.config = { maxDuration: 60 };
module.exports.groupTransfers = groupTransfers;
