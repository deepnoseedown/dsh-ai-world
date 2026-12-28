param(
  [string]$cmd = 'windows',
  [long]$hwnd = 0,
  [int]$max = 200,
  [int]$depth = 8,
  [int]$x = 0,
  [int]$y = 0,
  [string]$textB64 = '',
  [string]$keysB64 = '',
  [int]$index = -1,
  [string]$elAction = '',
  [string]$expectName = '',
  [string]$expectRole = '',
  [string]$titleContains = '',
  [string]$nameContains = '',
  [int]$timeoutMs = 5000,
  [int]$intervalMs = 300,
  [string]$out = '',
  [string]$visibleOnly = '',
  [int]$allowDanger = 0
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class Win32Pc {
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint nFlags);
}
"@

function Emit($o) { $o | ConvertTo-Json -Compress -Depth 8 }
function Fail($m) { Emit @{ ok = $false; error = [string]$m }; exit 0 }

function Get-Title([long]$h) {
  try { $sb = New-Object System.Text.StringBuilder 512; [void][Win32Pc]::GetWindowText([IntPtr]$h, $sb, 512); return $sb.ToString() } catch { return '' }
}
function Get-WindowRectSafe([long]$h) {
  $rc = New-Object Win32Pc+RECT
  [void][Win32Pc]::GetWindowRect([IntPtr]$h, [ref]$rc)
  return $rc
}
function Get-TreeDigest($nodes) {
  $sb = New-Object System.Text.StringBuilder
  foreach ($n in $nodes) {
    [void]$sb.AppendLine([string]$n.index + '|' + [string]$n.role + '|' + [string]$n.name + '|' + [string]$n.automationId + '|' + (@($n.rect) -join ',') + '|' + (@($n.center) -join ',') + '|' + [string]$n.enabled + '|' + [string]$n.offscreen + '|' + [string]$n.password + '|' + (@($n.patterns) -join ',') + '|' + [string]$n.value)
  }
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($sb.ToString())
    $hash = $sha.ComputeHash($bytes)
    return ([System.BitConverter]::ToString($hash) -replace '-', '').ToLowerInvariant()
  } catch { return '' } finally { $sha.Dispose() }
}
function Test-OnScreen([long]$h) {
  try {
    $rc = Get-WindowRectSafe $h
    $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
    if ($rc.Right -le $vs.Left -or $rc.Left -ge $vs.Right -or $rc.Bottom -le $vs.Top -or $rc.Top -ge $vs.Bottom) { return $false }
    return $true
  } catch { return $false }
}
function Activate-Verified([long]$h) {
  if ($h -le 0) { return @{ ok = $false; error = '必须给 hwnd' } }
  if (-not [Win32Pc]::IsWindow([IntPtr]$h)) { return @{ ok = $false; error = 'hwnd 不存在' } }
  if (-not [Win32Pc]::IsWindowVisible([IntPtr]$h)) { return @{ ok = $false; error = '窗口不可见' } }
  if (-not (Test-OnScreen $h)) { return @{ ok = $false; error = '窗口离屏' } }
  if ([Win32Pc]::IsIconic([IntPtr]$h)) { [void][Win32Pc]::ShowWindow([IntPtr]$h, 9); Start-Sleep -Milliseconds 120 }
  [void][Win32Pc]::SetForegroundWindow([IntPtr]$h)
  Start-Sleep -Milliseconds 150
  $fg = [long][Win32Pc]::GetForegroundWindow()
  if ($fg -ne $h) {
    [void][Win32Pc]::BringWindowToTop([IntPtr]$h)
    [void][Win32Pc]::SetForegroundWindow([IntPtr]$h)
    Start-Sleep -Milliseconds 200
    $fg = [long][Win32Pc]::GetForegroundWindow()
  }
  if ($fg -ne $h) { return @{ ok = $false; error = '激活失败：前台不是目标窗'; expected = $h; actual = $fg; actualTitle = (Get-Title $fg) } }
  return @{ ok = $true; hwnd = $h; actual = $fg; title = (Get-Title $h) }
}

