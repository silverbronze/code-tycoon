// "Browse…" in the Add a project dialog (web/src/projpick.ts): the PC's own folder picker, opened on
// the PC. Windows: the Explorer folder dialog (IFileOpenDialog with FOS_PICKFOLDERS, through
// PowerShell); macOS: `choose folder`; Linux: zenity or kdialog. One at a time; the page offers it
// only when it is opened on this PC (onThisPc() in web/src/pickitems.ts).
// -> { dir } | { cancelled: true } | { error }
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { norm, isWin } from './paths.mjs';

const TITLE = 'Pick the project folder';
const WAIT = 120e3; // under the page's limit for a change (line.ts LIMIT)
let open = false;

const CS = `using System; using System.Runtime.InteropServices;
public static class CtPick {
  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class FileOpenDialogRCW {}
  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem { void BindToHandler(IntPtr a, ref Guid b, ref Guid c, out IntPtr d); void GetParent(out IShellItem p); void GetDisplayName(uint sigdn, [MarshalAs(UnmanagedType.LPWStr)] out string n); }
  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileDialog {
    [PreserveSig] int Show(IntPtr parent);
    void SetFileTypes(uint c, IntPtr f); void SetFileTypeIndex(uint i); void GetFileTypeIndex(out uint i);
    void Advise(IntPtr e, out uint c); void Unadvise(uint c);
    void SetOptions(uint o); void GetOptions(out uint o);
    void SetDefaultFolder(IShellItem i); void SetFolder(IShellItem i); void GetFolder(out IShellItem i);
    void GetCurrentSelection(out IShellItem i);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string n); void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string n);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string t); void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string t);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string t); void GetResult(out IShellItem i);
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr pbc, ref Guid riid, out IShellItem item);
  public static string Pick(IntPtr owner, string title, string start) {
    var d = (IFileDialog)new FileOpenDialogRCW();
    uint o; d.GetOptions(out o); d.SetOptions(o | 0x20 | 0x40 | 0x800);
    d.SetTitle(title); d.SetOkButtonLabel("Pick this folder");
    if (!string.IsNullOrEmpty(start)) { try { Guid g = typeof(IShellItem).GUID; IShellItem s; SHCreateItemFromParsingName(start, IntPtr.Zero, ref g, out s); d.SetFolder(s); } catch {} }
    if (d.Show(owner) != 0) return null;
    IShellItem r; d.GetResult(out r); string p; r.GetDisplayName(0x80058000, out p); return p;
  }
}`;

const q = s => `'${String(s).replace(/'/g, "''")}'`;
// a hidden server process: the first window shown takes its hidden start, so a see-through form on
// top is shown first and owns the dialog (it also brings the dialog above the browser), on the
// screen the mouse is on: where the user just pressed Browse
const psScript = start => `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition ${q(CS)}
$f = New-Object System.Windows.Forms.Form
$f.TopMost = $true; $f.ShowInTaskbar = $false; $f.FormBorderStyle = 'None'; $f.Opacity = 0
$a = [System.Windows.Forms.Screen]::FromPoint([System.Windows.Forms.Cursor]::Position).WorkingArea
$f.StartPosition = 'Manual'; $f.Size = New-Object System.Drawing.Size(1, 1)
$f.Location = New-Object System.Drawing.Point([int]($a.X + $a.Width / 2), [int]($a.Y + $a.Height / 3))
$f.Show(); $f.Activate()
$p = [CtPick]::Pick($f.Handle, ${q(TITLE)}, ${q((start || '').replace(/\//g, '\\'))})
$f.Close()
if ($p) { [Console]::Out.Write('OK:' + $p) } else { [Console]::Out.Write('CANCEL') }`;

function command(start) {
  if (isWin) return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(psScript(start), 'utf16le').toString('base64')]];
  if (process.platform === 'darwin') {
    const at = start ? ` default location (POSIX file ${JSON.stringify(start)})` : '';
    return ['osascript', ['-e', `POSIX path of (choose folder with prompt ${JSON.stringify(TITLE)}${at})`]];
  }
  const has = c => (process.env.PATH || '').split(':').some(d => d && fs.existsSync(d + '/' + c));
  if (has('zenity')) return ['zenity', ['--file-selection', '--directory', '--title=' + TITLE, ...(start ? ['--filename=' + start.replace(/\/?$/, '/')] : [])]];
  if (has('kdialog')) return ['kdialog', ['--getexistingdirectory', start || process.env.HOME || '/', '--title', TITLE]];
  return null;
}

// PowerShell writes its errors as CLIXML on a redirected stderr
const psError = e => (/<S S="Error">([^<]*)/.exec(e)?.[1] || e.replace(/^#< CLIXML\s*/, '')).replace(/_x000D__x000A_/g, ' ').trim().slice(0, 200);

export function pickFolder(start) {
  if (open) return Promise.resolve({ error: 'The folder picker is already open on this PC' });
  const c = command(typeof start === 'string' && start && fs.existsSync(start) ? start : '');
  if (!c) return Promise.resolve({ error: 'This computer has no folder picker (zenity or kdialog): pick the folder from the list' });
  open = true;
  return new Promise(res => {
    let out = '', err = '', done = false;
    const end = r => { if (done) return; done = true; open = false; clearTimeout(timer); res(r); };
    const child = spawn(c[0], c[1], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => { child.kill(); end({ cancelled: true }); }, WAIT);
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', e => end({ error: 'Could not open the folder picker: ' + e.message }));
    child.on('close', code => {
      const s = out.trim();
      if (isWin) {
        if (s.startsWith('OK:')) return end({ dir: norm(s.slice(3)) });
        if (s === 'CANCEL') return end({ cancelled: true });
        return end({ error: 'The folder picker failed' + (psError(err) ? ': ' + psError(err) : '') });
      }
      if (code === 0 && s) return end({ dir: norm(s.replace(/\/$/, '') || '/') });
      end({ cancelled: true }); // macOS, zenity and kdialog all leave with 1 on Cancel
    });
  });
}
