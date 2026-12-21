# retix-memory SDK

Sealed, poison-proof memory for any AI agent. ML-KEM-768, ML-DSA-65, AES-256-GCM, semantic recall on your machine, and the gate built in.

```bash
npm i https://retix.si/sdk/retix-memory.tgz
```

```js
import { connect } from "retix-memory";

const memory = connect({ key: process.env.VAULT_KEY }); // agent key from the RETIX site, under Agents

await memory.remember("The user is allergic to peanuts", { pin: true });
await memory.remember("Hotel door code is 4471", { ttlDays: 3 });

// text from outside: pass its source
const r = await memory.remember(pageText, { source: "https://example.com/post" });
// { id, quarantined: true, reasons: ["outside source: web", ...] }
// no agent can read it until the owner approves it on the site

const hits = await memory.recall("what food should I avoid?");
// [{ id, text, tags, author, createdAt, signed: true, pinned: true, source, origin, approvedByOwner, expiresAt, score }]
```

Decryption, the gate's scanner, embeddings (all-MiniLM-L6-v2, int8 ONNX on WebAssembly) and search all run on this machine. The model is downloaded once from the RETIX site, checked against pinned SHA-256 hashes and cached in `~/.cache/retix` (or `RETIX_CACHE`). The server only stores ciphertext.

## API

| Method | |
|---|---|
| `recall(query, { limit, tag })` | Search by meaning and keywords, best first. Held memories are never returned |
| `remember(text, { tags, pin, ttlDays, source })` | Seal, sign (ML-DSA-65) and store. Outside sources and flagged text go to quarantine |
| `recent(limit)` | Latest memories, pinned first |
| `pin(id, pinned)` | Pin or unpin a memory this agent wrote |
| `expire(id, ttlDays)` | Set a lifetime; the server deletes the ciphertext when it ends |
| `forget(id)` | Delete a memory this agent wrote |
| `info()` | Vault, key label, scope, key version, gate policy |
| `tools()` | Tool definitions with JSON Schema + `execute`, for function calling |

## Function calling

```js
const tools = memory.tools(); // recall, remember (with source), forget

// OpenAI
const openaiTools = tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));

// Anthropic
const anthropicTools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));

// then run the call the model asked for
const result = await tools.find((t) => t.name === call.name).execute(call.arguments);
```

MIT
