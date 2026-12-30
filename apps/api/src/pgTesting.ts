// Test helper: a real Postgres (PGlite) with every Chabuka migration applied, for what the in-memory stand-in cannot
// show: triggers, constraints, and changes that must save together or not at all.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';

const MIGRATIONS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../supabase/migrations');

// The parts of a Supabase project the migrations lean on.
const SUPABASE_STUB = `
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create schema storage; create schema extensions;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}'::jsonb, email_confirmed_at timestamptz, last_sign_in_at timestamptz, created_at timestamptz default now());
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create function auth.role() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claim.role', true), '') $$;
create table storage.buckets (id text primary key, name text, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb);
create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
create function storage.filename(name text) returns text language sql immutable as $$ select name $$;
create function storage.extension(name text) returns text language sql immutable as $$ select name $$;
create publication supabase_realtime;
grant usage on schema public, auth, storage to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
`;

async function build(files: string[]): Promise<PGlite> {
  const db = new PGlite({ extensions: { btree_gist } });
  await db.exec(SUPABASE_STUB);
  for (const file of files) {
    try {
      await db.exec(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8'));
    } catch (err) {
      throw new Error(`${file}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return db;
}

/** A fresh database. Applying every migration is slow, so all but the newest are kept as a snapshot between runs. */
export async function pgWorld(): Promise<PGlite> {
  const files = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
  const settled = files.filter((f) => f < '20261226');
  const fresh = files.filter((f) => f >= '20261226');
  const h = crypto.createHash('sha256').update(SUPABASE_STUB);
  for (const f of settled) h.update(f).update(fs.readFileSync(path.join(MIGRATIONS, f)));
  const snap = path.join(os.tmpdir(), `chabuka-pg-${h.digest('hex').slice(0, 16)}.tar`);
  let db: PGlite;
  if (fs.existsSync(snap)) {
    db = new PGlite({ extensions: { btree_gist }, loadDataDir: new Blob([new Uint8Array(fs.readFileSync(snap))]) });
  } else {
    db = await build(settled);
    const dump = await db.dumpDataDir('none');
    fs.writeFileSync(`${snap}.${process.pid}`, new Uint8Array(await dump.arrayBuffer()));
    fs.renameSync(`${snap}.${process.pid}`, snap);
  }
  for (const f of fresh) {
    try {
      await db.exec(fs.readFileSync(path.join(MIGRATIONS, f), 'utf8'));
    } catch (err) {
      throw new Error(`${f}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return db;
}

/** Runs statements as one kind of caller, the way the API (service_role) or a browser (authenticated) would. */
export async function as<T>(db: PGlite, role: 'service_role' | 'authenticated' | 'anon', userId: string | null, fn: (q: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role ${role}; set local request.jwt.claim.role = '${role}'; set local request.jwt.claim.sub = '${userId ?? ''}';`);
    return fn(async (sql, params) => (await tx.query<Record<string, unknown>>(sql, params)).rows);
  });
}

// --- A Supabase-shaped client over it ---------------------------------------------------------------------------------------

type Json = Record<string, unknown>;
type Answer = { data: unknown; count: number | null; error: { code?: string; message: string } | null };
const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** The part of supabase-js the API uses, run against the real database as the service role. Rows come back as JSON, the way PostgREST sends them. */
class PgQuery implements PromiseLike<Answer> {
  private conds: string[] = [];
  private params: unknown[] = [];
  private op: 'select' | 'insert' | 'update' | 'delete' | 'upsert' = 'select';
  private body: Json | Json[] = {};
  private opts: { onConflict?: string; ignoreDuplicates?: boolean } = {};
  private sort: string[] = [];
  private take = '';
  private counting = false;

  constructor(
    private db: PGlite,
    private table: string,
  ) {}

  private p(v: unknown): string {
    this.params.push(v);
    return `$${this.params.length}`;
  }
  private cmp(col: string, op: string, v: unknown): this {
    this.conds.push(`t.${ident(col)} ${op} (jsonb_populate_record(null::${ident(this.table)}, ${this.p(JSON.stringify({ [col]: v }))}::jsonb)).${ident(col)}`);
    return this;
  }
  select(_cols?: string, o?: { count?: string }): this {
    if (o?.count) this.counting = true;
    return this;
  }
  eq = (c: string, v: unknown) => this.cmp(c, '=', v);
  neq = (c: string, v: unknown) => this.cmp(c, '<>', v);
  gt = (c: string, v: unknown) => this.cmp(c, '>', v);
  gte = (c: string, v: unknown) => this.cmp(c, '>=', v);
  lt = (c: string, v: unknown) => this.cmp(c, '<', v);
  lte = (c: string, v: unknown) => this.cmp(c, '<=', v);
  is(c: string, v: null | boolean): this {
    this.conds.push(`t.${ident(c)} is ${v === null ? 'null' : String(v)}`);
    return this;
  }
  not(c: string, op: string, v: unknown): this {
    if (op !== 'is' || v !== null) throw new Error('only not(col, is, null) is supported');
    this.conds.push(`t.${ident(c)} is not null`);
    return this;
  }
  in(c: string, vals: unknown[]): this {
    this.conds.push(`t.${ident(c)} in (select (jsonb_populate_record(null::${ident(this.table)}, jsonb_build_object(${this.p(c)}::text, x))).${ident(c)} from jsonb_array_elements(${this.p(JSON.stringify(vals))}::jsonb) x)`);
    return this;
  }
  contains(c: string, vals: unknown[]): this {
    return this.cmp(c, '@>', vals);
  }
  overlaps(c: string, vals: unknown[]): this {
    return this.cmp(c, '&&', vals);
  }
  ilike(c: string, pattern: string): this {
    this.conds.push(`t.${ident(c)} ilike ${this.p(pattern)}`);
    return this;
  }
  order(c: string, o?: { ascending?: boolean }): this {
    this.sort.push(`t.${ident(c)} ${o?.ascending === false ? 'desc' : 'asc'}`);
    return this;
  }
  range(from: number, to: number): this {
    this.take = ` limit ${to - from + 1} offset ${from}`;
    return this;
  }
  limit(n: number): this {
    this.take = ` limit ${n}`;
    return this;
  }
  insert(b: Json | Json[]): this {
    return this.set('insert', b);
  }
  update(b: Json): this {
    return this.set('update', b);
  }
  upsert(b: Json | Json[], o: { onConflict?: string; ignoreDuplicates?: boolean } = {}): this {
    this.opts = o;
    return this.set('upsert', b);
  }
  delete(): this {
    return this.set('delete', {});
  }
  private set(op: PgQuery['op'], b: Json | Json[]): this {
    this.op = op;
    this.body = b;
    return this;
  }
  private async run(): Promise<Answer> {
    const t = ident(this.table);
    const where = this.conds.length ? ` where ${this.conds.join(' and ')}` : '';
    let sql: string;
    if (this.op === 'select') {
      sql = `select to_jsonb(t) r from ${t} t${where}${this.sort.length ? ` order by ${this.sort.join(', ')}` : ''}${this.take}`;
    } else if (this.op === 'delete') {
      sql = `delete from ${t} t${where} returning to_jsonb(t) r`;
    } else if (this.op === 'update') {
      const b = `jsonb_populate_record(null::${t}, ${this.p(JSON.stringify(this.body))}::jsonb)`;
      sql = `update ${t} t set ${Object.keys(this.body).map((k) => `${ident(k)} = (${b}).${ident(k)}`).join(', ')}${where} returning to_jsonb(t) r`;
    } else {
      const rows = Array.isArray(this.body) ? this.body : [this.body];
      if (!rows.length) return { data: [], count: null, error: null };
      const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))].map(ident);
      const on = this.opts.onConflict?.split(',').map((c) => ident(c.trim())).join(', ');
      const set = cols.map((c) => `${c} = excluded.${c}`).join(', ');
      const conflict = this.op === 'insert' ? '' : ` on conflict ${on ? `(${on})` : '(id)'} do ${this.opts.ignoreDuplicates ? 'nothing' : `update set ${set}`}`;
      sql = `insert into ${t} as t (${cols.join(', ')}) select ${cols.join(', ')} from jsonb_populate_recordset(null::${t}, ${this.p(JSON.stringify(rows))}::jsonb)${conflict} returning to_jsonb(t) r`;
    }
    try {
      const { rows } = await this.db.query<{ r: Json }>(sql, this.params);
      const data = rows.map((x) => x.r);
      return { data, count: this.counting ? data.length : null, error: null };
    } catch (err) {
      const e = err as { code?: string; message: string };
      return { data: null, count: null, error: { ...(e.code ? { code: e.code } : {}), message: e.message } };
    }
  }
  async maybeSingle(): Promise<Answer> {
    const a = await this.run();
    return a.error ? a : { ...a, data: (a.data as Json[])[0] ?? null };
  }
  async single(): Promise<Answer> {
    const a = await this.maybeSingle();
    return a.error || a.data ? a : { ...a, error: { code: 'PGRST116', message: 'no rows' } };
  }
  then<A = Answer, B = never>(ok?: ((v: Answer) => A | PromiseLike<A>) | null, bad?: ((e: unknown) => B | PromiseLike<B>) | null): Promise<A | B> {
    return this.run().then(ok, bad);
  }
}

export function pgClient(db: PGlite) {
  return {
    from: (table: string) => new PgQuery(db, table),
    rpc: async (name: string, args: Json): Promise<Answer> => {
      const keys = Object.keys(args);
      try {
        const { rows } = await db.query<Json>(
          `select ${name === 'claim_event' ? 'to_jsonb(f)' : 'f'} r from ${ident(name)}(${keys.map((k, i) => `${ident(k)} => $${i + 1}`).join(', ')}) f`,
          keys.map((k) => (typeof args[k] === 'object' && args[k] !== null ? JSON.stringify(args[k]) : args[k])),
        );
        const out = rows.map((r) => r['r']);
        return { data: name === 'claim_event' ? out : out[0], count: null, error: null };
      } catch (err) {
        const e = err as { code?: string; message: string };
        return { data: null, count: null, error: { ...(e.code ? { code: e.code } : {}), message: e.message } };
      }
    },
  };
}
