// An in-memory stand-in for the Supabase client: just enough of the query
// builder for the routes the simulator drives (select / filters / order /
// limit / single / insert / upsert / update / delete). Rows are copied in
// and out, as JSON over the wire would.

type Row = Record<string, unknown>;
type Filter = (r: Row) => boolean;

const clone = <T,>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const cmp = (a: unknown, b: unknown) => (a == null ? -1 : b == null ? 1 : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);
const num = (v: unknown) => (typeof v === "number" ? v : Number.isFinite(Number(v)) && v !== "" && v != null ? Number(v) : v);
const lt = (a: unknown, b: unknown) => {
  const x = num(a), y = num(b);
  return typeof x === "number" && typeof y === "number" ? x < y : String(a) < String(b);
};

export class FakeDb {
  tables = new Map<string, Row[]>();
  calls = 0;
  table(name: string) {
    if (!this.tables.has(name)) this.tables.set(name, []);
    return this.tables.get(name)!;
  }
  from(name: string) {
    this.calls++;
    return new Query(this, name);
  }
  rpc() {
    return Promise.resolve({ data: null, error: null });
  }
}

/** Column defaults, as Postgres fills them in for rows that don't set them. */
const DEFAULTS: Record<string, Row> = { workouts: { counts_as_training: true } };

class Query implements PromiseLike<{ data: unknown; error: null | { message: string }; count?: number }> {
  private filters: Filter[] = [];
  private orders: { col: string; asc: boolean }[] = [];
  private lim: number | null = null;
  private mode: "select" | "insert" | "upsert" | "update" | "delete" = "select";
  private payload: Row[] = [];
  private patch: Row = {};
  private conflict: string | null = null;
  private returning = false;
  private one: "one" | "maybe" | null = null;
  constructor(private db: FakeDb, private name: string) {}

  select(_cols?: string) {
    if (this.mode !== "select") this.returning = true;
    return this;
  }
  insert(rows: Row | Row[]) {
    this.mode = "insert";
    this.payload = (Array.isArray(rows) ? rows : [rows]).map(clone);
    return this;
  }
  upsert(rows: Row | Row[], opts?: { onConflict?: string }) {
    this.mode = "upsert";
    this.payload = (Array.isArray(rows) ? rows : [rows]).map(clone);
    this.conflict = opts?.onConflict ?? "id";
    return this;
  }
  update(patch: Row) {
    this.mode = "update";
    this.patch = clone(patch);
    return this;
  }
  delete() {
    this.mode = "delete";
    return this;
  }
  private val(r: Row, c: string) {
    return r[c] !== undefined ? r[c] : DEFAULTS[this.name]?.[c];
  }
  eq(c: string, v: unknown) {
    this.filters.push((r) => String(this.val(r, c)) === String(v));
    return this;
  }
  neq(c: string, v: unknown) {
    this.filters.push((r) => String(this.val(r, c)) !== String(v));
    return this;
  }
  gt(c: string, v: unknown) {
    this.filters.push((r) => r[c] != null && lt(v, r[c]));
    return this;
  }
  gte(c: string, v: unknown) {
    this.filters.push((r) => r[c] != null && !lt(r[c], v));
    return this;
  }
  lt(c: string, v: unknown) {
    this.filters.push((r) => r[c] != null && lt(r[c], v));
    return this;
  }
  lte(c: string, v: unknown) {
    this.filters.push((r) => r[c] != null && !lt(v, r[c]));
    return this;
  }
  in(c: string, vs: unknown[]) {
    const set = new Set(vs.map(String));
    this.filters.push((r) => set.has(String(r[c])));
    return this;
  }
  is(c: string, v: unknown) {
    this.filters.push((r) => (v === null ? r[c] == null : r[c] === v));
    return this;
  }
  not(c: string, op: string, v: unknown) {
    if (op === "is") this.filters.push((r) => (v === null ? r[c] != null : r[c] !== v));
    else if (op === "eq") this.filters.push((r) => String(r[c]) !== String(v));
    return this;
  }
  or() {
    return this;
  }
  order(col: string, opts?: { ascending?: boolean }) {
    this.orders.push({ col, asc: opts?.ascending !== false });
    return this;
  }
  limit(n: number) {
    this.lim = n;
    return this;
  }
  maybeSingle() {
    this.one = "maybe";
    return this;
  }
  /** Exactly one row (`.single()` on the real client). */
  single() {
    this.one = "one";
    return this;
  }

  private run(): { data: unknown; error: null | { message: string } } {
    const rows = this.db.table(this.name);
    const match = (r: Row) => this.filters.every((f) => f(r));
    let out: Row[] = [];
    if (this.mode === "select") {
      out = rows.filter(match);
    } else if (this.mode === "insert") {
      for (const p of this.payload) {
        if (p.id == null) p.id = `${this.name}-${rows.length + 1}-${Math.random().toString(36).slice(2, 8)}`;
        if (p.client_id != null && rows.some((r) => r.client_id === p.client_id)) {
          return { data: null, error: { message: "duplicate key value violates unique constraint (client_id)" } };
        }
        rows.push(p);
      }
      out = this.payload;
    } else if (this.mode === "upsert") {
      const keys = (this.conflict ?? "id").split(",").map((k) => k.trim());
      for (const p of this.payload) {
        const at = rows.findIndex((r) => keys.every((k) => String(r[k]) === String(p[k])));
        if (at >= 0) rows[at] = { ...rows[at], ...p };
        else rows.push(p);
      }
      out = this.payload;
    } else if (this.mode === "update") {
      for (const r of rows) if (match(r)) Object.assign(r, clone(this.patch));
      out = rows.filter(match);
    } else if (this.mode === "delete") {
      out = rows.filter(match);
      this.db.tables.set(this.name, rows.filter((r) => !match(r)));
    }
    for (const o of [...this.orders].reverse()) out = [...out].sort((a, b) => (o.asc ? cmp(a[o.col], b[o.col]) : cmp(b[o.col], a[o.col])));
    if (this.lim != null) out = out.slice(0, this.lim);
    const data = clone(out);
    if (this.one) {
      if (data.length === 0) return this.one === "maybe" ? { data: null, error: null } : { data: null, error: { message: "no rows" } };
      return { data: data[0], error: null };
    }
    if (this.mode !== "select" && !this.returning) return { data: null, error: null };
    return { data, error: null };
  }

  then<A = { data: unknown; error: null | { message: string } }, B = never>(
    ok?: ((v: { data: unknown; error: null | { message: string } }) => A | PromiseLike<A>) | null,
    bad?: ((e: unknown) => B | PromiseLike<B>) | null
  ): PromiseLike<A | B> {
    return Promise.resolve(this.run()).then(ok, bad);
  }
}
