// One Durable Object per wallet vault. Stores only ciphertext, public keys and hashes.
import { DurableObject } from "cloudflare:workers";
import { sha256hex } from "../shared/sealed.js";
import { approveMessage } from "../shared/guard.js";
import { verifyEvm } from "../shared/evmsig.js";

const MAX_ENTRIES = 5000;
const MAX_CT = 64 * 1024;
const j = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json" } });
const err = (m, s = 400) => j({ error: m }, s);

export class Vault extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE IF NOT EXISTS wraps (rid TEXT, ver INTEGER, ct TEXT, box TEXT, PRIMARY KEY (rid, ver));
      CREATE TABLE IF NOT EXISTS grants (id TEXT PRIMARY KEY, label TEXT, kemPk TEXT, dsaPk TEXT, tokenHash TEXT, scope TEXT,
        created INTEGER, expires INTEGER, lastUsed INTEGER, reads INTEGER DEFAULT 0, writes INTEGER DEFAULT 0, revoked INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, ver INTEGER, by TEXT, ts INTEGER, ct TEXT, sig TEXT);
      CREATE TABLE IF NOT EXISTS log (ts INTEGER, actor TEXT, action TEXT, ref TEXT);
    `);
    // self-destructing memories (exp = ms timestamp, NULL = forever)
    const cols = this.sql.exec("PRAGMA table_info(entries)").toArray().map((c) => c.name);
    if (!cols.includes("exp")) this.sql.exec("ALTER TABLE entries ADD COLUMN exp INTEGER");
    // RETIX guard: 1 = quarantined (invisible to agents until the owner's wallet approves it)
    if (!cols.includes("q")) this.sql.exec("ALTER TABLE entries ADD COLUMN q INTEGER DEFAULT 0");
  }

  // expired memories: the ciphertext itself is deleted, not just hidden
  purge() {
    const gone = this.sql.exec("SELECT id FROM entries WHERE exp IS NOT NULL AND exp <= ?", Date.now()).toArray().map((r) => r.id);
    if (!gone.length) return 0;
    this.sql.exec("DELETE FROM entries WHERE exp IS NOT NULL AND exp <= ?", Date.now());
    this.log("ttl", "expire", gone.join(","));
    return gone.length;
  }
  async schedule() {
    const next = this.sql.exec("SELECT MIN(exp) AS t FROM entries WHERE exp IS NOT NULL").one().t;
    if (next) await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1000));
  }
  async alarm() { this.purge(); await this.schedule(); }

  meta() {
    const m = {};
    for (const r of this.sql.exec("SELECT k, v FROM meta")) m[r.k] = r.v;
    return m;
  }
  setMeta(k, v) { this.sql.exec("INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)", k, String(v)); }
  log(actor, action, ref = "") {
    this.sql.exec("INSERT INTO log (ts, actor, action, ref) VALUES (?, ?, ?, ?)", Date.now(), actor, action, ref);
    this.sql.exec("DELETE FROM log WHERE ts < ?", Date.now() - 30 * 864e5);
  }
  count() { return this.sql.exec("SELECT COUNT(*) AS n FROM entries").one().n; }
  pending() { return this.sql.exec("SELECT COUNT(*) AS n FROM entries WHERE q = 1").one().n; }
  policy(m) { return ["off", "outside", "all"].includes(m.guard) ? m.guard : "outside"; }

  // -> { role: "owner" } | { role: "agent", grant } | null
  auth(req, m) {
    const h = req.headers.get("authorization") || "";
    const [kind, cred] = h.split(" ");
    if (!m.owner || !cred) return null;
    if (kind === "Owner") return sha256hex(cred) === m.authHash ? { role: "owner", id: "owner" } : null;
    if (kind === "Agent") {
      const [gid, tok] = cred.split(".");
      const g = this.sql.exec("SELECT * FROM grants WHERE id = ?", gid).toArray()[0];
      if (!g || g.revoked || (g.expires && g.expires < Date.now()) || sha256hex(tok || "") !== g.tokenHash) return null;
      return { role: "agent", id: g.id, grant: g };
    }
    return null;
  }

  async fetch(req) {
    const url = new URL(req.url);
    const p = url.pathname;
    const M = req.method;
    const m = this.meta();
    try {
      this.purge();
      if (p === "/init" && M === "POST") {
        if (req.headers.get("x-verified") !== "1") return err("unverified", 403);
        if (m.owner) return err("vault already exists", 409);
        const b = await req.json();
        for (const k of ["kemPk", "dsaPk", "authHash"]) if (typeof b[k] !== "string" || b[k].length < 20) return err("missing " + k);
        if (!b.wrap?.ct || !b.wrap?.box) return err("missing wrap");
        this.ctx.storage.transactionSync(() => {
          this.setMeta("owner", req.headers.get("x-vault"));
          for (const k of ["kemPk", "dsaPk", "authHash"]) this.setMeta(k, b[k]);
          this.setMeta("ver", 1); this.setMeta("created", Date.now()); this.setMeta("rotate", 0);
          this.sql.exec("INSERT INTO wraps (rid, ver, ct, box) VALUES ('owner', 1, ?, ?)", b.wrap.ct, b.wrap.box);
          this.log("owner", "vault.created");
        });
        return j({ ok: true, ver: 1 });
      }

      // public keys: lets anyone verify ML-DSA signatures of entries and packs
      if (p === "/keys" && M === "GET") {
        if (!m.owner) return err("no vault", 404);
        const grants = this.sql.exec("SELECT id, label, dsaPk, revoked FROM grants").toArray();
        return j({ owner: m.owner, kemPk: m.kemPk, dsaPk: m.dsaPk, grants });
      }
      if (p === "/exists") return j({ exists: !!m.owner });

      const who = this.auth(req, m);
      if (!who) return err(m.owner ? "unauthorized" : "no vault", m.owner ? 401 : 404);
      const ver = parseInt(m.ver, 10);
      const canWrite = who.role === "owner" || who.grant.scope === "write";
      const touch = (col) => who.role === "agent" && this.sql.exec(`UPDATE grants SET lastUsed = ?, ${col} = ${col} + 1 WHERE id = ?`, Date.now(), who.id);

      if (p === "/whoami") return j({ role: who.role, id: who.id, owner: m.owner });

      if (p === "/me" && M === "GET") {
        const wrap = this.sql.exec("SELECT ct, box FROM wraps WHERE rid = ? AND ver = ?", who.id, ver).toArray()[0] || null;
        const out = { role: who.role, id: who.id, owner: m.owner, ver, wrap, entries: this.count(), scope: who.role === "owner" ? "owner" : who.grant.scope, kemPk: m.kemPk, dsaPk: m.dsaPk,
          guard: this.policy(m), quarantined: this.pending() };
        if (who.role === "owner") {
          out.grants = this.sql.exec("SELECT id, label, kemPk, dsaPk, scope, created, expires, lastUsed, reads, writes, revoked FROM grants ORDER BY created DESC").toArray();
          out.rotate = m.rotate === "1";
          out.created = +m.created;
        } else out.label = who.grant.label;
        return j(out);
      }

      if (p === "/entries" && M === "GET") {
        const since = parseInt(url.searchParams.get("since") || "0", 10);
        // agents never receive quarantined memories: the owner reviews them first
        const rows = this.sql.exec(`SELECT id, ver, by, ts, ct, sig, exp, q FROM entries WHERE ts > ? ${who.role === "owner" ? "" : "AND q = 0"} ORDER BY ts ASC`, since).toArray();
        touch("reads");
        if (who.role === "agent") this.log(who.id, "read", String(rows.length));
        return j({ ver, entries: rows });
      }

      if (p === "/entries" && M === "POST") {
        if (!canWrite) return err("read-only key", 403);
        const b = await req.json();
        const list = Array.isArray(b.entries) ? b.entries : [b];
        if (this.count() + list.length > MAX_ENTRIES) return err("vault full (" + MAX_ENTRIES + " memories)");
        const now = Date.now();
        const pol = this.policy(m);
        for (const e of list) {
          if (!/^[0-9a-f]{24}$/.test(e.id || "")) return err("bad id");
          const prev = this.sql.exec("SELECT by, q FROM entries WHERE id = ?", e.id || "").toArray()[0];
          // an agent can only re-seal its own memories: it can never overwrite one written by someone else
          if (prev && who.role === "agent" && prev.by !== who.id) return err("an agent cannot overwrite a memory it did not write", 403);
          e.q = who.role === "owner" ? (e.q ? 1 : 0) : pol === "all" ? 1 : pol === "off" ? 0 : (e.q || prev?.q ? 1 : 0);
          if (e.ver !== ver) return err("stale key version, reload", 409);
          if (e.by !== who.id) return err("by must be " + who.id);
          if (typeof e.ct !== "string" || e.ct.length > MAX_CT || typeof e.sig !== "string") return err("bad entry");
          if (e.exp != null && (!Number.isSafeInteger(e.exp) || e.exp <= now || e.exp > now + 3650 * 864e5)) return err("bad exp");
        }
        this.ctx.storage.transactionSync(() => {
          list.forEach((e, i) => this.sql.exec("INSERT OR REPLACE INTO entries (id, ver, by, ts, ct, sig, exp, q) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", e.id, e.ver, e.by, now + i, e.ct, e.sig, e.exp ?? null, e.q));
          touch("writes");
          this.log(who.id, "write", list.map((e) => e.id).join(","));
          const held = list.filter((e) => e.q).map((e) => e.id);
          if (held.length) this.log(who.id, "quarantine", held.join(","));
        });
        if (list.some((e) => e.exp)) await this.schedule();
        return j({ ok: true, ids: list.map((e) => e.id), ts: now, quarantined: list.filter((e) => e.q).map((e) => e.id) });
      }

      const del = p.match(/^\/entries\/([0-9a-f]{24})$/);
      if (del && M === "DELETE") {
        if (!canWrite) return err("read-only key", 403);
        if (who.role === "agent") {
          const prev = this.sql.exec("SELECT by FROM entries WHERE id = ?", del[1]).toArray()[0];
          if (prev && prev.by !== who.id) return err("an agent cannot delete a memory it did not write", 403);
        }
        this.sql.exec("DELETE FROM entries WHERE id = ?", del[1]);
        this.log(who.id, "delete", del[1]);
        return j({ ok: true });
      }

      // ----- owner only -----
      if (who.role !== "owner") return err("owner only", 403);

      if (p === "/grants" && M === "POST") {
        const b = await req.json();
        if (!/^[0-9a-f]{24}$/.test(b.id || "")) return err("bad id");
        for (const k of ["kemPk", "dsaPk", "tokenHash"]) if (typeof b[k] !== "string") return err("missing " + k);
        if (!b.wrap?.ct || !b.wrap?.box) return err("missing wrap");
        if (this.sql.exec("SELECT COUNT(*) AS n FROM grants WHERE revoked = 0").one().n >= 50) return err("50 agents max");
        const label = String(b.label || "agent").slice(0, 40);
        const scope = b.scope === "write" ? "write" : "read";
        const expires = b.expires ? parseInt(b.expires, 10) : null;
        this.ctx.storage.transactionSync(() => {
          this.sql.exec("INSERT INTO grants (id, label, kemPk, dsaPk, tokenHash, scope, created, expires) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            b.id, label, b.kemPk, b.dsaPk, b.tokenHash, scope, Date.now(), expires);
          this.sql.exec("INSERT INTO wraps (rid, ver, ct, box) VALUES (?, ?, ?, ?)", b.id, ver, b.wrap.ct, b.wrap.box);
          this.log("owner", "grant", b.id + ":" + label);
        });
        return j({ ok: true });
      }

      const rv = p.match(/^\/grants\/([0-9a-f]{24})$/);
      if (rv && M === "DELETE") {
        this.ctx.storage.transactionSync(() => {
          this.sql.exec("UPDATE grants SET revoked = 1 WHERE id = ?", rv[1]);
          this.sql.exec("DELETE FROM wraps WHERE rid = ?", rv[1]);
          this.setMeta("rotate", 1);
          this.log("owner", "revoke", rv[1]);
        });
        return j({ ok: true, rotate: true });
      }

      // new data key: every memory re-sealed, wraps only for owner + live agents
      if (p === "/rotate" && M === "POST") {
        const b = await req.json();
        if (b.ver !== ver + 1) return err("ver must be " + (ver + 1));
        const ids = new Set(this.sql.exec("SELECT id FROM entries").toArray().map((r) => r.id));
        const got = new Set((b.entries || []).map((e) => e.id));
        if (ids.size !== got.size || [...ids].some((i) => !got.has(i))) return err("rotation must include every memory", 409);
        const live = this.sql.exec("SELECT id FROM grants WHERE revoked = 0 AND (expires IS NULL OR expires > ?)", Date.now()).toArray().map((r) => r.id);
        if (!b.wraps?.owner) return err("missing owner wrap");
        for (const g of live) if (!b.wraps[g]) return err("missing wrap for " + g);
        this.ctx.storage.transactionSync(() => {
          for (const e of b.entries) this.sql.exec("UPDATE entries SET ver = ?, by = ?, ct = ?, sig = ? WHERE id = ?", b.ver, e.by, e.ct, e.sig, e.id);
          this.sql.exec("DELETE FROM wraps");
          for (const rid of ["owner", ...live]) this.sql.exec("INSERT INTO wraps (rid, ver, ct, box) VALUES (?, ?, ?, ?)", rid, b.ver, b.wraps[rid].ct, b.wraps[rid].box);
          this.setMeta("ver", b.ver); this.setMeta("rotate", 0);
          this.log("owner", "rotate", "v" + b.ver);
        });
        return j({ ok: true, ver: b.ver });
      }

      // ----- guard -----
      if (p === "/guard" && M === "GET") return j({ policy: this.policy(m), quarantined: this.pending() });
      if (p === "/guard" && M === "POST") {
        const b = await req.json();
        if (!["off", "outside", "all"].includes(b.policy)) return err("policy must be off, outside or all");
        this.setMeta("guard", b.policy); this.log("owner", "guard", b.policy);
        return j({ ok: true, policy: b.policy });
      }
      // release from quarantine: the owner's wallet signs the list, the owner key re-seals and re-signs each memory
      if (p === "/quarantine/approve" && M === "POST") {
        const b = await req.json();
        const list = Array.isArray(b.entries) ? b.entries : [];
        if (!list.length || list.length > 500) return err("nothing to approve");
        const ts = parseInt(b.ts, 10);
        if (!ts || Math.abs(Date.now() - ts) > 10 * 60 * 1000) return err("approval expired, sign again");
        const ids = list.map((e) => e.id);
        if (!verifyEvm(m.owner, approveMessage(this.env.BRAND || "RETIX", m.owner, ids, ts), String(b.signature || ""))) return err("approval must be signed by the vault wallet", 403);
        for (const e of list) {
          const row = this.sql.exec("SELECT q FROM entries WHERE id = ?", e.id || "").toArray()[0];
          if (!row) return err("memory " + e.id + " not found", 404);
          if (!row.q) return err("memory " + e.id + " is not in quarantine");
          if (e.ver !== ver || e.by !== "owner" || typeof e.ct !== "string" || e.ct.length > MAX_CT || typeof e.sig !== "string") return err("bad approval entry");
        }
        this.ctx.storage.transactionSync(() => {
          for (const e of list) this.sql.exec("UPDATE entries SET ct = ?, sig = ?, by = 'owner', ver = ?, q = 0 WHERE id = ?", e.ct, e.sig, e.ver, e.id);
          this.log("owner", "approve", ids.join(","));
        });
        return j({ ok: true, approved: ids.length });
      }
      if (p === "/quarantine/reject" && M === "POST") {
        const ids = ((await req.json()).ids || []).filter((x) => /^[0-9a-f]{24}$/.test(x)).slice(0, 500);
        let n = 0;
        this.ctx.storage.transactionSync(() => {
          for (const id of ids) n += this.sql.exec("DELETE FROM entries WHERE id = ? AND q = 1", id).rowsWritten;
          this.log("owner", "reject", ids.join(","));
        });
        return j({ ok: true, rejected: n });
      }
      // roll back everything a writer (an agent key) saved since a time: one click undoes a poisoned session
      if (p === "/rollback" && M === "POST") {
        const b = await req.json();
        const by = String(b.by || ""), since = parseInt(b.since, 10) || 0;
        if (by === "owner" || !/^[0-9a-f]{24}$/.test(by)) return err("rollback works on an agent key");
        const ids = this.sql.exec("SELECT id FROM entries WHERE by = ? AND ts >= ?", by, since).toArray().map((r) => r.id);
        this.ctx.storage.transactionSync(() => {
          this.sql.exec("DELETE FROM entries WHERE by = ? AND ts >= ?", by, since);
          this.log("owner", "rollback", by + ":" + ids.length);
        });
        return j({ ok: true, removed: ids.length, ids });
      }

      if (p === "/log" && M === "GET") return j({ log: this.sql.exec("SELECT ts, actor, action, ref FROM log ORDER BY ts DESC LIMIT 300").toArray() });

      if (p === "/wipe" && M === "POST") {
        this.ctx.storage.transactionSync(() => { for (const t of ["meta", "wraps", "grants", "entries", "log"]) this.sql.exec(`DELETE FROM ${t}`); });
        return j({ ok: true, wiped: true });
      }
      return err("not found", 404);
    } catch (e) {
      return err(String(e.message || e), 500);
    }
  }
}
