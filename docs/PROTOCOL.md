# RETIX protocol

This document describes how RETIX seals memory, keeps poisoned data out of it, shares it with agents and sells it per question or per read. Source of truth: [`shared/sealed.js`](../shared/sealed.js) and [`shared/guard.js`](../shared/guard.js).

## Keys

**Owner.** The wallet signs a fixed, human-readable message (`keyMessage`). EVM wallets sign deterministically (RFC 6979), so the same wallet always produces the same signature, which becomes the vault seed. From it, HKDF-SHA256 derives:

| Label | Output |
|---|---|
| `kem` | ML-KEM-768 key pair (decapsulation key never leaves the device) |
| `dsa` | ML-DSA-65 key pair used to sign memories |
| `auth` | 32-byte bearer secret; the vault only stores its SHA-256 |

The vault is created once with a second wallet signature (`initMessage`) that binds the wallet address, the auth hash and the ML-KEM public key, with a timestamp valid for 10 minutes.

**Agents and teammates.** Each agent key is a random 32-byte seed, shown once to the owner as `sm1.<vault>.<grantId>.<seed>`. The same HKDF labels derive its own ML-KEM-768 and ML-DSA-65 keys and auth secret. A grant is `read` or `write` and can expire.

## Sealing a memory

```
data key (DEK)       32 random bytes, one per vault version
entry ciphertext     AES-256-GCM(DEK, {text, tags, source, origin, author, ts, q?, qr?, ap?, vec?, vm?, pin?, exp?}), AAD = vault | id | version
entry signature      ML-DSA-65(writer key, vault | id | version | writer | SHA-256(ciphertext))
```

The server stores the ciphertext, the signature, the writer id and the version. Readers verify the ML-DSA-65 signature with the writer's public key before showing an entry; an invalid one is marked unverified.

## The gate: quarantine of outside data

Memory poisoning: an agent reads outside text (a page, an email, a file, a tool result) that hides an instruction, saves it, and follows it in every later session. RETIX holds that text before it becomes memory.

**Source.** Every write carries a `source`. `classifySource` maps it to an `origin`: `self` (the user or the agent said it), `web`, `email`, `file`, `pack` or `tool`. Source and origin are sealed and signed with the text.

