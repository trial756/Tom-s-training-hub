import { createClient } from "@supabase/supabase-js";
import { currentProfile } from "@/lib/profile";

// Server-only client using the service role key. Never import this from a
// client component — it bypasses row level security entirely.
// Typed `any` for the schema generic: this project has no generated
// Database types (see supabase/schema.sql for the source of truth), so we
// don't ask supabase-js to type-check table/column names against a schema
// it doesn't know.
type Client = ReturnType<typeof createClient<any, "public", any>>;
let cachedClient: Client | null = null;

/** Tables that are never the demo's: which devices are signed in, and the widget's keys. */
export const REAL_ONLY_TABLES = new Set(["trusted_devices", "widget_tokens"]);

let demoClient: Client | null = null;
/** The same client with every table read and written as its demo copy (lib/profile.ts). */
function demoOf(real: Client): Client {
  return new Proxy(real, {
    get(target, prop, receiver) {
      if (prop === "from") return (table: string) => target.from(REAL_ONLY_TABLES.has(table) ? table : `demo_${table}`);
      if (prop === "rpc") return () => { throw new Error("rpc isn't routed to the demo profile"); };
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}

export function supabaseAdmin(): Client {
  // The planner simulator (sim/) runs the real routes against an in-memory database.
  const sim = (globalThis as { __TTH_SIM_DB__?: unknown }).__TTH_SIM_DB__;
  if (sim) return sim as Client;
  const real = realClient();
  if (currentProfile() === "demo") return (demoClient ??= demoOf(real));
  return real;
}

/** Always the real tables, whatever the request's profile (the demo reset uses it). */
export function realClient(): Client {
  if (cachedClient) return cachedClient;

  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceKey) {
    throw new Error(
      "Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variables."
    );
  }

  cachedClient = createClient<any, "public", any>(url, serviceKey, {
    auth: { persistSession: false },
  });

  return cachedClient;
}
