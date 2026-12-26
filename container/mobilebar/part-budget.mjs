import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const METRICS = ['raw', 'gzip', 'brotli'];
export const PART_BUDGET_FILE = 'budget.json';
const PART_FILE = /^[a-z0-9][a-z0-9-]*\.js$/;
const PART_DIR = /^[a-z][a-z0-9-]{0,31}$/;

export function parsePartBudget(part, input) {
  const where = `${part}/${PART_BUDGET_FILE}`;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error(`${where}: expected an object`);
  return Object.keys(input).sort().map((file) => {
    if (!PART_FILE.test(file)) throw new Error(`${where}: ${file} is not a page file name`);
    const row = input[file];
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`${where}: ${file} must be an object`);
    for (const k of Object.keys(row)) if (!METRICS.includes(k)) throw new Error(`${where}: ${file}.${k} is not a field`);
    const out = { part, file };
    for (const m of METRICS) {
      if (!Number.isInteger(row[m]) || row[m] < 0) throw new Error(`${where}: ${file}.${m} must be an integer >= 0`);
      out[m] = row[m];
    }
    return out;
  });
}

export function loadPartBudgets(dir) {
  let names;
  try {
    names = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && PART_DIR.test(d.name)).map((d) => d.name).sort();
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const out = [];
  for (const name of names) {
    let text;
    try {
      text = readFileSync(join(dir, name, PART_BUDGET_FILE), 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      throw err;
    }
    out.push(...parsePartBudget(name, JSON.parse(text)));
  }
  return out;
}

export function partBudgetFailures(rows, measured) {
  const got = new Map(measured.map((m) => [`${m.part}/${m.file}`, m]));
  const fails = [];
  for (const row of rows) {
    const id = `${row.part}/${row.file}`;
    const m = got.get(id);
    if (!m) { fails.push(`${id} has a budget line but was not measured`); continue; }
    for (const metric of METRICS) if (m[metric] > row[metric]) fails.push(`${id} ${metric} ${m[metric]} B over its part's line ${row[metric]} B`);
  }
  return fails;
}
