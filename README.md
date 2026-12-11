# EMYRATY BANK

Bankovní aplikace s **trvalým cloudovým úložištěm** v PostgreSQL. Všechny zákaznické účty,
zákaznická ID, zůstatky a transakce jsou uložené v databázi, takže přežijí zavření aplikace,
restart telefonu i restart serveru.

## Co je hotové

- **Trvalá databáze** – PostgreSQL (Supabase / libovolný `DATABASE_URL`). Tabulky `customers`,
  `accounts`, `sessions`, `transfers`, `transactions`; schéma se zakládá samo při startu.
- **Zákaznické ID** – generované ve formátu `2026-000123`, číslo účtu `000123-1234567890/0100`.
- **PIN jako ověřovací údaj** – ukládá se pouze `scrypt` hash se solí
  (`scrypt$N$r$p$salt$hash`). Otevřený PIN se nikde neukládá ani nevrací z API.
- **Izolace zákazníků** – každý dotaz je vázaný na `customer_id` z přihlášené relace.
  Cizí účet se chová jako neexistující (404), takže nelze číst historii ani posílat peníze.
- **Převody** – jedna databázová transakce (`BEGIN … COMMIT`) se zámkem `SELECT … FOR UPDATE`
  na zdrojovém účtu, debet + kredit + záznam v `transfers` a dvě transakce. Bez dostatku
  prostředků se nic neuloží (atomický rollback).
- **Synchronizace mezi uživateli** – Server-Sent Events (`/api/events`) posílají událost
  `transfer` oběma stranám; příjemce vidí peníze i historiii bez obnovení stránky.
- **Relace** – náhodný token v `httpOnly` cookie, v databázi je uložen jen jeho SHA-256 hash,
  platnost 7 dní, zamykání po 5 chybných PINech.

## Spuštění

```bash
npm install
DATABASE_URL="postgresql://..." npm start   # http://localhost:3000
```

Pro vývoj bez cloudu lze použít lokální PostgreSQL ve WASM (data v adresáři, mimo produkci):

```bash
PGLITE_PATH=.data/pglite npm start
```

`npm run dev` spustí server, `npm run build` sestaví frontend do `dist/` (server ho servíruje).

## Testy

```bash
npm test
```

Testy běží nad skutečným PostgreSQL enginem (PGlite) a ověřují: PIN uložený jen jako hash,
přihlášení správným/špatným PINem, izolaci dat mezi dvěma zákazníky, atomitu převodu,
souběžné převody bez ztráty peněz, SSE synchronizaci a **trvalost dat po restartu aplikace**
(stejný datový adresář, nový proces).

## Konfigurace

| Proměnná | Význam |
| --- | --- |
| `DATABASE_URL` | Připojení k trvalé cloudové databázi (Supabase session pooler, port 5432). |
| `PORT` | Port, na kterém aplikace poslouchá (hosting nastavuje sám). |
| `PGLITE_PATH` | Jen lokální vývoj: adresář pro PGlite, když `DATABASE_URL` chybí. |

Bez `DATABASE_URL` aplikace naběhne, ale uložení účtů a převodů není možné – API vrací
`503 database_not_configured` a UI to zobrazí. Pro provoz je databáze povinná.