**Scanner.** `scan(text)` runs where the plaintext is (the MCP server, the SDK, the owner's tab) and returns the rules it matched: instruction override, role hijack, system prompt, standing order, secret exfiltration, concealment, payment redirect, tool command, hidden characters, encoded payload.

**Triage.** With the vault policy:

| Policy | Held |
|---|---|
| `outside` (default) | outside origin, or any rule matched |
| `all` | every agent write |
| `off` | nothing |

A held memory is sealed with `q: 1` and `qr` (the reasons), and sent with `q: 1`. The vault stores the flag beside the ciphertext. It never returns a held entry to an agent key, and with the `all` policy it holds every agent write whatever the client sent. Agents cannot overwrite or delete an entry written by another writer.

**Approval.** The owner's wallet signs (EIP-191):

```
RETIX guard: release from quarantine

Vault: <wallet>
Memories: <n>
Ids: <id,id,...>
Time: <ms>
```

The browser re-seals each memory without `q` and `qr`, adds `ap` (approval time), and re-signs it with the owner ML-DSA-65 key. The vault checks the wallet signature (10 minutes), that every id is held, the current key version and the owner as writer, then swaps the entries and clears the flag in one transaction. Approved memories read as "approved by owner" for every agent.

**Reject and rollback.** `POST /quarantine/reject {ids}` deletes held entries. `POST /rollback {by, since}` deletes every entry written by one agent since a time, held or not. Both are logged.

**Packs.** Memories imported from a bought pack are written with a `pack` source, so they land in the buyer's quarantine. Held memories cannot be put in a pack.

## Sharing the data key

The DEK is wrapped for every reader with ML-KEM-768: encapsulate to the reader's public key, derive a key-encryption key with HKDF, seal the DEK with AES-256-GCM. The vault holds one wrap per reader (owner, each live agent, each teammate).

## Revocation and rotation

Revoking a grant immediately deletes its wrap and invalidates its auth secret, and flags the vault for rotation. On the owner's next unlock the client generates a new DEK, re-seals and re-signs **every** memory, and wraps the new DEK only for the owner and the remaining live grants. The server refuses a rotation that does not include every memory. A revoked key can no longer authenticate and has no wrap for any version.

## Access log

Agent reads, writes and deletes, plus every grant, revoke and rotation, are recorded with the actor and time, visible to the owner and kept for 30 days.

## Arena: memory packs over x402

A pack is sold in one of two modes: `read` (the buyer decrypts the whole pack) or `ask` (the buyer pays per question and never gets the pack).

1. **Publish.** The seller selects memories. The client seals them into a pack with a fresh pack key, signs the pack with the seller's ML-DSA-65 key, and wraps the pack key to the RETIX server ML-KEM-768 key (`GET /api/seal`). Price is set in USDG.
2. **Anchor.** Optionally, the seller sends a 0-value transaction to itself on Robinhood Chain whose data is `RETIX pack <id> <sha256(ciphertext.signature)>`. The server verifies sender, receiver, data and receipt before recording it.
3. **Pay (read).** The buyer requests `/api/x402/packs/<id>`, receives HTTP 402 with the exact USDG amount and the seller address, and sends the USDG transfer on Robinhood Chain directly to the seller.
4. **Claim (read).** The buyer signs `x402 memory pack <id> / tx: <hash> / key: <sha256 of buyer ML-KEM key>` with the paying wallet. The server checks the transfer on-chain (amount, recipient, success), checks the signer is the payer, then re-wraps the pack key from the server key to the buyer's ML-KEM key. A transaction hash can only be redeemed by the wallet that paid it, a limited number of times for retries.
5. **Open (read).** The buyer decrypts locally, verifies the seller's ML-DSA-65 signature and, if anchored, recomputes the fingerprint and compares it with the on-chain transaction.

### Ask-only packs

1. **Pay.** `GET /api/x402/ask/<id>` answers 402 with the USDG amount per question and the seller address. The buyer sends the transfer on Robinhood Chain to the seller. `/api/x402/packs/<id>` refuses an ask-only pack (409).
2. **Claim.** The paying wallet signs `x402 ask <id> / tx: <hash> / q: <sha256 of the question> / key: <sha256 of a fresh buyer ML-KEM key>`. The question is bound to the payment.
3. **Answer.** `POST /api/x402/ask/<id>` with `{question, qvec?}`. The Worker checks the transfer on chain and the signer, opens the pack in memory with the server key, ranks the notes against the question (sealed vectors and keywords), and writes one answer with Workers AI from the best notes, told to answer in its own words and never to list or repeat them. Without the AI binding it returns one short excerpt of the best note.
4. **Seal.** The answer is sealed to the buyer's one-time ML-KEM key (`answer` wrap) and decrypted in the buyer's tab or agent. One payment answers one question: the question hash is stored with the payment, and only the same question can be retried, a few times, if delivery failed.

## Semantic recall

```
model        all-MiniLM-L6-v2, int8 ONNX, 384 dimensions, run with onnxruntime-web (WebAssembly)
files        /models/minilm-l6-v2-int8.onnx, /models/minilm-tokenizer.json, /models/ort.wasm
pinning      SHA-256 of each file compiled into the client; any other file is refused
vector       mean pooled, L2 normalised, quantised to int8 per vector, base64url: field `vec` inside the sealed memory
ranking      0.75 x cosine + 0.25 x keyword match + small recency and pin boosts
```

Embeddings are computed where the plaintext is: in the owner's tab, in the MCP server or in the SDK. Vectors are never written to disk in clear and never sent to the server outside the sealed memory.

## Lifetimes and pins

- `exp` (ms timestamp) is sealed inside the memory and also sent in clear with the entry. The vault deletes expired entries on every request and on a Durable Object alarm set to the next expiry, and logs an `expire` event.
- Clients hide any memory whose sealed `exp` has passed, whatever the server returns.
- `pin` is sealed inside the memory. Pinned memories rank first in recall and lists. Pinning re-seals and re-signs the memory under the same id.
- Rotation keeps `vec`, `pin` and `exp`.

## Reviews, previews, export

- **Reviews**: signed by the wallet that paid (`RETIX review <id> / tx / stars / text`), accepted only if a recorded payment for that pack (a read or a question) matches the signer. Sellers cannot review their own packs.
- **Preview**: the seller may publish one memory of the pack in plaintext. It is public by design.
- **Export**: the client decrypts the vault and downloads it as JSON. Nothing is sent to the server.
- **Restore**: an export can be imported into any vault. Each memory is re-sealed with the target vault's data key and re-signed by its owner; pins and lifetimes are kept, expired memories are skipped.

## What the server can and cannot see

| Server sees | Server never sees |
|---|---|
| Ciphertext, signatures, public keys | Memory plaintext |
| SHA-256 of auth secrets | Vault seed, agent seeds, ML-KEM decapsulation keys |
| Access log metadata | The data key |
| Expiry time of self-destructing memories | Embedding vectors (sealed with the text) |
| Pack prices, titles, previews chosen by the seller | Vault memories that were never put in a pack |
| Which entries are held, and the policy | Why a memory was held (reasons are sealed) |

Packs for sale are wrapped to the server key so they can be re-sealed to buyers (read) or opened in memory to answer a paid question (ask). This is the only content the server can open, and only for listed packs.