function Get-PatternNames($el) {
  $names = @()
  try { foreach ($p in $el.GetSupportedPatterns()) { $names += ($p.ProgrammaticName -replace 'PatternIdentifiers\.Pattern$', '') } } catch {}
  return ,$names
}
function Get-ValueText($el) {
  try {
    if ($el.Current.IsPassword) { return $null }
    $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    $vv = [string]$vp.Current.Value
    if ($vv.Length -gt 200) { $vv = $vv.Substring(0, 200) + [char]0x2026 }
    return $vv
  } catch { return $null }
}
function Walk-Tree($el, [int]$d, [int]$mx, [int]$dp, $nodes, $lines) {
  if ($nodes.Count -ge $mx -or $d -gt $dp) { return }
  try {
    $c = $el.Current
    $r = $c.BoundingRectangle
    $role = ($c.ControlType.ProgrammaticName -replace '^ControlType\.', '')
    $nm = [string]$c.Name
    $nm = $nm -replace [char]13, ' ' -replace [char]10, ' '
    $nmShort = if ($nm.Length -gt 120) { $nm.Substring(0, 120) + [char]0x2026 } else { $nm }
    $i = $nodes.Count
    $node = [ordered]@{
      index = $i
      role = $role
      name = $nmShort
      automationId = [string]$c.AutomationId
      rect = @([int]$r.X, [int]$r.Y, [int]$r.Width, [int]$r.Height)
      center = @([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2))
      enabled = [bool]$c.IsEnabled
      offscreen = [bool]$c.IsOffscreen
      password = [bool]$c.IsPassword
      patterns = (Get-PatternNames $el)
      value = (Get-ValueText $el)
    }
    [void]$nodes.Add($node)
    [void]$lines.Add('[' + $i + '] ' + $role + ' "' + $nmShort + '" id=' + $c.AutomationId + ' [' + [int]$r.X + ',' + [int]$r.Y + ',' + [int]$r.Width + ',' + [int]$r.Height + ']')
  } catch { return }
  try {
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $ch = $walker.GetFirstChild($el)
    while ($null -ne $ch -and $nodes.Count -lt $mx) {
      Walk-Tree $ch ($d + 1) $mx $dp $nodes $lines
      $ch = $walker.GetNextSibling($ch)
    }
  } catch {}
}
function Collect-Elements($el, [int]$d, [int]$mx, [int]$dp, $arr) {
  if ($arr.Count -ge $mx -or $d -gt $dp) { return }
  [void]$arr.Add($el)
  try {
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $ch = $walker.GetFirstChild($el)
    while ($null -ne $ch -and $arr.Count -lt $mx) {
      Collect-Elements $ch ($d + 1) $mx $dp $arr
      $ch = $walker.GetNextSibling($ch)
    }
  } catch {}
}

function Find-NameContains($el, [string]$needle, [int]$mx, [int]$dp) {
  $script:fnFound = $null
  $script:fnCount = 0
  function Walk-Name($e, [int]$d) {
    if ($null -ne $script:fnFound -or $script:fnCount -ge $mx -or $d -gt $dp) { return }
    try { $script:fnCount++; if (([string]$e.Current.Name).Contains($needle)) { $script:fnFound = [string]$e.Current.Name; return } } catch {}
    try {
      $w = [System.Windows.Automation.TreeWalker]::ControlViewWalker
      $c = $w.GetFirstChild($e)
      while ($null -ne $c -and $null -eq $script:fnFound -and $script:fnCount -lt $mx) { Walk-Name $c ($d + 1); $c = $w.GetNextSibling($c) }
    } catch {}
  }
  Walk-Name $el 0
  return $script:fnFound
}

