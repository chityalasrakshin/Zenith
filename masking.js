import { createHmac } from 'node:crypto';

const high = 'PII_HIGH';
const financial = 'FINANCIAL_CONFIDENTIAL';
const rules = [
  [high, 'card', /^(card_number|pan|credit_card_number)$/],
  [high, 'identity', /(^|_)(name|email|phone|address|ssn|passport|dob|birth_date|date_of_birth|document_number|national_id|tax_id|ticket_body)($|_)/],
  [financial, 'identifier', /(^|_)(account_number|iban|routing_number)($|_)/],
  [financial, 'money', /(^|_)(balance|amount|principal|salary|income|fee)($|_)/]
];

function sampleKind(value) {
  if (typeof value !== 'string') return;
  if (/^[\d -]+$/.test(value)) {
    const digits = value.replace(/[ -]/g, '');
    if (/^\d{13,19}$/.test(digits)) {
      const sum = [...digits].reverse().reduce((total, ch, i) => {
        const n = Number(ch) * (i % 2 ? 2 : 1);
        return total + (n > 9 ? n - 9 : n);
      }, 0);
      if (sum % 10 === 0) return 'card';
    }
  }
  if (/[^\s@]+@[^\s@]+\.[^\s@]+|\b\d{3}-\d{2}-\d{4}\b|\+\d{9,15}\b/.test(value)) return 'identity';
  if (/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(value)) return 'identifier';
}

export function classify({ name, type }, values) {
  const rule = rules.find(([, , pattern]) => pattern.test(name.toLowerCase()));
  const kinds = new Set(values.map(sampleKind));
  let tag, kind, evidence;
  if (rule && rule[0] === high) {
    [tag, kind] = rule;
    evidence = 'column name';
  } else if (kinds.has('identity') || kinds.has('card') || kinds.has('identifier')) {
    kind = kinds.has('identity') ? 'identity' : kinds.has('card') ? 'card' : 'identifier';
    tag = kind === 'identifier' ? financial : high;
    evidence = 'sample pattern';
  } else if (rule) {
    [tag, kind] = rule;
    evidence = 'column name';
  } else if (/^(id|customer_id|branch_id|account_id|branch_code|city|verification_status|card_status|status|posted_on)$/.test(name)) {
    [tag, kind, evidence] = ['PUBLIC', 'public', 'recognized operational field'];
  } else {
    [tag, kind, evidence] = ['REVIEW', 'unknown', 'unrecognized column'];
  }
  return { name, type, tag, kind, evidence };
}

export function action(role, field) {
  if (field.kind === 'public') return 'show';
  if (field.kind === 'unknown') return 'redact';
  if (role === 'analyst') return field.kind === 'money' ? 'show' : 'hash';
  if (role === 'support' && ['identifier', 'card'].includes(field.kind)) return 'partial';
  return 'redact';
}

export function mask(value, method, field, key) {
  if (value == null || method === 'show') return value;
  if (method === 'hash') return createHmac('sha256', key).update(field.kind + '\0' + value).digest('hex');
  if (method === 'partial') {
    const digits = String(value).replace(/[ -]/g, '');
    if (field.kind === 'card' && /^\d{16}$/.test(digits)) return digits.slice(0, 4) + '-XXXX-XXXX-' + digits.slice(-4);
    if (String(value).length > 6) return '****' + String(value).slice(-4);
  }
  return '[REDACTED]';
}
