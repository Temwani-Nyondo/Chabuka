// Test helper: an in-memory stand-in for the Supabase query builder.
import { canMove, isLifecycleTable } from '@chabuka/shared';

export type Row = Record<string, unknown>;

export class FakeQuery implements PromiseLike<{ data: unknown; count: number | null; error: null }> {
  private filters: { col: string; val: unknown }[] = [];
  private likes: { col: string; re: RegExp }[] = [];
  private inFilters: { col: string; vals: unknown[] }[] = [];
  private notFilters: { col: string; val: unknown }[] = [];
  private nullFilters: string[] = [];
  private ranges: { col: string; op: 'lt' | 'gt' | 'lte' | 'gte'; val: string }[] = [];
  private take: number | null = null;
  private op: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select';
  private payload: Row | Row[] | null = null;
  private wantCount = false;
  private conflict: string | null = null;
  private ignoreDuplicates = false;

  constructor(
    private table: Map<string, Row>,
    private keyOf: (row: Row) => string,
  ) {}

  select(_cols?: string, opts?: { count?: string; head?: boolean }): this {
    if (opts?.count) this.wantCount = true;
    return this;
  }

  eq(col: string, val: unknown): this {
    this.filters.push({ col, val });
    return this;
  }

  is(col: string, val: null): this {
    if (val === null) this.nullFilters.push(col);
    else this.filters.push({ col, val });
    return this;
  }

  lt(col: string, val: string): this {
    this.ranges.push({ col, op: 'lt', val });
    return this;
  }

