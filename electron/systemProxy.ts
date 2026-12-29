import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

const REG_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const BYPASS_LIST =
  'localhost;127.*;10.*;172.16.*;172.17.*;172.18.*;172.19.*;172.20.*;172.21.*;172.22.*;172.23.*;172.24.*;172.25.*;172.26.*;172.27.*;172.28.*;172.29.*;172.30.*;172.31.*;192.168.*;<local>';

async function notifyWinInetRefresh(): Promise<void> {
  if (process.platform !== 'win32') return;
  const script = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class WinInetHelper {
  [DllImport("wininet.dll", SetLastError = true)]
  public static extern bool InternetSetOption(IntPtr hInternet, int dwOption, IntPtr lpBuffer, int dwBufferLength);
}
"@
[WinInetHelper]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0) | Out-Null
[WinInetHelper]::InternetSetOption([IntPtr]::Zero, 37, [IntPtr]::Zero, 0) | Out-Null
`;
  try {
    await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      timeout: 5000
    });
  } catch {
    // Registry update still takes effect even if broadcast fails
  }
}

export async function setWindowsSystemProxy(enabled: boolean, port: number): Promise<void> {
  if (process.platform !== 'win32') return;

  if (enabled) {
    await execFileAsync(
      'reg.exe',
      ['add', REG_KEY, '/v', 'ProxyServer', '/t', 'REG_SZ', '/d', `127.0.0.1:${port}`, '/f'],
      { windowsHide: true }
    );
    await execFileAsync(
      'reg.exe',
      ['add', REG_KEY, '/v', 'ProxyOverride', '/t', 'REG_SZ', '/d', BYPASS_LIST, '/f'],
      { windowsHide: true }
    );
    await execFileAsync(
      'reg.exe',
      ['add', REG_KEY, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', '1', '/f'],
      { windowsHide: true }
    );
  } else {
    await execFileAsync(
      'reg.exe',
      ['add', REG_KEY, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', '0', '/f'],
      { windowsHide: true }
    );
  }

  await notifyWinInetRefresh();
}

export async function checkIsWindowsAdmin(): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  try {
    await execFileAsync('net.exe', ['session'], { windowsHide: true, timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}
