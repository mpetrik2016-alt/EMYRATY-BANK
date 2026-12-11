import { createDatabase } from './db.js';
import { createApp } from './app.js';

const port = Number(process.env.PORT || 3000);

let db = null;
try {
  db = await createDatabase();
} catch (err) {
  console.error('[start] databazi se nepodarilo pripojit:', err.message);
  db = null;
}

if (!db && process.env.PGLITE_PATH) {
  try {
    db = await createDatabase({ pglitePath: process.env.PGLITE_PATH });
    console.warn('[start] DATABASE_URL neni nastavena - pouzivam lokalni PGlite v', process.env.PGLITE_PATH);
  } catch (err) {
    console.error('[start] lokalni PGlite se nepodarilo spustit:', err.message);
    db = null;
  }
}

if (!db) {
  console.warn(
    '[start] DATABASE_URL neni nastavena - aplikace bezi, ale ucty a prevody vyzaduji trvalou databazi (PostgreSQL).',
  );trvalou cloudovou databazi.',
  );
} else {
  console.log(`[start] databaze pripojena (driver=${db.driver}, persistent=${db.persistent})`);
}

const app = createApp({ db });
const server = app.listen(port, '0.0.0.0', () => {
  console.log(`[start] EMYRATY BANK bezi na http://0.0.0.0:${port}`);
});

async function shutdown(signal) {
  console.log(`[stop] prijato ${signal}, ukoncuji...`);
  server.close();
  try {
    await db?.close();
  } catch (err) {
    console.error('[stop] chyba pri uzavirani databaze:', err.message);
  }
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