  /** Case-insensitive match with % as the wildcard. */
  ilike(col: string, pattern: string): this {
    const re = new RegExp(`^${pattern.split('%').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
    this.likes.push({ col, re });
    return this;
  }

  gt(col: string, val: string): this {
    this.ranges.push({ col, op: 'gt', val });
    return this;
  }

  lte(col: string, val: string): this {
    this.ranges.push({ col, op: 'lte', val });
    return this;
  }

  gte(col: string, val: string): this {
    this.ranges.push({ col, op: 'gte', val });
    return this;
  }

  in(col: string, vals: unknown[]): this {
    this.inFilters.push({ col, vals });
    return this;
  }

  /** As in SQL, a row with nothing in the column doesn't match either. */
  neq(col: string, val: unknown): this {
    this.notFilters.push({ col, val });
    return this;
  }

  delete(): this {
    this.op = 'delete';
    return this;
  }

  private orderBy: { col: string; ascending: boolean } | null = null;

  order(col: string, opts?: { ascending?: boolean }): this {
    this.orderBy = { col, ascending: opts?.ascending ?? true };
    return this;
  }

  limit(n: number): this {
    this.take = n;
    return this;
  }

  private window: [number, number] | null = null;

  range(from: number, to: number): this {
    this.window = [from, to];
    return this;
  }

  insert(row: Row): this {
    this.op = 'insert';
    this.payload = row;
    return this;
  }

  upsert(row: Row, opts?: { onConflict?: string; ignoreDuplicates?: boolean }): this {
    this.op = 'upsert';
    this.payload = row;
    this.conflict = opts?.onConflict ?? null;
    this.ignoreDuplicates = !!opts?.ignoreDuplicates;
    return this;
  }

  update(patch: Row): this {
    this.op = 'update';
    this.payload = patch;
    return this;
  }

  maybeSingle(): PromiseLike<{ data: unknown; count: number | null; error: null }> {
    return Promise.resolve(this.run(true));
  }

  single(): PromiseLike<{ data: unknown; count: number | null; error: null }> {
    return Promise.resolve(this.run(true));
  }

  then<TResult1 = { data: unknown; count: number | null; error: null }, TResult2 = never>(
    onfulfilled?: ((value: { data: unknown; count: number | null; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return Promise.resolve(this.run(false)).then(onfulfilled, onrejected);
  }

  private matches(row: Row): boolean {
    return (
      this.likes.every((l) => l.re.test(String(row[l.col] ?? ''))) &&
      this.filters.every((f) => row[f.col] === f.val) &&
      this.inFilters.every((f) => f.vals.includes(row[f.col])) &&
      this.notFilters.every((f) => row[f.col] !== f.val) &&
      this.nullFilters.every((c) => row[c] == null) &&
      this.ranges.every((r) => {
        const a = new Date(String(row[r.col])).getTime();
        const b = new Date(r.val).getTime();
        return r.op === 'lt' ? a < b : r.op === 'gt' ? a > b : r.op === 'lte' ? a <= b : a >= b;
      })
    );
  }

  private run(single: boolean): { data: unknown; count: number | null; error: null } {
    if (this.op === 'insert' || this.op === 'upsert') {
      const rows = (Array.isArray(this.payload) ? this.payload : [this.payload]) as Row[];
      const written: Row[] = [];
      for (const item of rows) {
        const row = { ...item };
        if (row['id'] === undefined) row['id'] = crypto.randomUUID();
        const key = this.keyOf(row);
        const existing = this.table.get(key);
        if (this.op === 'insert' && existing && this.conflict === null) {
          return { data: null, count: null, error: null };
        }
        // ON CONFLICT DO NOTHING: the existing row stays exactly as it was.
        if (this.op === 'upsert' && existing && this.ignoreDuplicates) continue;
        this.table.set(key, { ...(existing ?? {}), ...row });
        written.push(this.table.get(key) ?? row);
      }
      if (single) return { data: written[written.length - 1] ?? null, count: null, error: null };
      // Like the real client: an array insert always returns a list.
      if (Array.isArray(this.payload)) return { data: written, count: null, error: null };
      return { data: written.length === 1 ? (written[0] ?? null) : written, count: null, error: null };
    }
    if (this.op === 'update') {
      // Match first, like WHERE, then return the updated rows the way
      // RETURNING does — never re-filter on the new values.
      const matched = [...this.table.entries()].filter(([, row]) => this.matches(row));
      for (const [key, row] of matched) this.table.set(key, { ...row, ...(this.payload as Row) });
      const rows = matched.map(([, row]) => ({ ...row, ...(this.payload as Row) }));
      if (single) return { data: rows[0] ?? null, count: null, error: null };
      return { data: rows, count: null, error: null };
    }
    if (this.op === 'delete') {
      for (const [key, row] of this.table.entries()) {
        if (this.matches(row)) this.table.delete(key);
      }
      return { data: null, count: null, error: null };
    }
    let rows = [...this.table.values()].filter((r) => this.matches(r));
    if (this.orderBy) {
      const { col, ascending } = this.orderBy;
      rows = rows.sort((x, y) => {
        const xv = x[col] as number | string;
        const yv = y[col] as number | string;
        return (xv < yv ? -1 : xv > yv ? 1 : 0) * (ascending ? 1 : -1);
      });
    }
    if (this.window) rows = rows.slice(this.window[0], this.window[1] + 1);
    if (this.take != null) rows = rows.slice(0, this.take);
    if (this.wantCount) return { data: null, count: rows.length, error: null };
    if (single) return { data: rows[0] ?? null, count: null, error: null };
    return { data: rows, count: null, error: null };
  }
}


// --- The database's own rules, in memory ---------------------------------------------------------------------------------

type Client = { from(table: string): unknown };
type Op = { op: 'update' | 'insert' | 'delete'; table: string; where?: Row; set?: Row; row?: Row; rows?: Row[]; expect?: number; onConflict?: string };
const inside = (q: unknown) => q as { table: Map<string, Row>; keyOf: (r: Row) => string };

/**
 * Gives a fake client the two database functions every change goes through (apply_change, claim_event), with the same
 * promises: only allowed moves, all of a change or none of it, and one event per key. Tables a test never mentioned are
 * empty. The real functions are tested against Postgres in lifecycle.pg.test.ts and games.pg.test.ts.
 */
export function withRpc<T extends Client>(client: T): T & { events: Map<string, Row> } {
  const events = new Map<string, Row>();
  const spare = new Map<string, Map<string, Row>>();
  const inner = client.from.bind(client);
  const from = (table: string): unknown => {
    if (table === 'lifecycle_events') return new FakeQuery(events, (r) => String(r['id']));
    let q: unknown = null;
    try {
      q = inner(table);
    } catch {
      q = null;
    }
    if (q) return q;
    if (!spare.has(table)) spare.set(table, new Map());
    return new FakeQuery(spare.get(table)!, (r) => String(r['id']));
  };
  const fail = (code: string, message: string) => Object.assign(new Error(message), { code });
  const hits = (row: Row, where: Row) =>
    Object.entries(where).every(([k, v]) => (Array.isArray(v) ? v.map(String).includes(String(row[k])) : v === null ? row[k] == null : k === 'voided' && v === false ? !row[k] : row[k] === v));

  function apply(p: { checks: { table: string; id: string; version?: number }[]; event: Row | null; writes: Op[] }) {
    const undo: (() => void)[] = [];
    const seen = new Set<Map<string, Row>>();
    const open = (table: string) => {
      const q = inside(from(table));
      if (!seen.has(q.table)) {
        seen.add(q.table);
        const copy = [...q.table.entries()];
        undo.push(() => {
          q.table.clear();
          for (const [k, r] of copy) q.table.set(k, r);
        });
      }
      return q;
    };
    try {
      for (const c of p.checks) {
        const row = [...open(c.table).table.values()].find((r) => r['id'] === c.id);
        if (!row || (c.version != null && row['version'] !== c.version)) throw fail('LC002', `Someone changed this first (${c.table})`);
      }
      let eventId: string | null = null;
      if (p.event) {
        const key = p.event['key'];
        const twin = key ? [...events.values()].find((e) => e['request_key'] === key) : undefined;
        if (twin) return { event_id: twin['id'], duplicate: true };
        eventId = crypto.randomUUID();
        const { key: _key, ...rest } = p.event;
        events.set(eventId, { id: eventId, ...rest, data: rest['data'] ?? {}, request_key: key ?? null, created_at: new Date().toISOString(), steps_done: [], settled_at: null, lease_until: null, attempts: 0 });
        const id = eventId;
        undo.push(() => events.delete(id));
      }
      for (const w of p.writes) {
        const q = open(w.table);
        if (w.op === 'insert') {
          for (const r of w.rows ?? [w.row!]) {
            const row: Row = { ...r };
            const key = q.keyOf(row);
            if (row['id'] === undefined && key === 'undefined') row['id'] = crypto.randomUUID();
            const at = q.keyOf(row);
            if (q.table.has(at)) {
              if (w.onConflict === 'nothing') continue;
              throw fail('23505', `duplicate key in ${w.table}`);
            }
            q.table.set(at, row);
          }
          continue;
        }
        const found = [...q.table.entries()].filter(([, r]) => hits(r, w.where!));
        if (w.expect != null && found.length !== w.expect) throw fail('LC002', `Someone changed this first (${w.table})`);
        for (const [k, r] of found) {
          if (w.op === 'delete') {
            q.table.delete(k);
            continue;
          }
          const to = w.set!['status'];
          if (typeof to === 'string' && typeof r['status'] === 'string' && isLifecycleTable(w.table) && !canMove(w.table, r['status'], to)) throw fail('LC001', `${w.table} cannot go from ${r['status']} to ${to}`);
          q.table.set(k, { ...r, ...w.set, ...(typeof r['version'] === 'number' ? { version: r['version'] + 1 } : {}) });
        }
      }
      return { event_id: eventId, duplicate: false };
    } catch (err) {
      for (const u of undo.reverse()) u();
      throw err;
    }
  }

  const rpc = async (name: string, args: Row) => {
    if (name === 'claim_event') {
      const e = events.get(String(args['p_id']));
      return { data: e && !e['settled_at'] ? [e] : [], error: null };
    }
    if (name !== 'apply_change') {
      const own = (client as { rpc?: (n: string, a: Row) => unknown }).rpc;
      if (own) return own.call(client, name, args) as Promise<{ data: unknown; error: null }>;
      throw new Error(`unexpected function ${name}`);
    }
    try {
      return { data: apply(args['p'] as Parameters<typeof apply>[0]), error: null };
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (!code) throw err;
      return { data: null, error: { code, message: (err as Error).message } };
    }
  };
  return Object.assign(Object.create(client as object) as T, { from, rpc, events });
}
