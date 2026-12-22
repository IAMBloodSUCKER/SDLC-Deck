# SDLC Deck -- Windows keyboard automation driver for Zed.
# Reads a UTF-8 JSON payload from stdin. The payload never contains prompt text:
# only process names, delays, focus flag and a fixed list of actions.
$ErrorActionPreference = 'Stop'

try {
  [Console]::InputEncoding = [System.Text.Encoding]::UTF8
  $raw = [Console]::In.ReadToEnd()
} catch {
  [Console]::Error.WriteLine('Failed to read stdin')
  exit 1
}

if ([string]::IsNullOrWhiteSpace($raw)) {
  [Console]::Error.WriteLine('Empty input')
  exit 1
}

try {
  $cfg = $raw | ConvertFrom-Json
} catch {
  [Console]::Error.WriteLine('Invalid JSON input')
  exit 1
}

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class SdlcDeckNative {
    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")]
    public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")]
    public static extern uint MapVirtualKey(uint uCode, uint uMapType);
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")]
    public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("kernel32.dll")]
    public static extern uint GetCurrentThreadId();
}
'@

$KEYUP = 2
$VK_SHIFT = 0x10
$VK_CONTROL = 0x11
$VK_MENU = 0x12
$VK_LWIN = 0x5B
$VK_V = 0x56

function Get-ScanCode([int]$vk) {
  $scan = [SdlcDeckNative]::MapVirtualKey([uint32]$vk, 0)
  return [byte]($scan -band 0xFF)
}

function Send-KeyDown([int]$vk) {
  [SdlcDeckNative]::keybd_event([byte]$vk, (Get-ScanCode $vk), 0, [UIntPtr]::Zero)
}

function Send-KeyUp([int]$vk) {
  [SdlcDeckNative]::keybd_event([byte]$vk, (Get-ScanCode $vk), $KEYUP, [UIntPtr]::Zero)
}

