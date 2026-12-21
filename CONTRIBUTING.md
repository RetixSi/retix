# Contributing

Thanks for helping. RETIX guards private memory, so changes are judged first on what they keep guaranteed.

## Setup

```bash
npm install
cp .dev.vars.example .dev.vars
# for local tests: RPC_URL=http://127.0.0.1:8899 (the tests start a mock Robinhood Chain on that port)
# SEAL_SEED: openssl rand -hex 32
npm run dev          # builds, then serves the site and the API on http://127.0.0.1:8787
```

In a second terminal:

```bash
npm test             # e2e, gate, recall and SDK suites against the local worker
npm run test:ui      # the whole site in Chrome with test wallets (set PW=playwright-core if needed)
```

CI runs the same suites on every push and pull request.

## Where things live

- `shared/sealed.js`: sealing, signatures, key wraps. Any change here needs a test that fails without it.
- `shared/guard.js`: the gate's scanner and source rules. New rules come with a sample in `test/guard.mjs` that must be held, and one that must pass.
- `src/vault.js`, `src/market.js`: the server side. The server must never need plaintext.
- `mcp/server.mjs`, `sdk/index.mjs`: what agents run. Keep them dependency-free once bundled.

## Rules of thumb

- No plaintext, vault key or agent key ever leaves the client.
- A held memory must stay invisible to every agent key, whatever the client sends.
- One payment, one question. One payment, one pack. Claims stay bound to the paying wallet.
- Keep the site, the docs and the code saying the same thing.

## Pull requests

Small and focused. Say what changed, how you tested it, and whether it touches sealing, signatures, the gate, approvals or x402 claims.

Security issues: please do not open a public issue, see [SECURITY.md](SECURITY.md).
