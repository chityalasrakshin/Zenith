import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { openBank, seed, tables } from '../bank.js';
import { classify, mask } from '../masking.js';
import { createGateway, makeCredentials, openAudit } from '../service.js';

test('sample evidence, unknown columns and safe partials', () => {
  const detect = value => classify({ name: 'payload', type: 'text' }, [null, value]);
  assert.equal(detect('4111-1111-1111-1111').kind, 'card');
  assert.equal(detect('4111-1111-1111-1112').tag, 'REVIEW');
  assert.equal(detect('Contact x@example.invalid').tag, 'PII_HIGH');
  assert.equal(detect('GB82WEST12345698765432').tag, 'FINANCIAL_CONFIDENTIAL');
  assert.equal(mask('123', 'partial', { kind: 'identifier' }), '[REDACTED]');
  assert.equal(mask(null, 'hash', { kind: 'identity' }), null);
});

for (const engine of ['sqlite', 'postgres']) test(engine + ' bank and authenticated gateway', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'zenith-'));
  const writer = await openBank(engine, dir);
  try {
    await seed(writer);
    assert.equal(Number((await writer.rows('SELECT COUNT(*) AS n FROM transactions'))[0].n), 100000);
  } finally { await writer.close(); }
  const db = await openBank(engine, dir, true);
  const audit = openAudit(dir);
  const { tokens, config } = makeCredentials();
  const server = createGateway(db, audit, config);
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    audit.close();
    await db.close();
    await rm(dir, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const get = async (path, role) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + path, {
      headers: { Authorization: 'Bearer ' + (tokens[role] ?? 'invalid') }
    });
    return { status: response.status, body: await response.json() };
  };
  const cat = (await get('/catalog', 'auditor')).body;
  assert.deepEqual(Object.keys(cat), Object.keys(tables));
  assert.equal(cat.customers.find(x => x.name === 'email').tag, 'PII_HIGH');
  assert.equal(cat.accounts.find(x => x.name === 'balance_cents').tag, 'FINANCIAL_CONFIDENTIAL');
  const path = '/rows/cards?limit=1';
  const card = async role => (await get(path, role)).body[0].card_number;
  assert.equal(await card('support'), '4111-XXXX-XXXX-1111');
  assert.equal(await card('auditor'), '[REDACTED]');
  const hash = await card('analyst');
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.equal(await card('analyst'), hash);
  assert.equal((await get('/rows/transactions?offset=99999', 'analyst')).body[0].id, 100000);
  assert.equal((await get('/rows/accounts?limit=1', 'support')).body[0].balance_cents, '[REDACTED]');
  assert.equal((await get(path)).status, 401);
  assert.equal((await get('/audit', 'support')).status, 403);
  assert.equal((await get('/rows/config', 'analyst')).status, 404);
  assert.equal((await get('/rows/cards?limit=1000', 'support')).status, 400);
  const events = (await get('/audit', 'auditor')).body;
  assert.ok(events.some(e => e.outcome === 'denied' && e.role === 'anonymous'));
  assert.ok(events.some(e => e.role === 'support' && JSON.parse(e.details)?.methods?.card_number === 'partial'));
  assert.ok(!JSON.stringify(events).includes('4111111111111111'));
  assert.equal((await db.rows('SELECT card_number FROM cards WHERE id=1'))[0].card_number, '4111111111111111');
  await assert.rejects(db.exec("UPDATE cards SET card_status='changed'"));
});
