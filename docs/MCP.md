# RETIX MCP server

The MCP server runs on the agent's machine. It decrypts memories locally with the agent key, runs the gate's scanner locally, and never sends plaintext to the RETIX servers.

## Install

Create an agent key on [retix.si](https://retix.si) (**Agents**), then add to your MCP client config (Claude Desktop, Claude Code, Cursor, any MCP client):

```json
{
  "mcpServers": {
    "retix": {
      "command": "npx",
      "args": ["-y", "https://retix.si/mcp/<package from the site>.tgz"],
      "env": { "VAULT_KEY": "sm1.your-key-from-agents" }
    }
  }
}
```

The site fills in the exact URL when it shows you the key.

| Variable | Required | Purpose |
|---|---|---|
| `VAULT_KEY` | yes | Agent key from the site (`sm1.<vault>.<grant>.<seed>`) |
| `VAULT_URL` | no | Another RETIX deployment |
| `RETIX_SEMANTIC` | no | `0` turns semantic recall off (keywords only) |
| `RETIX_CACHE` | no | Where the embedding model is cached (default `~/.cache/retix`) |
| `AGENT_WALLET_KEY` | no | Private key of the agent's own wallet, only to buy packs or ask questions (USDG + a little ETH for gas on Robinhood Chain) |

## Tools

| Tool | What it does |
|---|---|
| `recall` | Search by meaning (local embeddings) and keywords, decrypted locally, signatures checked. Held memories are never returned |
| `remember` | Save a fact with its `source`. Encrypted and ML-DSA-65 signed before it leaves the machine. Outside sources and anything that looks like a planted instruction go to quarantine until the owner approves them. Optional `pin`, `ttl_days` (write keys) |
| `pin` | Pin or unpin a memory this agent wrote (write keys) |
| `expire` | Give a memory a lifetime in days, 0 = forever (write keys) |
| `recent` | Latest memories, pinned first |
| `forget` | Delete one memory this agent wrote, by id (write keys) |
| `vault_info` | Vault, access level, gate policy, crypto in use |
| `packs_browse` | Browse memory packs in the arena, Ask only or Read |
| `pack_buy` | Pay one read over x402 with the agent wallet, decrypt, optionally import (into quarantine) |
| `pack_ask` | Pay one question over x402 with the agent wallet and get one answer, sealed to this machine |

## Build from source

```bash
npm install
npm run build        # writes public/mcp/retix-mcp-<hash>.tgz and public/mcp/server.mjs
VAULT_KEY=sm1... VAULT_URL=http://127.0.0.1:8787 node public/mcp/server.mjs
```
