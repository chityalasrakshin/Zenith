# Zenith

Zenith is a local smart data masking system for a fictional bank. A token-authenticated gateway classifies columns and applies role-specific transformations as it reads query results. The CLI lets you run the same query under different roles and inspect the audit trail.

## Run the demo

Use Node.js 22.13 or later. In PowerShell, run the following from the project directory.

```powershell
npm.cmd ci
node cli.js init sqlite
node cli.js serve sqlite
```

Open a second PowerShell terminal in the same directory. The operator can use the generated demo credentials to switch roles.

```powershell
$roles = Get-Content .zenith/sqlite/tokens.json -Raw | ConvertFrom-Json
$env:ZENITH_TOKEN = $roles.support
node cli.js query cards 1

$env:ZENITH_TOKEN = $roles.analyst
node cli.js query cards 1
node cli.js catalog

$env:ZENITH_TOKEN = $roles.auditor
node cli.js query cards 1
node cli.js audit 10
```

The first card number appears as `4111-XXXX-XXXX-1111` for support, a stable 64-character HMAC for the analyst, and `[REDACTED]` for the auditor. The catalog includes each column's SQL type, sensitivity tag, detected kind, and evidence source.

To repeat with PostgreSQL, stop the server with Ctrl+C, then run `node cli.js init postgres` and `node cli.js serve postgres`. Load the tokens from `.zenith/postgres/tokens.json` in the second terminal. Each backend has its own data, credentials, HMAC key, and audit history. Initialization creates a new dataset and refuses to overwrite an initialized one. Set `ZENITH_HOME` to select another data directory or `ZENITH_PORT` to change the port for both client and server.

## Dataset and classification

The generator creates branches, customers, KYC records, accounts, cards, beneficiaries, loans, support tickets, and 100,000 transactions. Foreign keys link the nine tables. All records are synthetic. SQLite uses Node's built-in driver and PostgreSQL runs locally through PGlite. [SQLite driver](https://nodejs.org/api/sqlite.html) · [PGlite API](https://pglite.dev/docs/api)

The classifier checks normalized column names and up to 64 rows ordered by primary key. At query time it also inspects the requested page, so a recognizable sensitive value outside the initial sample can raise the classification for the entire returned column. Rules detect email, international phone and US SSN patterns, IBAN-shaped strings, and card-shaped numbers with a valid Luhn checksum. Schema rules cover names, dates of birth, document identifiers, free-text ticket bodies, balances, and amounts.

| Field category | Tag | Support | Analyst | Auditor |
| --- | --- | --- | --- | --- |
| Names, contact details, KYC documents, ticket text | PII_HIGH | Redact | HMAC | Redact |
| Card numbers | PII_HIGH | Partial | HMAC | Redact |
| Account and routing numbers | FINANCIAL_CONFIDENTIAL | Partial | HMAC | Redact |
| Amounts, principal, balances | FINANCIAL_CONFIDENTIAL | Redact | Show | Redact |
| Recognized operational fields and synthetic row keys | PUBLIC | Show | Show | Show |
| Unrecognized columns without a detected pattern | REVIEW | Redact | Redact | Redact |

Nulls remain null. Hashes use HMAC-SHA-256 with a random per-installation key and a field-kind prefix. Equal values of the same kind can be linked within an installation. The public-field rules assume the supplied fictional schema, where row keys are synthetic integers. A new schema needs policy review for its identifiers and permitted operational fields.

## Query and audit interface

The CLI calls a loopback HTTP service. Each request requires an `Authorization: Bearer <token>` header. The gateway opens the bank read-only and builds bounded queries against the nine allowlisted tables.

| Request | Result |
| --- | --- |
| `GET /rows/<table>?limit=5&offset=0` | Masked rows in primary-key order |
| `GET /catalog` | Column tags and detection evidence for all tables |
| `GET /audit?limit=20&offset=0` | Recent events, newest first, for auditors |

Page limits range from 1 to 100. A separate SQLite audit database records the time, authenticated demo role, operation, resource, outcome, and per-column masking actions for successful row requests. Denials and failed queries are logged. Each request opens an event before reading data and records the outcome before releasing results. An interrupted event can remain marked `started`. The log excludes tokens and row values.

The operator owns the local files. Give a client only its assigned token and restrict filesystem access to the data directory to the service account. The demo provisions one identity per role, so the audit log attributes requests at role granularity. A user with direct access to the database files can bypass the gateway.

## Verification

```powershell
npm.cmd test
```

The suite generates fresh databases on both engines, checks transaction counts, exercises authenticated HTTP queries and role switching, inspects the audit trail, and verifies read-only enforcement and source-value preservation.
