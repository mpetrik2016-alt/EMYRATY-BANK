import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  hashPin,
  verifyPin,
  createSessionToken,
  hashToken,
  generateCustomerNo,
  generateAccountNumber,
  normalizeAccountNumber,
  validateRegistration,
  parseAmountToCents,
} from './security.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STATIC_DIR = path.join(__dirname, '..', 'dist');

export const SESSION_COOKIE = 'eb_session';
const SESSION_DAYS = 7;
const MAX_PIN_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

// --- pomocne funkce --------------------------------------------------------
function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    out[key] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

function sessionCookie(token, maxAgeSeconds) {
  const attrs = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (process.env.NODE_ENV === 'production') attrs.push('Secure');
  return attrs.join('; ');
}

function toNumber(value) {
  return Number(value ?? 0);
}

function serializeAccount(row) {
  return {
    id: String(row.id),
    accountNumber: row.account_number,
    currency: row.currency,
    balance: toNumber(row.balance_cents) / 100,
    balanceCents: toNumber(row.balance_cents),
  };
}

function serializeTransaction(row) {
  return {
    id: String(row.id),
    direction: row.direction,
    amount: toNumber(row.amount_cents) / 100,
    balanceAfter: toNumber(row.balance_after_cents) / 100,
    counterpartyName: row.counterparty_name,
    counterpartyAccount: row.counterparty_account,
    note: row.note,
    createdAt: row.created_at,
  };
}

function serializeCustomer(row) {
  return {
    id: String(row.id),
    customerNo: row.customer_no,
    fullName: row.full_name,
    email: row.email,
    createdAt: row.created_at,
  };
}

// Velmi jednoduchy limit pro autentizacni endpointy (per IP).
function createRateLimiter({ windowMs, max }) {
  const hits = new Map();
  return (req, res, next) => {
    const key = req.ip || 'unknown';
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || entry.resetAt < now) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    entry.count += 1;
    if (entry.count > max) {
      res.status(429).json({ error: 'Příliš mnoho požadavků. Zkuste to prosím za chvíli.' });
      return;
    }
    next();
  };
}

