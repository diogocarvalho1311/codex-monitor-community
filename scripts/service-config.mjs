/** Produce portable startup files without writing or loading OS services. */
export function startupConfiguration(platform, executable, root) {
  const marker = 'CodexMonitor managed user startup';
  if (platform === 'darwin') {
    const xml = (value) =>
      value
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;');
    return `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><!-- ${marker}. RunAtLoad starts at login; KeepAlive restarts this collector; throttle is 30 seconds. --> <key>Label</key><string>org.codex-monitor.collector</string><key>ProgramArguments</key><array><string>${xml(executable)}</string><string>--env-file-if-exists=.env</string><string>${xml(root.replace(/\/$/, '') + '/apps/server/dist/index.js')}</string></array><key>WorkingDirectory</key><string>${xml(root)}</string><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>30</integer><key>Umask</key><integer>63</integer><key>StandardOutPath</key><string>/dev/null</string><key>StandardErrorPath</key><string>/dev/null</string></dict></plist>`;
  }
  if (platform === 'win32') {
    const batch = (value) => {
      if (/[\r\n"]/.test(value))
        throw new Error('Caminho não suportado pelo inicializador Windows.');
      return value.replaceAll('%', '%%');
    };
    return `@echo off\r\nrem ${marker}\r\nsetlocal DisableDelayedExpansion\r\nstart "Codex Monitor" /min "${batch(executable)}" "${batch(root.replace(/[\\/]$/, '') + '\\scripts\\supervise.mjs')}"\r\n`;
  }
  throw new Error('Unsupported startup platform');
}
