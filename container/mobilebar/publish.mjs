import { execFile } from 'node:child_process';
import { boxIdentity, recordGist } from './identity.mjs';

const GIST_FILENAME = 'data.json';

function gh(args, input) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    if (process.env.TT_GH_TOKEN) env.GH_TOKEN = process.env.TT_GH_TOKEN;
    const child = execFile('gh', args, { env, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      if (err) { err.stderr = String(stderr || ''); return reject(err); }
      resolve(String(stdout || ''));
    });
    if (input != null) { child.stdin.end(input); }
  });
}

function gistContent(id) {
  return JSON.stringify({ k: id.pubJwk, fp: id.fp });
}

export function gistRequestBody(id) {
  return {
    description: '',
    public: true,
    files: { [GIST_FILENAME]: { content: gistContent(id) } },
  };
}

async function publishWithToken({ token, api, id, record, create }) {
  if (!api || typeof api.gistCreate !== 'function' || typeof api.gistUpdate !== 'function') {
    throw new Error('gist publish needs an API client');
  }
  const body = gistRequestBody(id);
  const gistId = !create && id.gist && id.gist.id ? String(id.gist.id) : '';
  const r = gistId ? await api.gistUpdate(token, gistId, body) : await api.gistCreate(token, body);
  if (!r || r.kind !== 'ok' || !r.body || !r.body.id) {
    const st = r && r.status ? ' ' + r.status : '';
    throw new Error(`github did not return a gist id (${r && r.kind}${st})`);
  }
  const newId = String(r.body.id);
  record(newId);
  return { id: newId, action: gistId ? 'updated' : 'created' };
}

export async function publishIdentityGist({ dryRun = false, token = '', api = null, loadIdentity = boxIdentity, record = recordGist, create = false, spawn = gh } = {}) {
  const id = loadIdentity();
  if (!id) throw new Error('box identity unavailable — cannot publish');
  const body = JSON.stringify(gistRequestBody(id));
  if (dryRun) return { id: id.gist && id.gist.id, action: id.gist ? 'would-update' : 'would-create', preview: gistContent(id) };
  if (token) return publishWithToken({ token, api, id, record, create });

  let gistId = id.gist && id.gist.id;
  let out;
  if (gistId) {
    out = await spawn(['api', '-X', 'PATCH', `/gists/${gistId}`, '--input', '-'], body);
  } else {
    out = await spawn(['api', '-X', 'POST', '/gists', '--input', '-'], body);
  }
  const parsed = JSON.parse(out);
  gistId = parsed.id;
  if (!gistId) throw new Error('gh did not return a gist id');
  record(gistId);
  return { id: gistId, action: id.gist ? 'updated' : 'created' };
}

if (process.argv[1] && process.argv[1].endsWith('publish.mjs')) {
  const dryRun = process.argv.includes('--dry-run');
  publishIdentityGist({ dryRun })
    .then((r) => { console.log(`[termtether/publish] ${r.action} gist ${r.id || ''}`.trim()); if (r.preview) console.log(r.preview); })
    .catch((e) => { console.error('[termtether/publish] failed:', e.message, e.stderr || ''); process.exit(1); });
}
