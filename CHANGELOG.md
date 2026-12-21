# Changelog

## 1.0.0 (2026-12-21)

First public release.

- Sealed vault: memories encrypted (AES-256-GCM) and signed (ML-DSA-65) on the client, vault keys wrapped with ML-KEM-768, the server stores ciphertext only.
- The gate: outside data and flagged text are written in quarantine, invisible to every agent key until the owner's wallet approves them. Policies `outside`, `all`, `off`. Probe any text from the site.
- Rollback of everything one agent wrote since a chosen time. Agents can only change or delete what they wrote.
- Agent keys (read or write, optional expiry), access log, rotation when a key is closed, shared vaults for teammates.
- Semantic recall on the agent's machine (all-MiniLM-L6-v2, int8 ONNX, pinned by SHA-256), pins and lifetimes.
- Memory packs over x402 in USDG on Robinhood Chain: read packs (pay once, decrypt in the tab) and ask-only packs (pay per question, one answer sealed to the buyer, the pack never leaves). Optional on-chain anchor, reviews only from the wallet that paid.
- MCP server with ten tools, SDK with function-calling tool definitions, HTTP API.
- Import from ChatGPT and Claude exports, vault export and restore.
