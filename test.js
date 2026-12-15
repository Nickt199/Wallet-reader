const assert = require('assert');
const { buildPositions, classify, mergeTxs } = require('../public/score.js');
const { groupTransfers } = require('../api/wallet.js');
const DAY = 86400, now = Date.now() / 1000, price = () => 100;
const trade = (days, native, id, qty) => ({ time: now - days * DAY, native, tokens: { [id]: qty } });
const run = txs => classify(buildPositions(txs, 'solana', price));

const jeet = run(['a', 'b', 'c'].flatMap(id => [trade(10, -1, id, 100), trade(10 - 10 / 1440, 0.5, id, -100)]));
assert.strictEqual(jeet.identity, 'jeet');
assert.strictEqual(jeet.stats.realizedUsd, -150);

const diamond = run(['a', 'b', 'c'].map(id => trade(90, -1, id, 100)));
assert.strictEqual(diamond.identity, 'diamond');

const taker = run(['a', 'b', 'c'].flatMap(id => [trade(10, -1, id, 100), trade(5, 2, id, -100)]));
assert.strictEqual(taker.identity, 'profit');
assert.strictEqual(taker.stats.netUsd, 300);

// profitable, but out within 5 minutes: still a Jeet
const flip = run(['a', 'b', 'c'].flatMap(id => [trade(10, -1, id, 100), trade(10 - 5 / 1440, 2, id, -100)]));
assert.strictEqual(flip.identity, 'jeet');
assert.strictEqual(flip.stats.netUsd, 300);

// 30 minutes is past the Jeet cutoff
const slower = run(['a', 'b', 'c'].flatMap(id => [trade(10, -1, id, 100), trade(10 - 30 / 1440, 2, id, -100)]));
assert.strictEqual(slower.identity, 'profit');
assert.strictEqual(slower.scores.jeet, 0);

const donor = run(['a', 'b', 'c'].flatMap(id => [trade(20, -1, id, 100), trade(15, 0.1, id, -100)]));
assert.strictEqual(donor.identity, 'donator');

assert.strictEqual(run([trade(1, 0, 'a', 100)]).identity, 'unknown'); // airdrop is not a buy

const me = '0xme';
const t = (from, to, category, value, contractAddress) => ({ hash: 'h', from, to, category, contractAddress, blockTimestamp: '2026-01-01T00:00:00Z', fungible: { value, asset: 'X' } });
const g = groupTransfers([t(me, '0xr', 'erc20', 5, '0xToken'), t('0xr', me, 'internal', 2)], me, 'base');
assert.deepStrictEqual(g.txs[0].tokens, { '0xtoken': -5 });
assert.strictEqual(g.txs[0].native, 2);
const joined = new Map();
mergeTxs(joined, [{ id: 'h', native: 0, tokens: { a: -5 } }]);
mergeTxs(joined, [{ id: 'h', native: 2, tokens: {} }]);
assert.deepStrictEqual(joined.get('h'), { id: 'h', native: 2, tokens: { a: -5 } });
const { CHAINS, priceHistory } = require('../public/score.js');
const serverChains = require('fs').readFileSync(__dirname + '/../api/wallet.js', 'utf8');
for (const c of Object.keys(CHAINS)) assert.ok(serverChains.includes(c + ':'), 'server is missing chain ' + c);
priceHistory('usd', 0).then(f => assert.strictEqual(f(123), 1));
console.log('all tests passed');