export function createApp({ db, staticDir = DEFAULT_STATIC_DIR } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '32kb' }));

  // --- SSE: synchronizace zmen mezi klienty ---------------------------------
  const streams = new Map(); // customerId -> Set<res>

  function subscribe(customerId, res) {
    const key = String(customerId);
    if (!streams.has(key)) streams.set(key, new Set());
    streams.get(key).add(res);
    return () => {
      const set = streams.get(key);
      if (!set) return;
      set.delete(res);
      if (set.size === 0) streams.delete(key);
    };
  }

  function broadcast(customerIds, event) {
    const payload = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const id of customerIds) {
      const set = streams.get(String(id));
      if (!set) continue;
      for (const res of set) {
        res.write(payload);
      }
    }
  }

  // --- middleware -----------------------------------------------------------
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });

  const authLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 40 });

  // CSRF: u zapisujicich pozadavku vyzadujeme shodu Origin s hostitelem.
  app.use((req, res, next) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const origin = req.get('origin');
      if (origin) {
        try {
          if (new URL(origin).host !== req.get('host')) {
            return res.status(403).json({ error: 'Neplatný původ požadavku.' });
          }
        } catch {
          return res.status(403).json({ error: 'Neplatný původ požadavku.' });
        }
      }
    }
    next();
  });

  const requireDb = (req, res, next) => {
    if (!db) {
      return res.status(503).json({
        error: 'Databáze není připojena. Připojte prosím trvalou cloudovou databázi (Supabase) v nastavení.',
        code: 'database_not_configured',
      });
    }
    next();
  };

  // Prihlaseni pres session cookie; klient nikdy neposila sve customerId.
  const attachCustomer = async (req, res, next) => {
    req.customer = null;
    if (!db) return next();
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!token) return next();
    try {
      const rows = await db.query(
        `SELECT c.id, c.customer_no, c.full_name, c.email, c.created_at
           FROM sessions s
           JOIN customers c ON c.id = s.customer_id
          WHERE s.token_hash = $1 AND s.expires_at > now()`,
        [hashToken(token)],
      );
      if (rows.length > 0) req.customer = rows[0];
    } catch (err) {
      return next(err);
    }
    next();
  };

  app.use('/api', attachCustomer);

  const requireCustomer = (req, res, next) => {
    if (!req.customer) {
      return res.status(401).json({ error: 'Nejste přihlášeni.' });
    }
    next();
  };

  const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

  // --- zdraví ---------------------------------------------------------------
  app.get(
    '/api/health',
    asyncRoute(async (req, res) => {
      if (!db) {
        return res.json({ status: 'ok', database: 'not_configured', persistent: false });
      }
      await db.query('SELECT 1');
      res.json({ status: 'ok', database: 'connected', persistent: db.persistent, driver: db.driver });
    }),
  );

  // --- registrace -----------------------------------------------------------
  app.post(
    '/api/auth/register',
    requireDb,
    authLimiter,
    asyncRoute(async (req, res) => {
      const { errors, fullName, email, pin } = validateRegistration(req.body ?? {});
      if (errors.length > 0) {
        return res.status(400).json({ error: errors[0], errors });
      }

      const pinHash = await hashPin(pin);
      const token = createSessionToken();

      try {
        const result = await db.transaction(async (tx) => {
          const existing = await tx.query('SELECT id FROM customers WHERE email = $1', [email]);
          if (existing.length > 0) {
            const error = new Error('Účet s tímto e-mailem už existuje.');
            error.status = 409;
            throw error;
          }

          let customer = null;
          for (let attempt = 0; attempt < 5 && !customer; attempt += 1) {
            try {
              const rows = await tx.query(
                `INSERT INTO customers (customer_no, full_name, email, pin_hash)
                 VALUES ($1, $2, $3, $4)
                 RETURNING id, customer_no, full_name, email, created_at`,
                [generateCustomerNo(), fullName, email, pinHash],
              );
              customer = rows[0];
            } catch (err) {
              if (err.code === '23505' && String(err.detail || err.constraint || '').includes('customer_no')) {
                continue;
              }
              throw err;
            }
          }
          if (!customer) {
            const error = new Error('Nepodařilo se vytvořit zákaznické ID, zkuste to znovu.');
            error.status = 500;
            throw error;
          }

          let account = null;
          for (let attempt = 0; attempt < 5 && !account; attempt += 1) {
            try {
              const rows = await tx.query(
                `INSERT INTO accounts (customer_id, account_number, currency, balance_cents)
                 VALUES ($1, $2, 'CZK', 0)
                 RETURNING id, account_number, currency, balance_cents`,
                [customer.id, generateAccountNumber()],
              );
              account = rows[0];
            } catch (err) {
              if (err.code === '23505') continue;
              throw err;
            }
          }
          if (!account) {
            const error = new Error('Nepodařilo se vytvořit číslo účtu, zkuste to znovu.');
            error.status = 500;
            throw error;
          }

          await tx.query(
            `INSERT INTO sessions (customer_id, token_hash, expires_at)
             VALUES ($1, $2, now() + ($3 || ' days')::interval)`,
            [customer.id, hashToken(token), String(SESSION_DAYS)],
          );

          return { customer, account };
        });

        res.setHeader('Set-Cookie', sessionCookie(token, SESSION_DAYS * 24 * 3600));
        res.status(201).json({
          customer: serializeCustomer(result.customer),
          accounts: [serializeAccount(result.account)],
        });
      } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        throw err;
      }
    }),
  );

  // --- prihlaseni -----------------------------------------------------------
  app.post(
    '/api/auth/login',
    requireDb,
    authLimiter,
    asyncRoute(async (req, res) => {
      const identifier = String(req.body?.identifier ?? '').trim();
      const pin = String(req.body?.pin ?? '');

      if (!identifier || !pin) {
        return res.status(400).json({ error: 'Zadejte zákaznické ID (nebo e-mail) a PIN.' });
      }

      const rows = await db.query(
        `SELECT id, customer_no, full_name, email, created_at, pin_hash, pin_failed_attempts, pin_locked_until
           FROM customers
          WHERE upper(customer_no) = upper($1) OR email = lower($1)`,
        [identifier],
      );
      const customer = rows[0];

      // Stejna odpoved pro neexistujici ucet i spatny PIN (bez prozrazeni existence).
      const genericError = { error: 'Neplatné zákaznické ID nebo PIN.' };
      if (!customer) return res.status(401).json(genericError);

      if (customer.pin_locked_until && new Date(customer.pin_locked_until) > new Date()) {
        return res.status(429).json({
          error: 'Účet je dočasně zablokován po několika chybných pokusech. Zkuste to za 15 minut.',
        });
      }

      const valid = await verifyPin(pin, customer.pin_hash);
      if (!valid) {
        const attempts = toNumber(customer.pin_failed_attempts) + 1;
        const locked = attempts >= MAX_PIN_ATTEMPTS;
        await db.query(
          `UPDATE customers
              SET pin_failed_attempts = $1,
                  pin_locked_until = CASE WHEN $2 THEN now() + ($3 || ' minutes')::interval ELSE pin_locked_until END
            WHERE id = $4`,
          [locked ? 0 : attempts, locked, String(LOCK_MINUTES), customer.id],
        );
        return res.status(401).json(
          locked
            ? { error: 'Účet byl zablokován na 15 minut kvůli opakovaným chybným PINům.' }
            : genericError,
        );
      }

      const token = createSessionToken();
      await db.transaction(async (tx) => {
        await tx.query('UPDATE customers SET pin_failed_attempts = 0, pin_locked_until = NULL WHERE id = $1', [
          customer.id,
        ]);
        await tx.query(
          `INSERT INTO sessions (customer_id, token_hash, expires_at)
           VALUES ($1, $2, now() + ($3 || ' days')::interval)`,
          [customer.id, hashToken(token), String(SESSION_DAYS)],
        );
      });

      res.setHeader('Set-Cookie', sessionCookie(token, SESSION_DAYS * 24 * 3600));
      res.json({ customer: serializeCustomer(customer) });
    }),
  );

  app.post(
    '/api/auth/logout',
    asyncRoute(async (req, res) => {
      const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
      if (db && token) {
        await db.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
      }
      res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
      res.json({ ok: true });
    }),
  );

  // --- muj ucet -------------------------------------------------------------
  app.get(
    '/api/me',
    requireDb,
    requireCustomer,
    asyncRoute(async (req, res) => {
      const accounts = await db.query(
        `SELECT id, account_number, currency, balance_cents
           FROM accounts
          WHERE customer_id = $1
          ORDER BY id`,
        [req.customer.id],
      );

      res.json({
        customer: serializeCustomer(req.customer),
        accounts: accounts.map(serializeAccount),
      });
    }),
  );

  // --- historie transakci (jen vlastni ucet) --------------------------------
  app.get(
    '/api/accounts/:accountId/transactions',
    requireDb,
    requireCustomer,
    asyncRoute(async (req, res) => {
      const accountId = String(req.params.accountId);
      if (!/^\d+$/.test(accountId)) {
        return res.status(400).json({ error: 'Neplatné ID účtu.' });
      }

      const owned = await db.query(
        'SELECT id, account_number, currency, balance_cents FROM accounts WHERE id = $1 AND customer_id = $2',
        [accountId, req.customer.id],
      );
      if (owned.length === 0) {
        // Cizi ucet se chova jako neexistujici - neprozrazujeme jeho existenci.
        return res.status(404).json({ error: 'Účet nebyl nalezen.' });
      }

      const rows = await db.query(
        `SELECT id, direction, amount_cents, balance_after_cents, counterparty_name,
                counterparty_account, note, created_at
           FROM transactions
          WHERE account_id = $1 AND customer_id = $2
          ORDER BY created_at DESC, id DESC
          LIMIT 100`,
        [accountId, req.customer.id],
      );

      res.json({
        account: serializeAccount(owned[0]),
        transactions: rows.map(serializeTransaction),
      });
    }),
  );

  // --- prevod ---------------------------------------------------------------
  app.post(
    '/api/transfers',
    requireDb,
    requireCustomer,
    asyncRoute(async (req, res) => {
      const fromAccountId = String(req.body?.fromAccountId ?? '');
      const toAccountNumber = normalizeAccountNumber(req.body?.toAccountNumber);
      const cents = parseAmountToCents(req.body?.amount);
      const note = String(req.body?.note ?? '').trim().slice(0, 140) || null;

      if (!/^\d+$/.test(fromAccountId)) {
        return res.status(400).json({ error: 'Vyberte účet, ze kterého chcete poslat peníze.' });
      }
      if (!toAccountNumber) {
        return res.status(400).json({ error: 'Zadejte číslo cílového účtu.' });
      }
      if (cents === null) {
        return res.status(400).json({ error: 'Zadejte platnou částku (např. 250 nebo 250,50).' });
      }

      let outcome;
      try {
        outcome = await db.transaction(async (tx) => {
          // Cilovy ucet podle cisla uctu.
          const target = await tx.query('SELECT id FROM accounts WHERE account_number = $1', [toAccountNumber]);
          if (target.length === 0) {
            const error = new Error('Cílový účet nebyl nalezen.');
            error.status = 404;
            throw error;
          }
          const toId = target[0].id;

          if (String(toId) === fromAccountId) {
            const error = new Error('Nelze převést peníze na stejný účet.');
            error.status = 400;
            throw error;
          }

          // Zamkneme oba ucty v deterministickem poradi (zamezi deadlocku).
          const ids = [fromAccountId, String(toId)].sort((a, b) => Number(a) - Number(b));
          const locked = await tx.query(
            `SELECT id, customer_id, account_number, currency, balance_cents
               FROM accounts
              WHERE id = $1 OR id = $2
              ORDER BY id
              FOR UPDATE`,
            [ids[0], ids[1]],
          );

          const from = locked.find((row) => String(row.id) === fromAccountId);
          const to = locked.find((row) => String(row.id) === String(toId));

          // Izolace: prevadet lze pouze z uctu, ktery patri prihlasenemu zakaznikovi.
          if (!from || String(from.customer_id) !== String(req.customer.id)) {
            const error = new Error('Účet nebyl nalezen.');
            error.status = 404;
            throw error;
          }
          if (!to) {
            const error = new Error('Cílový účet nebyl nalezen.');
            error.status = 404;
            throw error;
          }
          if (from.currency !== to.currency) {
            const error = new Error('Převod mezi různými měnami není podporován.');
            error.status = 422;
            throw error;
          }
          if (toNumber(from.balance_cents) < cents) {
            const error = new Error('Na účtu není dostatek prostředků.');
            error.status = 422;
            throw error;
          }

          const debited = await tx.query(
            'UPDATE accounts SET balance_cents = balance_cents - $1 WHERE id = $2 RETURNING balance_cents',
            [cents, fromAccountId],
          );
          const credited = await tx.query(
            'UPDATE accounts SET balance_cents = balance_cents + $1 WHERE id = $2 RETURNING balance_cents',
            [cents, String(toId)],
          );

          const sender = await tx.query('SELECT id, full_name FROM customers WHERE id = $1', [req.customer.id]);
          const recipient = await tx.query('SELECT id, full_name FROM customers WHERE id = $1', [to.customer_id]);

          const transferRows = await tx.query(
            `INSERT INTO transfers (customer_id, from_account_id, to_account_id, amount_cents, currency, note)
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING id, amount_cents, currency, note, created_at`,
            [req.customer.id, fromAccountId, String(toId), cents, from.currency, note],
          );
          const transfer = transferRows[0];

          await tx.query(
            `INSERT INTO transactions
               (account_id, customer_id, transfer_id, direction, counterparty_name, counterparty_account,
                amount_cents, balance_after_cents, note)
             VALUES ($1, $2, $3, 'out', $4, $5, $6, $7, $8)`,
            [
              fromAccountId,
              req.customer.id,
              transfer.id,
              recipient[0]?.full_name ?? null,
              to.account_number,
              cents,
              debited[0].balance_cents,
              note,
            ],
          );
          await tx.query(
            `INSERT INTO transactions
               (account_id, customer_id, transfer_id, direction, counterparty_name, counterparty_account,
                amount_cents, balance_after_cents, note)
             VALUES ($1, $2, $3, 'in', $4, $5, $6, $7, $8)`,
            [
              String(toId),
              to.customer_id,
              transfer.id,
              sender[0]?.full_name ?? null,
              from.account_number,
              cents,
              credited[0].balance_cents,
              note,
            ],
          );

          return {
            transfer: {
              id: String(transfer.id),
              amount: toNumber(transfer.amount_cents) / 100,
              currency: transfer.currency,
              note: transfer.note,
              createdAt: transfer.created_at,
              toAccountNumber: to.account_number,
            },
            fromAccountId: String(from.id),
            toAccountId: String(toId),
            fromBalance: toNumber(debited[0].balance_cents) / 100,
            toBalance: toNumber(credited[0].balance_cents) / 100,
            senderCustomerId: req.customer.id,
            recipientCustomerId: to.customer_id,
          };
        });
      } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        throw err;
      }

      // Synchronizace: oba ucastnici dostanou udalost okamzite.
      broadcast([outcome.senderCustomerId, outcome.recipientCustomerId], {
        type: 'transfer',
        transferId: outcome.transfer.id,
        fromAccountId: outcome.fromAccountId,
        toAccountId: outcome.toAccountId,
        amount: outcome.transfer.amount,
      });

      res.status(201).json({
        transfer: outcome.transfer,
        account: {
          id: outcome.fromAccountId,
          balance: outcome.fromBalance,
          balanceCents: Math.round(outcome.fromBalance * 100),
        },
      });
    }),
  );

  // --- SSE stream -----------------------------------------------------------
  app.get(
    '/api/events',
    requireDb,
    requireCustomer,
    (req, res) => {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      res.write(`event: ready\ndata: ${JSON.stringify({ type: 'ready' })}\n\n`);
      const unsubscribe = subscribe(req.customer.id, res);
      const heartbeat = setInterval(() => res.write(': ping\n\n'), 25000);

      req.on('close', () => {
        clearInterval(heartbeat);
        unsubscribe();
        res.end();
      });
    },
  );

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Endpoint neexistuje.' });
  });

  // --- staticke soubory (SPA) ----------------------------------------------
  if (staticDir && fs.existsSync(staticDir)) {
    app.use(express.static(staticDir, { index: 'index.html' }));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  // --- chybovy handler ------------------------------------------------------
  app.use((err, req, res, next) => {
    console.error('[api] neocekavana chyba:', err);
    if (res.headersSent) return next(err);
    res.status(500).json({ error: 'Na serveru došlo k chybě. Zkuste to prosím znovu.' });
  });

  app.locals.broadcast = broadcast;
  return app;
}
