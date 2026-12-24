(function () {
  'use strict';
  const G = typeof globalThis !== 'undefined' ? globalThis : window;
  if (G && !G.__ttSettingsIa) {

  const CATEGORIES = [
    { id: 'overview', title: 'Overview', kind: 'overview', icon: 'overview',
      blurb: 'How this TermTether is set up, and anything worth a second look.', summary: '', groups: [
      { id: 'start', title: 'Getting started', items: [
        { id: 'quickStart', kind: 'slot', gate: 'boxSettings', slot: 'quick-start', label: 'Feature highlights',
          desc: 'What this TermTether can do, with a switch or a link for each.' },
      ] },
    ] },
    { id: 'box', title: 'TermTether', icon: 'tt',
      blurb: 'The TermTether server running on this machine: updates, terminal sessions, AI agents and backups.',
      summary: 'Updates, terminal, agents and backups', groups: [
      { id: 'updates', title: 'Updates', desc: 'TermTether keeps itself up to date. You can also check now.', items: [
        { id: 'updates', kind: 'updates', gate: 'updates', label: 'Updates',
          desc: 'Open the updates page. It shows the installed version, and when a newer one is ready.' },
        { id: 'autoUpdate', kind: 'autoUpdate', gate: 'updates', label: 'Install updates automatically',
          desc: 'Updates install while nobody is connected.' },
      ] },
      { id: 'terminal', title: 'Terminal', desc: 'How your terminal sessions behave on this machine.', items: [
        { id: 'tmux', kind: 'tmux', gate: 'boxSettings', wide: true, label: 'Terminal options',
          desc: 'tmux options and the config file on this machine. Changes apply now.' },
        { id: 'links', kind: 'links', label: 'Links on screen',
          desc: 'Links in the terminal, most recent first. Tap one to copy it.' },
      ] },
      { id: 'agents', title: 'AI agents', desc: 'Let coding agents on this machine see and use TermTether.', items: [
        { id: 'boxMcp', kind: 'boxMcp', gate: 'boxMcp', label: 'Agent access',
          desc: 'Agents can read panes and send you notifications.' },
        { id: 'agentHooks', kind: 'agentHooks', gate: 'boxMcp', label: 'Agent hooks',
          desc: 'TermTether\'s hooks in each agent\'s settings tell it when the agent is working or waiting.' },
        { id: 'agents', kind: 'agents', gate: 'agents', label: 'Installed agents',
          desc: 'The audit log of what agents did on this machine.' },
        { id: 'channels', kind: 'channels', gate: 'channels', label: 'Agent channels',
          desc: 'Collaboration channels with other TermTethers, and their transcripts. Read only.' },
      ] },
      { id: 'load', title: 'Machine load', desc: 'Tiny live graphs of CPU, memory, load and network in the toolbar, from a Netdata agent: this machine\'s, or the one at the address you set.', items: [
        { id: 'loadStrip', kind: 'loadStrip', gate: 'loadStrip', label: 'Machine load strip',
          desc: 'On this device. Off by default on a narrow phone. Reads a Netdata agent, on this machine unless you set another address.' },
      ] },
      { id: 'forwards', title: 'HTTP Forwarding', desc: 'Open web apps running on this machine from anywhere, privately.', items: [
        { id: 'forwards', kind: 'forwards', gate: 'forwards', label: 'HTTP Forwarding',
          desc: 'Local ports this machine serves at a private link. For example localhost:3000.' },
      ] },
      { id: 'experimental', title: 'Experimental', desc: 'Features still being tried. Each is off until you turn it on.', items: [
        { id: 'partSettings', kind: 'partSettings', gate: 'partSettings', label: 'Experimental features',
          desc: 'Only on dev builds. Applies to everyone on this TermTether.' },
      ] },
      { id: 'backup', title: 'Backup & restore', desc: 'Move your settings, snippets and HTTP forwards to another TermTether.', items: [
        { id: 'backup', kind: 'backup', gate: 'boxSettings', wide: true, label: 'Export / import',
          desc: 'Download this machine\'s settings, snippets and HTTP forwards, or choose what to bring in from a file.' },
      ] },
      { id: 'machine', title: 'Sessions & sync', desc: 'Stored on this TermTether, the same from every device.', items: [
        { id: 'boxSettings', kind: 'boxSettings', gate: 'boxSettings', label: 'Sessions & sync',
          desc: 'Restore sessions at boot and the shell hook that shows failed commands in Workspaces.' },
        { id: 'boxSync', kind: 'socialLink', gate: 'boxSettings', label: 'Sync trusted people',
          desc: 'On and off are in Social.' },
      ] },
    ] },
    { id: 'account', title: 'Security', icon: 'sec',
      blurb: 'How you know this TermTether is really yours, and how to stop trusting it.',
      summary: 'Fingerprint and sign-out', groups: [
      { id: 'machine', title: 'Is this really my machine?', desc: 'Check you are connected to your own TermTether.', items: [
        { id: 'verify', kind: 'verify', label: 'Check the fingerprint',
          desc: 'Compare these words with the ones on the machine, or reload the pinned page to check.' },
        { id: 'github', kind: 'github', gate: 'collab', label: 'GitHub owner verification',
          desc: 'Lets browsers recognize this machine by a public GitHub gist, instead of asking you to trust its key.' },
      ] },
      { id: 'danger', title: 'Danger zone', danger: true, desc: 'These cannot be undone from here.', items: [
        { id: 'signOutAll', kind: 'signOutAll', gate: 'signOutAll', warn: true, label: 'Sign out everywhere',
          desc: 'Every phone and browser has to sign in again, including this one.' },
        { id: 'forget', kind: 'forget', warn: true, label: 'Forget this TermTether',
          desc: 'Stops trusting the pinned key in this browser. Sign-in stays, and the machine keeps running.' },
      ] },
    ] },
    { id: 'collaboration', title: 'Collaboration', icon: 'people',
      blurb: 'Your shared identity, and the people who can watch or join your terminal.',
      summary: 'Social, guests and read receipts', groups: [
      { id: 'social', title: 'Social', desc: 'One identity shared by your boxes.', items: [
        { id: 'social', kind: 'social', gate: 'collab', label: 'Social',
          desc: 'Links your TermTethers so they share one identity.' },
      ] },
      { id: 'sharing', title: 'Sharing', desc: 'Let other people watch or join your terminal.', items: [
        { id: 'share', kind: 'share', gate: 'share', label: 'People with access',
          desc: 'Guests you have invited, and what they can do.' },
        { id: 'collab', kind: 'socialLink', gate: 'collab', label: 'Collaboration',
          desc: 'On, off and the people you trust are in Social.' },
        { id: 'readReceipts', kind: 'boxKey', key: 'collab.readReceipts', gate: 'collab', label: 'Read receipts',
          desc: 'Collaborators see when you have read their messages. Applies to everyone on this TermTether.' },
        { id: 'guestNote', kind: 'guestNote', gate: 'guest', label: 'Shared access',
          desc: 'You are a guest on this TermTether. The owner manages its settings, sharing and updates.' },
      ] },
    ] },
    { id: 'notify', title: 'Notifications', icon: 'notify',
      blurb: 'Alerts when an agent needs you or a long command finishes.',
      summary: 'Alerts on this device', groups: [
      { id: 'alerts', title: 'Alerts', items: [
        { id: 'notifications', kind: 'notifications', label: 'Notifications',
          desc: 'Push alerts on this phone or browser.' },
      ] },
    ] },
    { id: 'appearance', title: 'Appearance', icon: 'look',
      blurb: 'Colours, text size and the file browser.', summary: 'Theme, text size and files', groups: [
      { id: 'theme', title: 'Theme', items: [
        { id: 'theme', kind: 'theme', label: 'Theme', desc: 'Default, AMOLED or Light. Applies on this device.' },
      ] },
      { id: 'text', title: 'Text', items: [
        { id: 'font', kind: 'font', label: 'Terminal text size', desc: 'Applies on this device only.' },
      ] },
      { id: 'browser', title: 'File browser', items: [
        { id: 'showHidden', kind: 'showHidden', label: 'Show hidden files',
          desc: 'Files whose names start with a dot. This device only.' },
        { id: 'deleteWarn', kind: 'boxKey', key: 'files.deleteWarn', gate: 'boxSettings', label: 'Ask before deleting',
          desc: 'Confirm every delete. Applies to everyone on this TermTether.',
          secure: 'on', why: 'Files are deleted without asking.' },
        { id: 'uploadDir', kind: 'folderKey', key: 'files.uploadDir', gate: 'boxSettings', label: 'Upload folder',
          desc: 'Where files go when you drop, paste, attach or share them.' },
      ] },
    ] },
    { id: 'input', title: 'Typing & voice', icon: 'input',
      blurb: 'Keyboard, shortcuts and talking to your terminal.',
      summary: 'Keyboard, shortcuts and dictation', groups: [
      { id: 'keyboard', title: 'Keyboard', items: [
        { id: 'shortcuts', kind: 'shortcuts', label: 'Menu bar & shortcuts',
          desc: 'Pick and reorder the keys on the bar, and the keyboard shortcuts under them.' },
        { id: 'ctrlV', kind: 'ctrlV', gate: 'notMac', label: 'Ctrl+V pastes',
          desc: 'Paste with Ctrl+V. Ctrl+Shift+V still pastes. Off sends Ctrl+V to the terminal.' },
        { id: 'typeAtCursor', kind: 'ime', gate: 'touch', label: 'Type at the cursor',
          desc: 'On a touch screen, suggestions, swipe and voice type at the cursor.' },
        { id: 'confirmCloses', kind: 'confirmCloses', label: 'Ask before closing a window',
          desc: 'A second press closes a pane or window. On this device only.',
          secure: 'on', why: 'Windows close without asking.' },
      ] },
      { id: 'voice', title: 'Voice & AI', items: [
        { id: 'voice', kind: 'voice', label: 'Voice', desc: 'Dictation and the read-aloud voice on this device. On a plain shell, Talk suggests one command from the pane. Lines that look like a token or password are removed before they are sent.' },
        { id: 'fixModel', kind: 'fixModel', gate: 'aiModel', label: 'Fix-up model',
          desc: 'The AI model that tidies dictated commands and Fix spelling.' },
      ] },
    ] },
    { id: 'privacy', title: 'Privacy & feedback', icon: 'privacy',
      blurb: 'What TermTether shares, and how to tell us what is broken.',
      summary: 'What is shared, and feedback', groups: [
      { id: 'data', title: 'Data sharing', desc: 'Off by default. Nothing from the terminal is sent.', items: [
        { id: 'telemetryToggle', kind: 'telemetryToggle', gate: 'telemetry', label: 'Share anonymous usage data',
          desc: 'An anonymous connection-quality tally. No terminal content, no keystrokes, no IP addresses.',
          secure: 'off', why: 'Anonymous usage data is being shared.' },
        { id: 'telemetry', kind: 'telemetry', gate: 'telemetry', label: 'See exactly what is shared',
          desc: 'The fields this TermTether sends, and their latest values.' },
        { id: 'devBuilds', kind: 'devBuilds', gate: 'telemetry', label: 'Try dev builds',
          desc: 'On a dev build, count hours of active use so a build can be watched before it ships. Hidden everywhere else.',
          secure: 'off', why: 'This machine installs untested dev builds.' },
      ] },
      { id: 'feedback', title: 'Feedback', items: [
        { id: 'feedback', kind: 'feedback', gate: 'feedback', label: 'Send feedback',
          desc: 'Report a bug or suggest something.' },
      ] },
    ] },
  ];

  const SECTION_MOVED = { files: { sectionId: 'appearance', groupId: 'browser', rowId: 'showHidden' } };
  const GROUP_MOVED = {
    'account/social': { sectionId: 'collaboration', groupId: 'social', rowId: 'social' },
    'account/sharing': { sectionId: 'collaboration', groupId: 'sharing', rowId: 'share' },
  };

  function resolveSection(id) {
    const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    const key = String(id == null ? '' : id);
    const m = own(SECTION_MOVED, key) ? SECTION_MOVED[key] : own(GROUP_MOVED, key) ? GROUP_MOVED[key] : null;
    if (m) return { sectionId: m.sectionId, groupId: m.groupId, rowId: m.rowId };
    const at = key.indexOf('/');
    if (at > 0) return { sectionId: key.slice(0, at), groupId: key.slice(at + 1) };
    return { sectionId: id };
  }

  for (let i = 0; i < CATEGORIES.length; i++) {
    const items = [];
    const groups = CATEGORIES[i].groups || [];
    for (let g = 0; g < groups.length; g++) {
      const rows = groups[g].items || [];
      for (let j = 0; j < rows.length; j++) items.push(rows[j]);
    }
    CATEGORIES[i].items = items;
  }

  function allows(item, ctx) {
    const g = item && item.gate;
    ctx = ctx || {};
    if (!g) return true;
    if (g === 'touch') return !!ctx.touch;
    if (g === 'notMac') return !ctx.mac;
    if (g === 'guest') return ctx.owner !== true;
    if (typeof ctx.own === 'function') return !!ctx.own(g);
    return false;
  }

  function shows(item, ctx) {
    ctx = ctx || {};
    if (!item) return false;
    if (item.kind === 'slot' && (item.slot !== 'quick-start' || !(ctx.qs && ctx.qs.enabled))) return false;
    if (item.kind === 'partSettings' && !partSettings(ctx.parts).length) return false;
    if (item.kind === 'notifications') {
      if (typeof ctx.own === 'function' && ctx.own('notifs')) return true;
      return !!ctx.mayNotify;
    }
    return allows(item, ctx);
  }

  function partSettings(parts) {
    const out = [];
    const list = Array.isArray(parts) ? parts : [];
    for (let i = 0; i < list.length; i++) {
      const rows = (list[i] && Array.isArray(list[i].settings)) ? list[i].settings : [];
      for (let j = 0; j < rows.length; j++) {
        const r = rows[j];
        if (r && typeof r.key === 'string' && r.key && typeof r.label === 'string' && r.label) out.push({ key: r.key, label: r.label, help: typeof r.help === 'string' ? r.help : '' });
      }
    }
    return out;
  }

  function reviewIssues(cats, values) {
    const out = [];
    values = values || {};
    const list = cats || [];
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (!c || c.id === 'overview' || c.kind === 'overview' || c.overview) continue;
      const items = c.items || [];
      for (let j = 0; j < items.length; j++) {
        const it = items[j];
        if (!it || (it.secure !== 'on' && it.secure !== 'off')) continue;
        if (!Object.prototype.hasOwnProperty.call(values, it.id) || values[it.id] == null) continue;
        const on = !!values[it.id];
        const bad = it.secure === 'on' ? !on : on;
        if (!bad) continue;
        out.push({ id: it.id, sectionId: c.id, label: it.label || '', why: it.why || '' });
      }
    }
    return out;
  }

  function searchRows(cats, query) {
    const q = String(query == null ? '' : query).trim().toLowerCase();
    if (!q) return [];
    const out = [];
    const list = cats || [];
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (!c) continue;
      const groups = c.groups && c.groups.length ? c.groups : [{ title: '', items: c.items || [] }];
      for (let g = 0; g < groups.length; g++) {
        const group = groups[g];
        const gHit = String(group.title || '').toLowerCase().indexOf(q) >= 0;
        const items = group.items || [];
        for (let j = 0; j < items.length; j++) {
          const it = items[j];
          if (!it) continue;
          const label = it.label || '';
          const desc = it.desc || '';
          if (!gHit && label.toLowerCase().indexOf(q) < 0 && desc.toLowerCase().indexOf(q) < 0) continue;
          out.push({
            id: it.id, sectionId: c.id, sectionTitle: c.title || '',
            label: label, desc: desc, groupTitle: group.title || '',
          });
        }
      }
    }
    return out;
  }

  function catalog(ctx) {
    const out = [];
    for (let i = 0; i < CATEGORIES.length; i++) {
      const c = CATEGORIES[i];
      if (c.kind === 'slot') continue;
      const ov = c.kind === 'overview';
      const groups = [];
      const items = [];
      const src = c.groups || [];
      for (let g = 0; g < src.length; g++) {
        const group = src[g];
        const vis = [];
        const rows = group.items || [];
        for (let j = 0; j < rows.length; j++) if (shows(rows[j], ctx)) vis.push(rows[j]);
        if (!vis.length) continue;
        groups.push({ id: group.id, title: group.title, desc: group.desc || '', danger: !!group.danger, items: vis });
        for (let j = 0; j < vis.length; j++) items.push(vis[j]);
      }
      if (ov) {
        out.push({
          id: c.id, title: c.title, blurb: c.blurb || '', summary: c.summary || '', icon: c.icon || '',
          kind: 'overview', overview: true, groups: groups, items: items,
        });
        continue;
      }
      if (!items.length) continue;
      out.push({
        id: c.id, title: c.title, blurb: c.blurb || '', summary: c.summary || '', icon: c.icon || '',
        groups: groups, items: items,
      });
    }
    return out;
  }

    G.__ttSettingsIa = {
      CATEGORIES: CATEGORIES, allows: allows, shows: shows, catalog: catalog, partSettings: partSettings,
      reviewIssues: reviewIssues, searchRows: searchRows,
      SECTION_MOVED: SECTION_MOVED, GROUP_MOVED: GROUP_MOVED, resolveSection: resolveSection,
    };
  }
  const api = G && G.__ttSettingsIa;
  if (api && typeof window !== 'undefined' && window.__ttSettingsIa !== api) window.__ttSettingsIa = api;
})();