try {
  try { [void][Win32Pc]::SetProcessDpiAwarenessContext([IntPtr](-4)) } catch { try { [void][Win32Pc]::SetProcessDPIAware() } catch {} }
  $text = ''
  $keys = ''
  if ($textB64) { $text = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($textB64)) }
  if ($keysB64) { $keys = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($keysB64)) }

  if ($cmd -eq 'windows') {
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
    $fg = [long][Win32Pc]::GetForegroundWindow()
    $outList = @()
    foreach ($w in $wins) {
      try {
        $c = $w.Current
        $h = [long]$c.NativeWindowHandle
        if ($h -eq 0) { continue }
        $r = $c.BoundingRectangle
        $pn = ''
        try { $pn = (Get-Process -Id $c.ProcessId -ErrorAction Stop).ProcessName } catch {}
        $cls = New-Object System.Text.StringBuilder 256
        [void][Win32Pc]::GetClassName([IntPtr]$h, $cls, 256)
        $vis = [bool][Win32Pc]::IsWindowVisible([IntPtr]$h)
        if ($visibleOnly -eq '1' -and -not $vis) { continue }
        $dpi = 0
        try { $dpi = [int][Win32Pc]::GetDpiForWindow([IntPtr]$h) } catch {}
        $outList += [pscustomobject]@{ hwnd = $h; title = $c.Name; pid = $c.ProcessId; processName = $pn; class = $cls.ToString(); x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height; offscreen = [bool]$c.IsOffscreen; isVisible = $vis; isForeground = ($h -eq $fg); dpi = $dpi }
      } catch {}
    }
    Emit $outList
    exit 0
  }

  if ($cmd -eq 'tree') {
    if ($hwnd -le 0) { Fail '缺 hwnd' }
    if (-not [Win32Pc]::IsWindow([IntPtr]$hwnd)) { Fail 'hwnd 不存在' }
    try { $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$hwnd) } catch { Fail '取 UIA 树失败' }
    $nodes = New-Object System.Collections.ArrayList
    $lines = New-Object System.Collections.ArrayList
    Walk-Tree $root 0 $max $depth $nodes $lines
    Emit @{ ok = $true; hwnd = $hwnd; title = (Get-Title $hwnd); count = $nodes.Count; max = $max; depth = $depth; digest = (Get-TreeDigest $nodes); nodes = $nodes; lines = $lines }
    exit 0
  }

  if ($cmd -eq 'activate') {
    Emit (Activate-Verified $hwnd)
    exit 0
  }

  if ($cmd -eq 'click') {
    $a = Activate-Verified $hwnd
    if (-not $a.ok) { Emit $a; exit 0 }
    Start-Sleep -Milliseconds 150
    $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
    if ($x -lt $vs.Left -or $x -ge $vs.Right -or $y -lt $vs.Top -or $y -ge $vs.Bottom) { Emit @{ ok = $false; error = '点击坐标不在屏幕内'; x = $x; y = $y }; exit 0 }
    $rc = Get-WindowRectSafe $hwnd
    if ($x -lt $rc.Left -or $x -ge $rc.Right -or $y -lt $rc.Top -or $y -ge $rc.Bottom) { Emit @{ ok = $false; error = '点击坐标不在窗口内'; x = $x; y = $y; window = @($rc.Left, $rc.Top, $rc.Right, $rc.Bottom) }; exit 0 }
    [void][Win32Pc]::SetCursorPos($x, $y)
    [Win32Pc]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 40
    [Win32Pc]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
    Emit @{ ok = $true; hwnd = $hwnd; title = $a.title; actual = [long][Win32Pc]::GetForegroundWindow(); x = $x; y = $y }
    exit 0
  }

  if ($cmd -eq 'keys') {
    if (-not $keys) { Fail '按键要 keys' }
    if ($allowDanger -ne 1 -and $keys -match '(?i)(%\{F4\}|\^[wWsS]|%\{TAB\}|%\{ESC\}|\^%\{DEL\})') {
      Emit @{ ok = $false; error = '危险按键需显式 allowDanger=1（Alt+F4/Ctrl+W/Ctrl+S/Alt+Tab/Alt+Esc/Ctrl+Alt+Del）'; refused = 'dangerous-keys' }; exit 0
    }
    $a = Activate-Verified $hwnd
    if (-not $a.ok) { Emit $a; exit 0 }
    Start-Sleep -Milliseconds 100
    [System.Windows.Forms.SendKeys]::SendWait($keys)
    Emit @{ ok = $true; hwnd = $hwnd; title = $a.title; actual = [long][Win32Pc]::GetForegroundWindow(); keysLen = $keys.Length }
    exit 0
  }

  if ($cmd -eq 'paste') {
    $hasNonText = $false
    try { $hasNonText = [System.Windows.Forms.Clipboard]::ContainsImage() -or [System.Windows.Forms.Clipboard]::ContainsFileDropList() -or [System.Windows.Forms.Clipboard]::ContainsAudio() } catch {}
    if ($hasNonText) { Emit @{ ok = $false; error = '旧剪贴板是图片/文件/音频：只保存/恢复文本剪贴板，拒绝覆盖；请先清空剪贴板或改用按键'; refused = 'nontext-clipboard' }; exit 0 }
    $a = Activate-Verified $hwnd
    if (-not $a.ok) { Emit $a; exit 0 }
    $old = $null; $had = $false
    try { $old = Get-Clipboard -Raw -ErrorAction Stop; $had = $true } catch { $had = $false }
    try {
      Set-Clipboard -Value $text
      [System.Windows.Forms.SendKeys]::SendWait('^v')
      Start-Sleep -Milliseconds 350
    } catch {
      try { if ($had -and $null -ne $old) { Set-Clipboard -Value $old } } catch {}
      Emit @{ ok = $false; error = $_.Exception.Message; kind = 'paste' }
      exit 0
    }
    $restored = $false
    try { if ($had -and $null -ne $old) { Set-Clipboard -Value $old; $restored = $true } } catch {}
    Emit @{ ok = $true; hwnd = $hwnd; title = $a.title; actual = [long][Win32Pc]::GetForegroundWindow(); len = $text.Length; clipboardRestored = $restored }
    exit 0
  }

  if ($cmd -eq 'el') {
    if ($hwnd -le 0) { Fail '缺 hwnd' }
    if (-not [Win32Pc]::IsWindow([IntPtr]$hwnd)) { Fail 'hwnd 不存在' }
    if ($index -lt 0) { Fail '缺 index' }
    if (-not $expectName -and -not $expectRole) { Fail '元素级动作必须给 expectName 或 expectRole（防树变点错）' }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$hwnd)
    $arr = New-Object System.Collections.ArrayList
    Collect-Elements $root 0 $max $depth $arr
    if ($index -ge $arr.Count) { Fail ('index 越界：当前树只有 ' + $arr.Count + ' 个节点') }
    $el = $arr[$index]
    $c = $el.Current
    $role = ($c.ControlType.ProgrammaticName -replace '^ControlType\.', '')
    $nm = [string]$c.Name
    if ($expectName -and ($nm -ne $expectName)) { Emit @{ ok = $false; error = '树变了：name 不匹配'; index = $index; role = $role; name = $nm; expectName = $expectName }; exit 0 }
    if ($expectRole -and ($role -ne $expectRole)) { Emit @{ ok = $false; error = '树变了：role 不匹配'; index = $index; role = $role; name = $nm; expectRole = $expectRole }; exit 0 }
    if ($c.IsPassword) { Fail '拒绝：密码框（任何元素动作）' }
    $verified = $null
    $afterInfo = $null
    switch ($elAction) {
      '调用' { $p = $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern); $p.Invoke() }
      '设值' { $p = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern); $p.SetValue($text); Start-Sleep -Milliseconds 80; try { $afterInfo = [string]$p.Current.Value; $verified = ($afterInfo -eq $text) } catch { $verified = $false } }
      '勾选' { $p = $el.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern); try { $beforeState = [string]$p.Current.ToggleState } catch { $beforeState = '' }; $p.Toggle(); Start-Sleep -Milliseconds 80; try { $afterInfo = [string]$p.Current.ToggleState; $verified = ($afterInfo -ne $beforeState) } catch { $verified = $false } }
      '选择' { $p = $el.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern); $p.Select(); Start-Sleep -Milliseconds 80; try { $verified = [bool]$p.Current.IsSelected } catch { $verified = $false } }
      '展开' { $p = $el.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern); $p.Expand(); Start-Sleep -Milliseconds 80; try { $afterInfo = [string]$p.Current.ExpandCollapseState; $verified = ($afterInfo -eq 'Expanded') } catch { $verified = $false } }
      '折叠' { $p = $el.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern); $p.Collapse(); Start-Sleep -Milliseconds 80; try { $afterInfo = [string]$p.Current.ExpandCollapseState; $verified = ($afterInfo -eq 'Collapsed') } catch { $verified = $false } }
      '滚动到' { $p = $el.GetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern); $p.ScrollIntoView() }
      default { Fail ('不认识的元素动作: ' + $elAction) }
    }
    if ($null -ne $afterInfo -and ([string]$afterInfo).Length -gt 200) { $afterInfo = ([string]$afterInfo).Substring(0, 200) }
    Emit @{ ok = $true; hwnd = $hwnd; index = $index; role = $role; name = $nm; action = $elAction; verified = $verified; after = $afterInfo; title = (Get-Title $hwnd) }
    exit 0
  }

  if ($cmd -eq 'wait') {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    while ($sw.ElapsedMilliseconds -lt $timeoutMs) {
      $hit = $null
      if ($hwnd -gt 0) {
        if ([Win32Pc]::IsWindow([IntPtr]$hwnd) -and [Win32Pc]::IsWindowVisible([IntPtr]$hwnd)) { $hit = @{ hwnd = $hwnd; title = (Get-Title $hwnd); name = $null } }
      } elseif ($titleContains) {
        $root = [System.Windows.Automation.AutomationElement]::RootElement
        $wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
        foreach ($w in $wins) {
          try {
            $c = $w.Current; $h = [long]$c.NativeWindowHandle
            if ($h -ne 0 -and ([string]$c.Name).Contains($titleContains) -and [Win32Pc]::IsWindowVisible([IntPtr]$h)) { $hit = @{ hwnd = $h; title = $c.Name; name = $null }; break }
          } catch {}
        }
      } else { Fail 'wait 要 hwnd 或 titleContains' }
      if ($hit -and $nameContains) {
        $found = $null
        try {
          $ae = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$hit.hwnd)
          $found = Find-NameContains $ae $nameContains $max $depth
        } catch {}
        if ($null -eq $found) { $hit = $null } else { $hit.name = $found }
      }
      if ($hit) { Emit @{ ok = $true; waitedMs = [int]$sw.ElapsedMilliseconds; hwnd = $hit.hwnd; title = $hit.title; name = $hit.name }; exit 0 }
      Start-Sleep -Milliseconds $intervalMs
    }
    Emit @{ ok = $false; timeout = $true; waitedMs = $timeoutMs }
    exit 0
  }

  if ($cmd -eq 'shot') {
    if (-not $out) { Fail '缺 out 路径' }
    $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
    if ($hwnd -gt 0) {
      if (-not [Win32Pc]::IsWindow([IntPtr]$hwnd)) { Fail 'hwnd 不存在' }
      $rc = Get-WindowRectSafe $hwnd
      $sx = $rc.Left; $sy = $rc.Top; $w = $rc.Right - $rc.Left; $h = $rc.Bottom - $rc.Top
    } else { $sx = $vs.Left; $sy = $vs.Top; $w = $vs.Width; $h = $vs.Height }
    if ($w -le 0 -or $h -le 0) { Fail '窗口尺寸非法' }
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $mode = 'CopyFromScreen'
    if ($hwnd -gt 0) {
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $hdc = $g.GetHdc()
      $pw = $false
      try { $pw = [Win32Pc]::PrintWindow([IntPtr]$hwnd, $hdc, 2) } catch { $pw = $false }
      $g.ReleaseHdc($hdc)
      $g.Dispose()
      if ($pw) { $mode = 'PrintWindow' }
    }
    if ($mode -eq 'CopyFromScreen') {
      $g2 = [System.Drawing.Graphics]::FromImage($bmp)
      $g2.CopyFromScreen($sx, $sy, 0, 0, (New-Object System.Drawing.Size($w, $h)))
      $g2.Dispose()
    }
    $dir = Split-Path -Parent $out
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Force -Path $dir) }
    $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    Emit @{ ok = $true; path = $out; width = $w; height = $h; mode = $mode }
    exit 0
  }

  Fail ('unknown cmd: ' + $cmd)
}
catch {
  Emit @{ ok = $false; error = $_.Exception.Message; kind = 'exception' }
  exit 0
}
