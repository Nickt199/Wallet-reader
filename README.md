# Wallet identity

## Put it online (Vercel)
1. Get a free API key at https://www.helius.dev (Solana) and https://www.alchemy.com (Ethereum, Base; enable both networks on the app).
2. Upload this folder to a new GitHub repo.
3. On https://vercel.com, choose Add New > Project and import the repo.
4. Under Environment Variables add HELIUS_API_KEY and ALCHEMY_API_KEY. Deploy.

## How wallets are scored (0-100, highest wins, under 30 = Mixed bag)
- Diamond: share of 30+ day old buys held for 30+ days and not down 90%
- Profit taker: share of sold tokens that closed green
- Jeet: share of tokens 80% sold within 15 minutes. A typical hold of 15 minutes or less makes the wallet a Jeet whatever the other scores say
- Donator: share of tokens losing money, blended with how much was lost

## Chains\nSolana, Ethereum, Base, Robinhood Chain, Arc, HyperEVM, Elysium. Robinhood, Arc and Elysium have no wrapped-native or stablecoin addresses set, so only trades paid in the chain's gas token are priced there.\n\n## Limits
- Reads the last 6 or 12 months, as the user chooses. Tokens bought before that are left out, and very busy wallets take minutes and many API credits
- Only swaps against SOL, ETH or major stablecoins are priced
- No rate limiting: add it before promoting the link, or strangers can use up your API credits
- Keys stay on the server; never put them in the web page
