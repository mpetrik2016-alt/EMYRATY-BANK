import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../server/db.js';
import { createApp } from '../server/app.js';

/**
 * Spusti banku nad skutecnym PostgreSQL enginem (PGlite = PostgreSQL ve WASM)
 * s vlastnim datovym adresarem, aby se dala otestovat i trvalost dat.
 */
export async function startBank({ dataDir } = {}) {
  const dir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'emyraty-bank-'));
  const db = await createDatabase({ pglitePath: dir });
  const app = createApp({ db, staticDir: null });

  const server = await new Promise((resolve) => {
    const instance = app.listen(0, () => resolve(instance));
  });
  // Adresa se bere ze skutecne navazaneho socketu (testy tak nikdy nepinuji rozhrani).
  const address = server.address();
  const host = address.family === 'IPv6' || address.family === 6 ? `[${address.address}]` : address.address;
  const baseUrl = `http://${host}:${address.port}`;

  return {
    db,
    dir,
    baseUrl,
    server,
    client: () => createClient(baseUrl),
    async stop() {
      await new Promise((resolve) => server.close(resolve));
      await db.close();
    },
  };
}

export function createClient(baseUrl) {
  let cookie = '';

  async function request(endpoint, { method = 'GET', body } = {}) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;

    const response = await fetch(`${baseUrl}/api${endpoint}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    const setCookies = response.headers.getSetCookie?.() ?? [];
    for (const raw of setCookies) {
      const pair = raw.split(';')[0];
      if (pair.startsWith('eb_session=')) cookie = pair;
    }

    const data = await response.json().catch(() => ({}));
    return { status: response.status, data };
  }

  return {
    request,
    get cookie() {
      return cookie;
    },
    set cookie(value) {
      cookie = value;
    },
  };
}

/** Simuluje prichozí vklad (napr. mzda) - primy zapis do databaze, ne API. */
export async function deposit(bank, accountId, cents) {
  await bank.db.query('UPDATE accounts SET balance_cents = balance_cents + $1 WHERE id = $2', [cents, accountId]);
}
