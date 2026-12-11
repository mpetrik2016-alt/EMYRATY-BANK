import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, formatDate, formatMoney } from './api.js';

function Logo() {
  return (
    <div className="logo">
      <span className="logo-mark">E</span>
      <span className="logo-text">
        EMYRATY<span> BANK</span>
      </span>
    </div>
  );
}

function Toast({ toast }) {
  if (!toast) return null;
  return (
    <div className={`toast toast-${toast.kind}`} role="status">
      {toast.message}
    </div>
  );
}

function AuthScreen({ onAuthenticated, databaseWarning }) {
  const [mode, setMode] = useState('login');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [login, setLogin] = useState({ identifier: '', pin: '' });
  const [register, setRegister] = useState({ fullName: '', email: '', pin: '', pinAgain: '' });

  async function submit(event) {
    event.preventDefault();
    setError('');
    if (databaseWarning) {
      setError('Databáze není připojena, přihlášení teď není možné.');
      return;
    }
    setBusy(true);
    try {
      if (mode === 'login') {
        const data = await api('/auth/login', { method: 'POST', body: login });
        onAuthenticated(data.customer);
      } else {
        if (register.pin !== register.pinAgain) {
          throw new Error('Zadané PINy se neshodují.');
        }
        const data = await api('/auth/register', {
          method: 'POST',
          body: { fullName: register.fullName, email: register.email, pin: register.pin },
        });
        onAuthenticated(data.customer);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-shell">
      <div className="auth-card">
        <Logo />
        <p className="auth-claim">Vaše peníze v bezpečném cloudu.</p>

        {databaseWarning ? (
          <div className="banner banner-warning">
            Trvalá cloudová databáze zatím není připojena. Připojte Supabase v nastavení, aby se účty a převody
            ukládaly trvale.
          </div>
        ) : null}

        <div className="tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            className={mode === 'login' ? 'tab active' : 'tab'}
            onClick={() => {
              setMode('login');
              setError('');
            }}
          >
            Přihlásit se
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            className={mode === 'register' ? 'tab active' : 'tab'}
            onClick={() => {
              setMode('register');
              setError('');
            }}
          >
            Nový účet
          </button>
        </div>

        <form onSubmit={submit} className="form">
          {mode === 'login' ? (
            <>
              <label className="field">
                <span>Zákaznické ID nebo e-mail</span>
                <input
                  id="login-identifier"
                  name="identifier"
                  value={login.identifier}
                  onChange={(event) => setLogin({ ...login, identifier: event.target.value })}
                  placeholder="např. 2026-000123"
                  autoComplete="username"
                  required
                />
              </label>
              <label className="field">
                <span>PIN</span>
                <input
                  id="login-pin"
                  name="pin"
                  value={login.pin}
                  onChange={(event) => setLogin({ ...login, pin: event.target.value.replace(/\D/g, '') })}
                  placeholder="••••"
                  inputMode="numeric"
                  type="password"
                  maxLength={6}
                  autoComplete="current-password"
                  required
                />
              </label>
            </>
          ) : (
            <>
              <label className="field">
                <span>Jméno a příjmení</span>
                <input
                  id="full-name"
                  name="fullName"
                  value={register.fullName}
                  onChange={(event) => setRegister({ ...register, fullName: event.target.value })}
                  placeholder="Jan Novák"
                  autoComplete="name"
                  required
                />
              </label>
              <label className="field">
                <span>E-mail</span>
                <input
                  id="email"
                  name="email"
                  value={register.email}
                  onChange={(event) => setRegister({ ...register, email: event.target.value })}
                  placeholder="jan.novak@email.cz"
                  type="email"
                  autoComplete="email"
                  required
                />
              </label>
              <div className="field-row">
                <label className="field">
                  <span>PIN (4–6 číslic)</span>
                  <input
                    id="pin"
                    name="pin"
                    value={register.pin}
                    onChange={(event) => setRegister({ ...register, pin: event.target.value.replace(/\D/g, '') })}
                    placeholder="••••"
                    inputMode="numeric"
                    type="password"
                    maxLength={6}
                    autoComplete="new-password"
                    required
                  />
                </label>
                <label className="field">
                  <span>PIN znovu</span>
                  <input
                    id="pin-again"
                    name="pinAgain"
                    value={register.pinAgain}
                    onChange={(event) =>
                      setRegister({ ...register, pinAgain: event.target.value.replace(/\D/g, '') })
                    }
                    placeholder="••••"
                    inputMode="numeric"
                    type="password"
                    maxLength={6}
                    autoComplete="new-password"
                    required
                  />
                </label>
              </div>
              <p className="hint">
                PIN ukládáme pouze jako bezpečný hash (scrypt). Nikdy ho neuvidíme v otevřené podobě.
              </p>
            </>
          )}

          {error ? <p className="error" role="alert">{error}</p> : null}

          <button type="submit" className="button primary" disabled={busy}>
            {busy ? 'Zpracovávám…' : mode === 'login' ? 'Přihlásit se' : 'Vytvořit účet'}
          </button>
        </form>
      </div>
      <p className="auth-footer">Data jsou uložena v trvalé cloudové databázi.</p>
    </div>
  );
}

function TransactionList({ transactions, currency, emptyText }) {
  if (transactions.length === 0) {
    return <p className="empty">{emptyText}</p>;
  }
  return (
    <ul className="tx-list">
      {transactions.map((tx) => (
        <li key={tx.id} className="tx">
          <div className="tx-icon" data-direction={tx.direction}>
            {tx.direction === 'in' ? '↓' : '↑'}
          </div>
          <div className="tx-body">
            <p className="tx-title">{tx.counterpartyName || 'Neznámý protějšek'}</p>
            <p className="tx-meta">
              {tx.counterpartyAccount}
              {tx.note ? ` · ${tx.note}` : ''}
            </p>
            <p className="tx-date">{formatDate(tx.createdAt)}</p>
          </div>
          <div className="tx-right">
            <p className={tx.direction === 'in' ? 'amount in' : 'amount out'}>
              {tx.direction === 'in' ? '+' : '−'}
              {formatMoney(tx.amount, currency)}
            </p>
            <p className="tx-balance">{formatMoney(tx.balanceAfter, currency)}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

function Dashboard({ me, account, transactions, live, onTransfer, onLogout, onRefresh, busy }) {
  return (
    <div className="screen">
      <header className="topbar">
        <Logo />
        <div className="topbar-right">
          <span className={live ? 'live-dot live' : 'live-dot'} title={live ? 'Živě synchronizováno' : 'Připojuji…'}>
            {live ? 'živě' : 'offline'}
          </span>
          <button type="button" className="button ghost small" onClick={onLogout}>
            Odhlásit
          </button>
        </div>
      </header>

      <section className="balance-card">
        <p className="balance-label">Disponibilní zůstatek</p>
        <p className="balance-value">{formatMoney(account?.balance ?? 0, account?.currency ?? 'CZK')}</p>
        <p className="balance-account">{account?.accountNumber}</p>
        <div className="balance-meta">
          <span>
            Zákaznické ID: <strong>{me.customer.customerNo}</strong>
          </span>
          <span>{me.customer.fullName}</span>
        </div>
      </section>

      <div className="actions">
        <button type="button" className="button primary" onClick={onTransfer}>
          Poslat peníze
        </button>
        <button type="button" className="button secondary" onClick={onRefresh} disabled={busy}>
          Obnovit
        </button>
      </div>

      <section className="panel">
        <div className="panel-head">
          <h2>Poslední pohyby</h2>
          <span className="panel-note">uloženo v databázi</span>
        </div>
        <TransactionList
          transactions={transactions}
          currency={account?.currency ?? 'CZK'}
          emptyText="Zatím žádné transakce. Pošlete první převod."
        />
      </section>
    </div>
  );
}

function TransferScreen({ me, account, onDone, onBack, onNotify }) {
  const [form, setForm] = useState({ toAccountNumber: '', amount: '', note: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const data = await api('/transfers', {
        method: 'POST',
        body: {
          fromAccountId: account.id,
          toAccountNumber: form.toAccountNumber,
          amount: form.amount,
          note: form.note,
        },
      });
      onNotify({
        kind: 'success',
        message: `Odesláno ${formatMoney(data.transfer.amount, data.transfer.currency)} na účet ${data.transfer.toAccountNumber}.`,
      });
      onDone();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="screen">
      <header className="topbar">
        <button type="button" className="button ghost small" onClick={onBack}>
          ← Zpět
        </button>
        <span className="screen-title">Nový převod</span>
        <span />
      </header>

      <form className="panel form" onSubmit={submit}>
        <div className="from-account">
          <span>Z účtu</span>
          <strong>{account?.accountNumber}</strong>
          <span className="muted">{formatMoney(account?.balance ?? 0, account?.currency ?? 'CZK')}</span>
        </div>

        <label className="field">
          <span>Číslo cílového účtu</span>
          <input
            value={form.toAccountNumber}
            onChange={(event) => setForm({ ...form, toAccountNumber: event.target.value })}
            placeholder="000000-1234567890/0100"
            required
          />
        </label>

        <label className="field">
          <span>Částka ({account?.currency ?? 'CZK'})</span>
          <input
            value={form.amount}
            onChange={(event) => setForm({ ...form, amount: event.target.value })}
            placeholder="250,00"
            inputMode="decimal"
            required
          />
        </label>

        <label className="field">
          <span>Poznámka (nepovinné)</span>
          <input
            value={form.note}
            onChange={(event) => setForm({ ...form, note: event.target.value })}
            placeholder="např. nájem"
            maxLength={140}
          />
        </label>

        {error ? <p className="error" role="alert">{error}</p> : null}

        <button type="submit" className="button primary" disabled={busy}>
          {busy ? 'Odesílám…' : 'Odeslat převod'}
        </button>
        <p className="hint">
          Převod se ukládá do databáze jako jedna transakce – buď se provedou obě strany, nebo žádná.
        </p>
      </form>
    </div>
  );
}

export default function App() {
  const [phase, setPhase] = useState('booting');
  const [me, setMe] = useState(null);
  const [transactions, setTransactions] = useState([]);
  const [view, setView] = useState('home');
  const [live, setLive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState(null);
  const [databaseWarning, setDatabaseWarning] = useState(false);
  const toastTimer = useRef(null);

  const account = useMemo(() => me?.accounts?.[0] ?? null, [me]);

  const notify = useCallback((nextToast) => {
    setToast(nextToast);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4500);
  }, []);

  const loadMe = useCallback(async () => {
    try {
      const data = await api('/me');
      setMe(data);
      setPhase('ready');
    } catch (err) {
      if (err.code === 'database_not_configured') {
        setDatabaseWarning(true);
        setPhase('anon');
        return;
      }
      setPhase('anon');
    }
  }, []);

  const loadTransactions = useCallback(async () => {
    if (!account) {
      setTransactions([]);
      return;
    }
    try {
      const data = await api(`/accounts/${account.id}/transactions`);
      setTransactions(data.transactions);
      setMe((current) =>
        current
          ? {
              ...current,
              accounts: current.accounts.map((item) =>
                item.id === data.account.id ? { ...item, ...data.account } : item,
              ),
            }
          : current,
      );
    } catch {
      /* pri odhlaseni ignorujeme */
    }
  }, [account]);

  useEffect(() => {
    loadMe();
  }, [loadMe]);

  useEffect(() => {
    if (phase === 'ready') loadTransactions();
  }, [phase, loadTransactions]);

  // Synchronizace mezi uzivateli: server posila udalost po kazdem prevodu.
  useEffect(() => {
    if (phase !== 'ready') return undefined;
    const source = new EventSource('/api/events');
    source.addEventListener('ready', () => setLive(true));
    source.addEventListener('transfer', () => {
      loadMe();
      loadTransactions();
    });
    source.onerror = () => setLive(false);
    return () => source.close();
  }, [phase, loadMe, loadTransactions]);

  async function refresh() {
    setBusy(true);
    await Promise.all([loadMe(), loadTransactions()]);
    setBusy(false);
  }

  async function logout() {
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch {
      /* ignore */
    }
    setMe(null);
    setTransactions([]);
    setPhase('anon');
    setView('home');
    setLive(false);
  }

  if (phase === 'booting') {
    return (
      <div className="boot">
        <Logo />
        <p className="muted">Načítám váš účet…</p>
      </div>
    );
  }

  if (phase === 'anon') {
    return (
      <>
        <AuthScreen
          databaseWarning={databaseWarning}
          onAuthenticated={async () => {
            await loadMe();
            setView('home');
          }}
        />
        <Toast toast={toast} />
      </>
    );
  }

  return (
    <div className="app-shell">
      {view === 'home' ? (
        <Dashboard
          me={me}
          account={account}
          transactions={transactions}
          live={live}
          busy={busy}
          onTransfer={() => setView('transfer')}
          onRefresh={refresh}
          onLogout={logout}
        />
      ) : (
        <TransferScreen
          me={me}
          account={account}
          onBack={() => setView('home')}
          onNotify={notify}
          onDone={async () => {
            setView('home');
            await refresh();
          }}
        />
      )}
      <Toast toast={toast} />
    </div>
  );
}
