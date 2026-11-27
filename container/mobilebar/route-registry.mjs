import { withAsync } from './http-util.mjs';

const table = new Map();

export function registerRoutes(owner, rows) {
  if (typeof owner !== 'string' || !owner) throw new TypeError('registerRoutes: owner must be a module name');
  for (const row of rows) {
    if (typeof row.handler !== 'function') throw new TypeError(`registerRoutes(${owner}): handler for ${row.path || [...(row.paths || [])].join(',')} is not a function`);
    const paths = row.paths ? [...row.paths] : [row.path];
    const isAsync = row.async === true;
    const pathArg = row.pathArg === true;
    const h = row.handler;
    const call = isAsync
      ? (pathArg ? (req, res, path) => withAsync((rq, rs) => h(rq, rs, path))(req, res) : (req, res) => withAsync(h)(req, res))
      : (pathArg ? (req, res, path) => h(req, res, path) : (req, res) => h(req, res));
    for (const path of paths) {
      if (typeof path !== 'string' || !path.startsWith('/__termtether/')) throw new TypeError(`registerRoutes(${owner}): bad path ${String(path)}`);
      const had = table.get(path);
      if (had && had.owner !== owner) throw new Error(`registerRoutes: ${path} is already served by ${had.owner}, not ${owner}`);
      table.set(path, { owner, name: row.name || h.name, handler: h, async: isAsync, pathArg, call });
    }
  }
}

export function dispatchRoutes(req, res, path) {
  const row = table.get(path);
  if (!row) return false;
  row.call(req, res, path);
  return true;
}

export function routeFor(path) {
  const row = table.get(path);
  return row && { path, owner: row.owner, name: row.name, async: row.async, pathArg: row.pathArg };
}

export function routeTable() {
  return [...table.keys()].sort().map(routeFor);
}
