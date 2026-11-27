import { defaultHttpPort, unitNames } from './box-mcp-path.mjs';

export function systemdUnit(product) {
  const names = unitNames(product);
  const port = defaultHttpPort(product);
  if (port == null) throw new Error(`no default HTTP port for ${product}`);
  return `[Unit]
Description=TermTether box MCP daemon (${product}, loopback :${port})
After=${names.proxyUnit}

[Service]
Type=simple
Environment=TT_BOX_MCP_BIND=127.0.0.1
Environment=TT_BOX_MCP_PORT=${port}
ExecStart=%h/.local/bin/${names.cli} box-mcp --daemon
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
`;
}

export function launchdPlist(product, { sessionType = '' } = {}) {
  const names = unitNames(product);
  const port = defaultHttpPort(product);
  if (port == null) throw new Error(`no default HTTP port for ${product}`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${names.launchd}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>-c</string>
    <string>exec "$HOME/.local/bin/${names.cli}" box-mcp --daemon</string>
  </array>
${sessionType ? `  <key>LimitLoadToSessionType</key>\n  <string>${sessionType}</string>\n` : ''}  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>EnvironmentVariables</key>
  <dict>
    <key>TT_BOX_MCP_BIND</key>
    <string>127.0.0.1</string>
    <key>TT_BOX_MCP_PORT</key>
    <string>${port}</string>
  </dict>
</dict>
</plist>
`;
}

export const UNIT_FILES = Object.freeze([
  ['termtether', 'systemd'],
  ['termtether-dev', 'systemd'],
  ['termtether', 'launchd'],
  ['termtether-dev', 'launchd'],
]);

export function unitFileName(product, kind) {
  const names = unitNames(product);
  return kind === 'systemd' ? names.systemd : `${names.launchd}.plist`;
}

export function unitFileBody(product, kind) {
  return kind === 'systemd' ? systemdUnit(product) : launchdPlist(product);
}
