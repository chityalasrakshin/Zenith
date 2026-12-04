import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

export const tables = {
  branches: 'id INTEGER PRIMARY KEY, branch_code TEXT, city TEXT',
  customers: 'id INTEGER PRIMARY KEY, full_name TEXT, email TEXT, phone TEXT, birth_date TEXT',
  kyc: 'id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id), document_number TEXT, verification_status TEXT',
  accounts: 'id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id), branch_id INTEGER REFERENCES branches(id), account_number TEXT, balance_cents INTEGER',
  cards: 'id INTEGER PRIMARY KEY, account_id INTEGER REFERENCES accounts(id), card_number TEXT, card_status TEXT',
  beneficiaries: 'id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id), beneficiary_name TEXT, routing_number TEXT',
  loans: 'id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id), principal_cents INTEGER',
  support_tickets: 'id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id), ticket_body TEXT, status TEXT',
  transactions: 'id INTEGER PRIMARY KEY, account_id INTEGER REFERENCES accounts(id), amount_cents INTEGER, posted_on TEXT'
};

export async function openBank(engine, dir, readOnly = false) {
  if (engine === 'sqlite') {
    const db = new DatabaseSync(join(dir, 'bank.sqlite'), { readOnly });
    return {
      rows: async sql => db.prepare(sql).all(),
      exec: async sql => db.exec(sql),
      columns: async table => db.prepare('SELECT name, type FROM pragma_table_info(?)').all(table),
      close: () => db.close()
    };
  }
  if (engine !== 'postgres') throw Error('Choose sqlite or postgres');
  const db = await PGlite.create(join(dir, 'postgres'));
  if (readOnly) await db.exec('SET default_transaction_read_only = on');
  return {
    rows: async sql => (await db.query(sql)).rows,
    exec: sql => db.exec(sql),
    columns: async table => (await db.query(
      "SELECT column_name AS name, data_type AS type FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position", [table]
    )).rows,
    close: () => db.close()
  };
}

export async function seed(db) {
  const expressions = {
    branches: "'BR-' || n, 'Demo City ' || n",
    customers: "'Customer ' || n, 'person' || n || '@example.invalid', '+1202555' || CAST(1000+n AS TEXT), '1985-07-12'",
    kyc: "n, 'TEST-DOC-' || n, 'verified'",
    accounts: "n, 1+(n%8), 'ACCT-000000' || n, 150000+n*73",
    cards: "n, '4111111111111111', 'active'",
    beneficiaries: "n, 'Beneficiary ' || n, 'TEST-ROUTE-' || n",
    loans: 'n, 500000+n*110',
    support_tickets: "n, 'Contact person' || n || '@example.invalid about transfer', 'open'",
    transactions: "1+((n-1)%200), 100+((n*37)%250000), '2025-03-01'"
  };
  await db.exec('BEGIN');
  try {
    for (const [name, schema] of Object.entries(tables)) {
      const count = name === 'branches' ? 8 : name === 'transactions' ? 100000 : 200;
      await db.exec(`CREATE TABLE ${name} (${schema});
        WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n < ${count})
        INSERT INTO ${name} SELECT n, ${expressions[name]} FROM seq`);
    }
    await db.exec('COMMIT');
  } catch (error) {
    await db.exec('ROLLBACK');
    throw error;
  }
}