function Get-VirtualKey([string]$name) {
  $n = $name.Trim().ToLowerInvariant()
  switch ($n) {
    'enter' { return 0x0D }
    'return' { return 0x0D }
    'esc' { return 0x1B }
    'escape' { return 0x1B }
    'tab' { return 0x09 }
    'space' { return 0x20 }
    'backspace' { return 0x08 }
    'delete' { return 0x2E }
    'del' { return 0x2E }
    'insert' { return 0x2D }
    'ins' { return 0x2D }
    'home' { return 0x24 }
    'end' { return 0x23 }
    'pageup' { return 0x21 }
    'pgup' { return 0x21 }
    'pagedown' { return 0x22 }
    'pgdn' { return 0x22 }
    'up' { return 0x26 }
    'arrowup' { return 0x26 }
    'down' { return 0x28 }
    'arrowdown' { return 0x28 }
    'left' { return 0x25 }
    'arrowleft' { return 0x25 }
    'right' { return 0x27 }
    'arrowright' { return 0x27 }
    'minus' { return 0xBD }
    'equal' { return 0xBB }
    'comma' { return 0xBC }
    'period' { return 0xBE }
    'slash' { return 0xBF }
    'backtick' { return 0xC0 }
    'semicolon' { return 0xBA }
    'quote' { return 0xDE }
    'lbracket' { return 0xDB }
    'rbracket' { return 0xDD }
    'backslash' { return 0xDC }
    default { }
  }
  if ($n -match '^f([1-9]|1[0-2])$') {
    return 0x6F + [int]$Matches[1]
  }
  if ($n.Length -eq 1) {
    $ch = [int][char]$n
    if ($ch -ge 48 -and $ch -le 57) { return $ch }
    if ($ch -ge 97 -and $ch -le 122) { return $ch - 32 }
    if ($n -eq '-') { return 0xBD }
    if ($n -eq '=') { return 0xBB }
    if ($n -eq ',') { return 0xBC }
    if ($n -eq '.') { return 0xBE }
    if ($n -eq '/') { return 0xBF }
    if ($n -eq '`') { return 0xC0 }
    if ($n -eq ';') { return 0xBA }
    if ($n -eq "'") { return 0xDE }
    if ($n -eq '[') { return 0xDB }
    if ($n -eq ']') { return 0xDD }
    if ($n -eq '\') { return 0xDC }
  }
  return $null
}

function Get-ModifierKey([string]$name) {
  switch ($name.Trim().ToLowerInvariant()) {
    'ctrl' { return $VK_CONTROL }
    'control' { return $VK_CONTROL }
    'shift' { return $VK_SHIFT }
    'alt' { return $VK_MENU }
    'option' { return $VK_MENU }
    'meta' { return $VK_LWIN }
    'win' { return $VK_LWIN }
    'cmd' { return $VK_LWIN }
    'command' { return $VK_LWIN }
    'super' { return $VK_LWIN }
    default { return $null }
  }
}

function Send-Combo([string]$combo) {
  $parts = $combo.Split('+') | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' }
  if ($parts.Count -eq 0) { throw "Empty key combo" }
  $keyName = $parts[$parts.Count - 1]
  $vk = Get-VirtualKey $keyName
  if ($null -eq $vk) { throw "Unknown key: $keyName" }
  $modifiers = @()
  for ($i = 0; $i -lt $parts.Count - 1; $i++) {
    $mvk = Get-ModifierKey $parts[$i]
    if ($null -eq $mvk) { throw "Unknown modifier: $($parts[$i])" }
    if ($modifiers -notcontains $mvk) { $modifiers += $mvk }
  }
  foreach ($m in $modifiers) { Send-KeyDown ([int]$m) }
  Start-Sleep -Milliseconds 15
  Send-KeyDown ([int]$vk)
  Start-Sleep -Milliseconds 15
  Send-KeyUp ([int]$vk)
  for ($i = $modifiers.Count - 1; $i -ge 0; $i--) {
    Send-KeyUp ([int]$modifiers[$i])
  }
}

try {
  $processNames = @()
  if ($null -ne $cfg.processNames) {
    $processNames = @($cfg.processNames) | ForEach-Object { [string]$_ }
  }
  if ($processNames.Count -eq 0) { $processNames = @('Zed', 'zed') }

  $target = $null
  for ($attempt = 0; $attempt -lt 30; $attempt++) {
    $procs = @()
    foreach ($name in $processNames) {
      $found = @(Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero })
      if ($found.Count -gt 0) { $procs += $found }
    }
    if ($procs.Count -gt 0) {
      $fgPid = [uint32]0
      try {
        [void][SdlcDeckNative]::GetWindowThreadProcessId([SdlcDeckNative]::GetForegroundWindow(), [ref]$fgPid)
      } catch {
        $fgPid = [uint32]0
      }
      if ($fgPid -ne 0) {
        $fgProc = $procs | Where-Object { $_.Id -eq [int]$fgPid } | Select-Object -First 1
        if ($null -ne $fgProc) { $target = $fgProc }
      }
      if ($null -eq $target) {
        try {
          $target = $procs | Sort-Object StartTime -Descending | Select-Object -First 1
        } catch {
          $target = $procs[0]
        }
      }
      if ($null -ne $target) { break }
    }
    Start-Sleep -Milliseconds 300
  }
  if ($null -eq $target) {
    [Console]::Error.WriteLine('Zed window not found')
    exit 3
  }

  $handle = $target.MainWindowHandle
  $focusDelayMs = 600
  if ($null -ne $cfg.focusDelayMs) { $focusDelayMs = [int]$cfg.focusDelayMs }
  $stepDelayMs = 150
  if ($null -ne $cfg.stepDelayMs) { $stepDelayMs = [int]$cfg.stepDelayMs }
  $focusWindow = $true
  if ($null -ne $cfg.focusWindow) { $focusWindow = [bool]$cfg.focusWindow }

  if ([SdlcDeckNative]::IsIconic($handle)) {
    [void][SdlcDeckNative]::ShowWindow($handle, 9)
    Start-Sleep -Milliseconds 200
  }

  if ($focusWindow) {
    [void][SdlcDeckNative]::ShowWindow($handle, 5)
    [void][SdlcDeckNative]::BringWindowToTop($handle)
    $fgPidFocus = [uint32]0
    $fgThread = [SdlcDeckNative]::GetWindowThreadProcessId([SdlcDeckNative]::GetForegroundWindow(), [ref]$fgPidFocus)
    $curThread = [SdlcDeckNative]::GetCurrentThreadId()
    try {
      [void][SdlcDeckNative]::AttachThreadInput($curThread, $fgThread, $true)
      [void][SdlcDeckNative]::SetForegroundWindow($handle)
      [void][SdlcDeckNative]::AttachThreadInput($curThread, $fgThread, $false)
    } catch {
      [void][SdlcDeckNative]::SetForegroundWindow($handle)
    }
    Start-Sleep -Milliseconds $focusDelayMs
    $fg = [SdlcDeckNative]::GetForegroundWindow()
    if ($fg -ne $handle) {
      try {
        [void][SdlcDeckNative]::SetForegroundWindow($handle)
        Start-Sleep -Milliseconds 250
        $fg = [SdlcDeckNative]::GetForegroundWindow()
      } catch { }
    }
    if ($fg -ne $handle) {
      [Console]::Error.WriteLine('Failed to focus Zed window')
      exit 2
    }
  }

  $actions = @()
  if ($null -ne $cfg.actions) { $actions = @($cfg.actions) }

  foreach ($action in $actions) {
    $name = [string]$action.action
    switch ($name) {
      'keys' {
        foreach ($combo in @($action.keys)) { Send-Combo ([string]$combo) }
      }
      'newThread' {
        foreach ($combo in @($action.keys)) { Send-Combo ([string]$combo) }
      }
      'pasteClipboard' {
        Send-KeyDown $VK_CONTROL
        Start-Sleep -Milliseconds 15
        Send-KeyDown $VK_V
        Start-Sleep -Milliseconds 15
        Send-KeyUp $VK_V
        Start-Sleep -Milliseconds 15
        Send-KeyUp $VK_CONTROL
      }
      'sleep' {
        $ms = 0
        if ($null -ne $action.ms) { $ms = [int]$action.ms }
        if ($ms -gt 0) { Start-Sleep -Milliseconds $ms }
      }
      default {
        throw "Unknown action: $name"
      }
    }
    if ($stepDelayMs -gt 0) { Start-Sleep -Milliseconds $stepDelayMs }
  }

  exit 0
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
