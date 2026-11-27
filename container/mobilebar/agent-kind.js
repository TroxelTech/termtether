(function () {
  'use strict';
  var hits = [
    ['openclaw', 'openclaw'], ['clawdbot', 'openclaw'], ['moltbot', 'openclaw'],
    ['cursor-agent', 'cursor'], ['opencode', 'opencode'], ['copilot', 'copilot'],
    ['gemini', 'gemini'], ['hermes', 'hermes'], ['claude', 'claude'], ['codex', 'codex'],
    ['goose', 'goose'], ['cursor', 'cursor'], ['grok', 'grok'],
    ['aider', 'agent'], ['node', 'agent'],
  ];
  function agentKind(c) {
    var s = String(c || '').toLowerCase();
    var base = s.split(/[/\\]/).pop();
    var i;
    for (i = 0; i < hits.length; i++) if (base.indexOf(hits[i][0]) >= 0) return hits[i][1];
    for (i = 0; i < hits.length; i++) if (s.indexOf(hits[i][0]) >= 0) return hits[i][1];
    return '';
  }
  var g = typeof globalThis === 'undefined' ? {} : globalThis;
  g.__ttAgentKind = agentKind;
  g.__ttAgentHits = hits;
  if (typeof window !== 'undefined') {
    window.__ttAgentKind = agentKind;
    window.__ttAgentHits = hits;
  }
})();
