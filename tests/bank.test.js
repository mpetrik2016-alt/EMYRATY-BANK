import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startBank, deposit } from './helpers.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emyraty-data-'));
let bank;
let alice;
let bob;
let aliceAccount;
let bobAccount;

async function waitForTransferEvent(cookie, trigger) {
  const controller = new AbortController();
  const response = await fetch(`${bank.baseUrl}/api/events`, {
    headers: { Cookie: cookie, Accept: 'text/event-stream' },
    signal: controller.signal,
  });
  assert.equal(response.status, 200, 'SSE stream se musi otevrit');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let timer;

  const eventPromise = (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error('SSE stream byl uzavren');
      buffer += decoder.decode(value, { stream: true });
      if (buffer.includes('event: transfer')) return buffer;
    }
  })();
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('SSE udalost nedorazila vcas')), 8000);
  });

  await trigger();
  try {
    return await Promise.race([eventPromise, timeout]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

before(async () => {
  bank = await startBank({ dataDir });
  alice = bank.client();
  bob = bank.client();

  const a = await alice.request('/auth/register', {
    method: 'POST',
    body: { fullName: 'Alice Nováková', email: 'alice@example.com', pin: '4821' },
  });
  assert.equal(a.status, 201);
  aliceAccount = a.data.accounts[0];

  const b = await bob.request('/auth/register', {
    method: 'POST',
    body: { fullName: 'Bob Svoboda', email: 'bob@example.com', pin: '9137' },
  });
  assert.equal(b.status, 201);
  bobAccount = b.data.accounts[0];
});

after(async () => {
  await bank?.stop();
});

test('registrace vrati zakaznicke ID a PIN ulozi jen jako scrypt hash', async () => {
  assert.match(aliceAccount.accountNumber, /^\d{6}-\d{10}\/0100$/);

  const rows = await bank.db.query('SELECT * FROM customers ORDER BY id');
  assert.equal(rows.length, 2);

  for (const row of rows) {
    assert.match(row.customer_no, /^\d{4}-\d{6}$/, 'zakaznicke ID ma vlastni format');
    assert.ok(row.pin_hash.startsWith('scrypt$'), 'PIN je ulozen jako scrypt hash');
    assert.notEqual(row.pin_hash, '4821');
    assert.notEqual(row.pin_hash, '9137');
    assert.ok(row.pin_hash.length > 60);
  }

  const plaintexts = rows.map((row) => row.pin_hash).join(' ');
  assert.equal(plaintexts.includes('4821'), false, 'PIN 4821 nesmi byt v DB citelny');
  assert.equal(plaintexts.includes('9137'), false, 'PIN 9137 nesmi byt v DB citelny');

  // API nikdy nevraci hash ani PIN.
  const me = await alice.request('/me');
  assert.equal(me.status, 200);
  const payload = JSON.stringify(me.data);
  assert.equal(payload.includes('pin'), false);
  assert.equal(payload.includes('scrypt'), false);
});

test('prihlaseni vyzaduje spravny PIN a chraneny endpoint bez relace vraci 401', async () => {
  const anonymous = bank.client();
  const unauthorized = await anonymous.request('/me');
  assert.equal(unauthorized.status, 401);

  const wrong = await bank.client().request('/auth/login', {
    method: 'POST',
    body: { identifier: 'alice@example.com', pin: '0000' },
  });
  assert.equal(wrong.status, 401);

  const correct = await bank.client().request('/auth/login', {
    method: 'POST',
    body: { identifier: 'alice@example.com', pin: '4821' },
  });
  assert.equal(correct.status, 200);
  assert.equal(correct.data.customer.fullName, 'Alice Nováková');
  assert.equal(JSON.stringify(correct.data).includes('pin'), false);
});

test('zakaznik vidi pouze svuj ucet (izolace dat)', async () => {
  const own = await alice.request('/me');
  assert.equal(own.status, 200);
  assert.equal(own.data.accounts.length, 1);
  assert.equal(own.data.accounts[0].accountNumber, aliceAccount.accountNumber);

  const foreignHistory = await alice.request(`/accounts/${bobAccount.id}/transactions`);
  assert.equal(foreignHistory.status, 404, 'cizi ucet se chova jako neexistujici');

  const foreignTransfer = await alice.request('/transfers', {
    method: 'POST',
    body: { fromAccountId: bobAccount.id, toAccountNumber: aliceAccount.accountNumber, amount: '10' },
  });
  assert.equal(foreignTransfer.status, 404, 'z ciziho uctu nelze prevadet');

  const bobRows = await bank.db.query('SELECT balance_cents FROM accounts WHERE id = $1', [bobAccount.id]);
  assert.equal(Number(bobRows[0].balance_cents), 0, 'cizi zustatek zustal nezmeneny');
});

test('prevod se ulozi do databaze a projevi se u obou zakazniku vcetne zive synchronizace', async () => {
  await deposit(bank, aliceAccount.id, 50_000); // 500,00 CZK - simulace prichoziho vkladu

  const ssePromise = waitForTransferEvent(bob.cookie, async () => {
    const response = await alice.request('/transfers', {
      method: 'POST',
      body: {
        fromAccountId: aliceAccount.id,
        toAccountNumber: bobAccount.accountNumber,
        amount: '250,50',
        note: 'Nájem',
      },
    });
    assert.equal(response.status, 201);
    assert.equal(response.data.transfer.amount, 250.5);
    assert.equal(response.data.account.balance, 249.5);
  });

  const ssePayload = await ssePromise;
  assert.match(ssePayload, /"amount":250.5/);

  const aliceBalance = await bank.db.query('SELECT balance_cents FROM accounts WHERE id = $1', [aliceAccount.id]);
  const bobBalance = await bank.db.query('SELECT balance_cents FROM accounts WHERE id = $1', [bobAccount.id]);
  assert.equal(Number(aliceBalance[0].balance_cents), 24_950);
  assert.equal(Number(bobBalance[0].balance_cents), 25_050);

  const transfers = await bank.db.query('SELECT * FROM transfers');
  assert.equal(transfers.length, 1);
  assert.equal(Number(transfers[0].amount_cents), 25_050);

  const aliceHistory = await alice.request(`/accounts/${aliceAccount.id}/transactions`);
  assert.equal(aliceHistory.status, 200);
  assert.equal(aliceHistory.data.transactions.length, 1);
  assert.equal(aliceHistory.data.transactions[0].direction, 'out');
  assert.equal(aliceHistory.data.transactions[0].counterpartyName, 'Bob Svoboda');

  const bobHistory = await bob.request(`/accounts/${bobAccount.id}/transactions`);
  assert.equal(bobHistory.data.transactions.length, 1);
  assert.equal(bobHistory.data.transactions[0].direction, 'in');
  assert.equal(bobHistory.data.transactions[0].amount, 250.5);
  assert.equal(bobHistory.data.transactions[0].note, 'Nájem');
  assert.equal(bobHistory.data.transactions[0].balanceAfter, 250.5);
});

test('prevod bez dostatku prostredku se neulozi (atomicky rollback)', async () => {
  const before = await bank.db.query('SELECT COUNT(*)::int AS count FROM transactions');
  const response = await bob.request('/transfers', {
    method: 'POST',
    body: { fromAccountId: bobAccount.id, toAccountNumber: aliceAccount.accountNumber, amount: '100000' },
  });
  assert.equal(response.status, 422);

  const after = await bank.db.query('SELECT COUNT(*)::int AS count FROM transactions');
  assert.equal(after[0].count, before[0].count, 'nevznikla zadna transakce');

  const bobBalance = await bank.db.query('SELECT balance_cents FROM accounts WHERE id = $1', [bobAccount.id]);
  assert.equal(Number(bobBalance[0].balance_cents), 25_050, 'zustatek se nezmenil');
});

test('soubezna prevody zachovaji soucet penez (zadne ztracene prostredky)', async () => {
  const before = await bank.db.query(
    'SELECT (SELECT balance_cents FROM accounts WHERE id = $1)::bigint + (SELECT balance_cents FROM accounts WHERE id = $2)::bigint AS total',
    [aliceAccount.id, bobAccount.id],
  );

  const results = await Promise.all(
    Array.from({ length: 6 }, () =>
      bob.request('/transfers', {
        method: 'POST',
        body: { fromAccountId: bobAccount.id, toAccountNumber: aliceAccount.accountNumber, amount: '60' },
      }),
    ),
  );

  const succeeded = results.filter((result) => result.status === 201).length;
  assert.equal(succeeded, 4, 'ctyri prevody po 60 Kc se vejdou do zustatku 250,50 Kc, dalsi musi selhat');
  assert.equal(
    results.filter((result) => result.status === 422).length,
    2,
    'zbyle prevody skonci nedostatkem prostredku',
  );

  const after = await bank.db.query(
    'SELECT (SELECT balance_cents FROM accounts WHERE id = $1)::bigint + (SELECT balance_cents FROM accounts WHERE id = $2)::bigint AS total',
    [aliceAccount.id, bobAccount.id],
  );
  assert.equal(Number(after[0].total), Number(before[0].total), 'soucet zustatku se nesmi zmenit');

  const txCount = await bank.db.query('SELECT COUNT(*)::int AS count FROM transactions');
  assert.equal(txCount[0].count, 2 + succeeded * 2, 'kazdy prevod ma prave dve transakce (debet + kredit)');
});

test('data preziji restart aplikace (trvale ulozeni mimo proces)', async () => {
  const aliceNo = (await alice.request('/me')).data.customer.customerNo;

  await bank.stop();
  bank = await startBank({ dataDir });

  const fresh = bank.client();
  const login = await fresh.request('/auth/login', {
    method: 'POST',
    body: { identifier: aliceNo, pin: '4821' },
  });
  assert.equal(login.status, 200, 'po restartu se lze prihlasit stejnym PINem');

  const me = await fresh.request('/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.customer.customerNo, aliceNo);

  const history = await fresh.request(`/accounts/${aliceAccount.id}/transactions`);
  assert.equal(history.status, 200);
  assert.equal(history.data.transactions.length, 5, 'historie transakci zustala ulozena');
  assert.equal(history.data.account.balance, 489.5, 'zustatek po restartu odpovida datum v DB');

  const transfers = await bank.db.query('SELECT COUNT(*)::int AS count FROM transfers');
  assert.equal(transfers[0].count, 5, 'prevody jsou trvale ulozene');
});
