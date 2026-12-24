import { CONFIG_DIR } from './config.mjs';
import { JSON_HEADERS, json, readJsonBody } from './http-util.mjs';
import { createSnippetStore, mcpSnippetRefusal } from './snippet-store.mjs';
import { registerRoutes } from './route-registry.mjs';
import { isMcpRequest } from './mcp-token.mjs';

const snippetStore = createSnippetStore({ file: `${CONFIG_DIR}/snippets.json` });

export function serveSnippets(req, res) {
  if (req.method === 'POST') return readJsonBody(req, res, (m) => mcpGate(req, res, m) || json(res, snippetStore.apply(m)));
  json(res, { snippets: snippetStore.read() });
}

function mcpGate(req, res, m) {
  if (!isMcpRequest(req)) return false;
  const why = mcpSnippetRefusal(m);
  if (!why) return false;
  res.writeHead(403, { ...JSON_HEADERS });
  res.end(JSON.stringify({ ok: false, code: 'mcp-op', error: why }));
  return true;
}

registerRoutes('snippets-route.mjs', [
  { path: '/__termtether/snippets', handler: serveSnippets },
]);
