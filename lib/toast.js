// A Windows alert that also works when no monitor page is open. Pressing it opens the page.
import { spawn } from 'node:child_process';

// The words are passed beside the script and never become part of it.
const SCRIPT = `$ErrorActionPreference='Stop'
[void][Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom,ContentType=WindowsRuntime]
$e={param($s)[Security.SecurityElement]::Escape($s)}
$x=New-Object Windows.Data.Xml.Dom.XmlDocument
$x.LoadXml("<toast activationType='protocol' launch='$(& $e $env:CM_LINK)' duration='long'><visual><binding template='ToastGeneric'><text>$(& $e $env:CM_TITLE)</text><text>$(& $e $env:CM_TEXT)</text><text placement='attribution'>Claude Monitor</text></binding></visual></toast>")
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($x))`;

/** link is shown to Windows, so it must never hold the private key. */
export function toast(title, text, link) {
  if (process.platform !== 'win32') return Promise.resolve(false);
  return new Promise((done) => {
    let err = '';
    const c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], timeout: 20_000, env: { ...process.env, CM_TITLE: title, CM_TEXT: text, CM_LINK: link } });
    c.stderr.on('data', (d) => { err += d; });
    c.on('error', (e) => { console.error('The Windows alert did not work:', e.message); done(false); });
    c.on('close', (code) => { if (code) console.error('The Windows alert did not work:', err.slice(0, 300)); done(code === 0); });
  });
}
