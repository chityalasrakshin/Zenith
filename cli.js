import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { openBank, seed } from './bank.js';
import { createGateway, makeCredentials, openAudit } from './service.js';

const usage = [
  'node cli.js init <sqlite|postgres>',
  'node cli.js serve <sqlite|postgres>',
  'node cli.js query <table> [limit] [offset]',
  'node cli.js catalog',
  'node cli.js audit [limit] [offset]',
  'Clients read ZENITH_TOKEN. ZENITH_PORT defaults to 7070.'
].join('\n');

async function main([command, target, limit, offset]) {
  if (!command || command === '--help') return console.log(usage);
  const port = Number(process.env.ZENITH_PORT ?? 7070);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid ZENITH_PORT');
  if (command === 'init' || command === 'serve') {
    if (!['sqlite', 'postgres'].includes(target)) throw Error(usage);
    const root = resolve(process.env.ZENITH_HOME ?? '.zenith');
    const dir = join(root, target);
    if (command === 'init') {
      await mkdir(root, { recursive: true, mode: 0o700 });
      const staging = await mkdtemp(join(root, target + '-'));
      try {
        const bank = await openBank(target, staging);
        try { await seed(bank); } finally { await bank.close(); }
        openAudit(staging).close();
        const { tokens, config } = makeCredentials();
        for (const [name, obj] of Object.entries({ tokens, config })) {
          await writeFile(join(staging, name + '.json'), JSON.stringify(obj), { mode: 0o600 });
        }
        await rename(staging, dir);
      } finally { await rm(staging, { recursive: true, force: true }); }
      return console.log('Initialized ' + target + '. Operator demo credentials: ' + join(dir, 'tokens.json'));
    }
    const config = JSON.parse(await readFile(join(dir, 'config.json'), 'utf8'));
    const bank = await openBank(target, dir, true);
    const audit = openAudit(dir);
    const server = createGateway(bank, audit, config);
    const close = () => server.close(async () => { audit.close(); await bank.close(); });
    process.once('SIGINT', close);
    process.once('SIGTERM', close);
    server.listen(port, '127.0.0.1', () => console.log('Serving ' + target + ' on http://127.0.0.1:' + port));
    return;
  }
  const routes = { query: 'rows/' + encodeURIComponent(target ?? ''), catalog: 'catalog', audit: 'audit' };
  if (!Object.hasOwn(routes, command)) throw Error(usage);
  const token = process.env.ZENITH_TOKEN;
  if (!token) throw Error('Set ZENITH_TOKEN to your assigned bearer token');
  const url = new URL('http://127.0.0.1:' + port + '/' + routes[command]);
  if (command === 'audit') { offset = limit; limit = target; }
  if (limit !== undefined) url.searchParams.set('limit', limit);
  if (offset !== undefined) url.searchParams.set('offset', offset);
  const response = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
  const body = await response.json();
  if (!response.ok) throw Error(response.status + ' ' + body.error);
  console.log(JSON.stringify(body, null, 2));
}

main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
