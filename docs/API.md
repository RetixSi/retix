# HTTP API

Base URL: `https://retix.si`. All bodies are JSON.

## Public

| Method | Path | Description |
|---|---|---|
| GET | `/api/status` | Network, USDG address, RPC mode, answer engine, counters |
| GET | `/api/seal` | Server ML-KEM-768 public key used to seal packs for sale |
| POST | `/api/rpc` | Read-only Robinhood Chain JSON-RPC proxy (allow-listed methods) |
| GET | `/api/packs?q=&owner=` | Packs in the arena (`mode`: `read` or `ask`) with ratings |
| GET | `/api/packs/:id` | One pack |
| GET | `/api/packs/:id/reviews` | Verified reviews |
| POST | `/api/packs/:id/review` | Review signed by the paying wallet `{tx, stars, text, signature}` |
| GET | `/api/sellers` | Top sellers by USDG earned |
| GET, POST | `/api/x402/packs/:id` | x402 read: 402 with payment requirements, then `X-PAYMENT` claim. 409 for ask-only packs |
| GET, POST | `/api/x402/ask/:id` | x402 ask: 402 per question, then `POST {question, qvec?}` with `X-Buyer-Key` and `X-PAYMENT`. Returns one answer sealed to the buyer key |

## Vault (`/api/v/:wallet/...`)

Authenticated with `Authorization: Owner <auth>` or `Authorization: Agent <grantId>.<auth>`. The server only compares SHA-256 hashes.

| Method | Path | Who | Description |
|---|---|---|---|
| POST | `/init` | wallet signature | Create the vault |
| GET | `/exists` | anyone | Vault exists |
| GET | `/keys` | anyone | Public keys (owner, grants) |
| GET | `/me` | owner, agent | Own wrap of the data key, version, scope |
| GET | `/entries` | owner, agent | Ciphertext entries. Agents never get held entries; the owner gets the `q` flag |
| POST | `/entries` | owner, write agent | Add sealed entries (`{id, ver, by, ct, sig, q?, exp?}`). An agent cannot overwrite another writer's entry. Returns the held ids |
| DELETE | `/entries/:id` | owner, write agent | Delete one entry (an agent only its own) |
| POST | `/grants` | owner | Add an agent or teammate key |
| DELETE | `/grants/:id` | owner | Revoke, flags rotation |
| POST | `/rotate` | owner | New data key, every entry re-sealed |
| GET, POST | `/guard` | owner | Gate policy: `off`, `outside` (default) or `all`, and the held count |
| POST | `/quarantine/approve` | owner + wallet signature | `{ts, signature, entries}`: held entries re-sealed and re-signed by the owner |
| POST | `/quarantine/reject` | owner | `{ids}`: delete held entries |
| POST | `/rollback` | owner | `{by, since}`: delete every entry one agent wrote since a time |
| GET | `/log` | owner | Access log (writes, reads, quarantine, approve, reject, rollback, expire) |

## Seller (`X-Vault` header + owner auth)

| Method | Path | Description |
|---|---|---|
| POST | `/api/packs` | Publish a sealed pack (`mode`: `read` or `ask`) |
| POST | `/api/packs/:id/anchor` | Record the on-chain anchor transaction |
| DELETE | `/api/packs/:id` | Withdraw a pack |
