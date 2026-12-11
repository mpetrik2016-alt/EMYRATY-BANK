import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_FILE = path.join(__dirname, 'schema.sql');

/**
 * Jednotne rozhrani databaze pro oba drivery:
 *   query(text, params) -> rows[]
 *   transaction(fn)     -> vysledek fn({ query })
 *   exec(sql)           -> vice prikazu najednou (migrace)
 *   close()
 * Produkce: PostgreSQL (Supabase / DATABASE_URL) pres driver `pg`.
 * Testy:    PGlite (skutecny PostgreSQL engine ve WASM) se stejnym SQL.
 */

function stripSslMode(connectionString) {
  try {
    const url = new URL(connectionString);
    url.searchParams.delete('sslmode');
    return url.toString();
  } catch {
    return connectionString;
  }
}

function isLocalHost(connectionString) {
  try {
    const host = new URL(connectionString).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

async function createPgDatabase({ connectionString, caCert, max = 5 }) {
  const ssl = caCert
    ? { ca: caCert, rejectUnauthorized: true }
    : isLocalHost(connectionString)
      ? false
      : { rejectUnauthorized: false };

  const pool = new pg.Pool({
    connectionString: caCert ? stripSslMode(connectionString) : connectionString,
    ssl,
    max,
    connectionTimeoutMillis: 15000,
    idleTimeoutMillis: 30000,
  });

  pool.on('error', (err) => {
    console.error('[db] chyba necinneho spojeni:', err.message);
  });

  const db = {
    driver: 'postgres',
    persistent: true,
    async query(text, params = []) {
      const result = await pool.query(text, params);
      return result.rows;
    },
    async exec(sql) {
      await pool.query(sql);
    },
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn({
          query: async (text, params = []) => (await client.query(text, params)).rows,
        });
        await client.query('COMMIT');
        return result;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          /* spojeni uz muze byt uzavrene */
        }
        throw err;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };

  await db.exec(fs.readFileSync(SCHEMA_FILE, 'utf8'));
  return db;
}

async function createPgliteDatabase({ pglitePath }) {
  const { PGlite } = await import('@electric-sql/pglite');
  const lite = new PGlite(pglitePath);
  // PGlite ma jedno spojeni - transakce serializujeme, aby se neprekryvaly.
  let queue = Promise.resolve();

  const db = {
    driver: 'pglite',
    persistent: Boolean(pglitePath),
    async query(text, params = []) {
      const result = await lite.query(text, params);
      return result.rows;
    },
    async exec(sql) {
      await lite.exec(sql);
    },
    transaction(fn) {
      const run = queue.then(() =>
        lite.transaction(async (tx) =>
          fn({
            query: async (text, params = []) => (await tx.query(text, params)).rows,
          }),
        ),
      );
      queue = run.catch(() => {});
      return run;
    },
    async close() {
      await queue;
      await lite.close();
    },
  };

  await db.exec(fs.readFileSync(SCHEMA_FILE, 'utf8'));
  return db;
}

/**
 * Vrati databazi podle konfigurace, nebo null kdyz neni nastavena
 * (aplikace pak bezí v rezimu "databaze nepripojena" a nic nepredstira).
 */
export async function createDatabase(options = {}) {
  const connectionString = options.connectionString || process.env.DATABASE_URL || '';
  const caCert = (options.caCert ?? process.env.SUPABASE_DB_CA_CERT ?? '').replace(/\\n/g, '\n').trim();
  const pglitePath = options.pglitePath || process.env.PGLITE_PATH || '';

  if (connectionString) {
    return createPgDatabase({ connectionString, caCert: caCert || null });
  }
  if (pglitePath) {
    return createPgliteDatabase({ pglitePath });
  }
  return null;
}
