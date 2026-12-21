// Builds the MCP package (public/mcp/<name>-mcp.tgz) and the browser SDK (public/js/client.js). ~1 s.
import { build } from "esbuild";
import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync, rmSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";

const conf = Object.fromEntries(readFileSync("project.conf", "utf8").split(/\r?\n/).filter((l) => l.includes("=")).map((l) => l.split("=").map((s) => s.trim())));
const low = conf.NAME.toLowerCase();
const BRAND = conf.NAME.toUpperCase();
const url = conf.DOMAIN ? "https://" + conf.DOMAIN : (existsSync(".site-url") ? readFileSync(".site-url", "utf8").trim() : "");

mkdirSync("public/mcp", { recursive: true }); mkdirSync("public/js", { recursive: true }); mkdirSync("build/mcp", { recursive: true });
const r = await build({ entryPoints: ["mcp/server.mjs"], bundle: true, platform: "node", format: "esm", target: "node18", write: false, minify: true, legalComments: "none",
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __cr } from \"node:module\"; const require = __cr(import.meta.url); process.noDeprecation = true;" } });
const code = r.outputFiles[0].text.replaceAll("__BRAND__", BRAND).replaceAll("__URL__", url);
writeFileSync("build/mcp/server.mjs", code);
writeFileSync("public/mcp/server.mjs", code);
writeFileSync("build/mcp/package.json", JSON.stringify({ name: low + "-mcp", version: "1.0.0", type: "module", description: BRAND + " sealed, poison-proof memory MCP server", bin: { [low + "-mcp"]: "server.mjs" }, files: ["server.mjs"], license: "MIT", engines: { node: ">=18" } }, null, 1));
const out = execSync("npm pack --silent --pack-destination ../../public/mcp", { cwd: "build/mcp" }).toString().trim().split("\n").pop();
// content-hashed name: npx caches by URL, so every new build gets a new URL
const MCP = `${low}-mcp-${createHash("sha256").update(code).digest("hex").slice(0, 10)}.tgz`;
for (const f of readdirSync("public/mcp")) if (f.endsWith(".tgz") && f !== out) rmSync("public/mcp/" + f);
renameSync(`public/mcp/${out}`, `public/mcp/${MCP}`);

// site: CA from project.conf (empty = "launching soon")
const CA = /^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/.test(conf.CA || "") ? conf.CA : "__CA__";
const page = readFileSync("site/index.html", "utf8")
  .replace("/*__CSS__*/", () => readFileSync("site/style.css", "utf8"))
  .replace("//__APP__", () => readFileSync("site/app.js", "utf8"));
writeFileSync("public/index.html", page.replaceAll("__CA__", CA).replaceAll("__MCP__", MCP).replaceAll("__X__", conf.X || "retixsi").replace(/<a data-gh[^>]*>[^<]*<\/a>/g, (m) => (conf.GH ? m : "")).replaceAll("__GH__", conf.GH || ""));
if (existsSync("site/favicon.svg")) writeFileSync("public/favicon.svg", readFileSync("site/favicon.svg"));

// SDK: one self-contained ESM file, no dependencies (public/sdk/retix-memory.tgz)
mkdirSync("build/sdk", { recursive: true }); mkdirSync("public/sdk", { recursive: true });
const sdk = await build({ entryPoints: ["sdk/index.mjs"], bundle: true, platform: "neutral", mainFields: ["module", "main"], conditions: ["import", "default"], format: "esm", target: "es2022", minify: true, legalComments: "none", write: false, external: ["node:*"] });
writeFileSync("build/sdk/index.mjs", sdk.outputFiles[0].text.replaceAll("__URL__", url || "https://" + low + ".si"));
writeFileSync("build/sdk/README.md", readFileSync("sdk/README.md", "utf8"));
writeFileSync("build/sdk/package.json", JSON.stringify({ name: low + "-memory", version: "1.0.0", type: "module", description: BRAND + " sealed, poison-proof, post-quantum memory for AI agents: quarantine of outside data, semantic recall, ML-KEM-768, ML-DSA-65, AES-256-GCM", main: "index.mjs", exports: { ".": "./index.mjs" }, files: ["index.mjs", "README.md"], license: "MIT", engines: { node: ">=18" } }, null, 1));
const sdkOut = execSync("npm pack --silent --pack-destination ../../public/sdk", { cwd: "build/sdk" }).toString().trim().split("\n").pop();
renameSync(`public/sdk/${sdkOut}`, `public/sdk/${low}-memory.tgz`);

// embedding model files (public/models): fetched once if missing, accepted only if they match the SHA-256 pins
mkdirSync("public/models", { recursive: true });
{
  const { MODEL_FILES } = await import("./shared/embed.js");
  const MIRRORS = ["https://retix.si"];
  for (const k of ["model", "tokenizer"]) {
    const f = "public" + MODEL_FILES[k].path;
    if (existsSync(f) && createHash("sha256").update(readFileSync(f)).digest("hex") === MODEL_FILES[k].sha256) continue;
    let done = false;
    for (const m of MIRRORS) {
      try {
        const r = await fetch(m + MODEL_FILES[k].path);
        if (!r.ok) continue;
        const b = Buffer.from(await r.arrayBuffer());
        if (createHash("sha256").update(b).digest("hex") !== MODEL_FILES[k].sha256) continue;
        writeFileSync(f, b); done = true; break;
      } catch {}
    }
    if (!done) console.warn("!! " + f + " unavailable: semantic recall falls back to keywords until the next build");
  }
}
// WASM runtime for the embedding model, from the pinned onnxruntime-web (hash checked by shared/embed.js)
writeFileSync("public/models/ort.wasm", readFileSync("node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm"));

// semantic recall engine for the site (loaded on demand: onnxruntime-web WASM + tokenizer, model files under /models)
await build({ entryPoints: ["shared/embed.js"], bundle: true, platform: "browser", format: "esm", target: "es2020", minify: true, outfile: "public/js/embed.js", legalComments: "none" });
await build({ entryPoints: ["shared/client.js"], bundle: true, platform: "browser", format: "esm", target: "es2020", minify: true, outfile: "public/js/client.js", legalComments: "none" });
console.log(`built: /mcp/${MCP}, /js/client.js (brand ${BRAND}, url ${url || "none yet"})`);
