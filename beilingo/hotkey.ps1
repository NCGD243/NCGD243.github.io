# hotkey.ps1 — 监听全局 Ctrl+Q，按下后杀掉 server.pid 里的进程并退出
$ErrorActionPreference = "Stop"
$pidFile = Join-Path $PSScriptRoot "server.pid"

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class Hotkey {
  [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);
  [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr hWnd, int id);
  [DllImport("user32.dll")] public static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);
  [StructLayout(LayoutKind.Sequential)] public struct MSG {
    public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam;
    public uint time; public int ptX; public int ptY;
  }
}
"@

$MOD_CONTROL = 0x0002
$VK_Q        = 0x51
$WM_HOTKEY   = 0x0312

if (-not [Hotkey]::RegisterHotKey([IntPtr]::Zero, 1, $MOD_CONTROL, $VK_Q)) {
  # 注册失败（可能 Ctrl+Q 被别的程序占了）
  exit 1
}

$msg = New-Object Hotkey+MSG
while ([Hotkey]::GetMessage([ref]$msg, [IntPtr]::Zero, 0, 0) -ne 0) {
  if ($msg.message -eq $WM_HOTKEY) {
    if (Test-Path $pidFile) {
      $serverPid = (Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1).Trim()
      if ($serverPid -match '^\d+$') {
        try { Stop-Process -Id ([int]$serverPid) -Force -ErrorAction Stop } catch {}
      }
      Remove-Item $pidFile -ErrorAction SilentlyContinue
    }
    break
  }
}

[Hotkey]::UnregisterHotKey([IntPtr]::Zero, 1) | Out-Null