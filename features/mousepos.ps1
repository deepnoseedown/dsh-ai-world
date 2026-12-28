param(
  [string]$cmd = 'pos',
  [string]$pidFile = '',
  [int]$holdMs = 2000,
  [int]$tol = 3
)
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$src = @"
using System;
using System.Drawing;
using System.Windows.Forms;
using System.Runtime.InteropServices;

public static class MPNative {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}

public class MouseCoordsOverlay : Form {
  private Label label;
  private Timer timer;
  private int lastX, lastY;
  private DateTime lastMove;
  private int holdMs, tol;

  public MouseCoordsOverlay(int holdMs, int tol) {
    this.holdMs = holdMs;
    this.tol = tol;
    this.FormBorderStyle = FormBorderStyle.None;
    this.ShowInTaskbar = false;
    this.TopMost = true;
    this.StartPosition = FormStartPosition.Manual;
    this.BackColor = Color.FromArgb(18, 18, 18);
    this.Opacity = 0.82;
    this.Size = new Size(150, 24);
    this.label = new Label();
    this.label.Dock = DockStyle.Fill;
    this.label.TextAlign = ContentAlignment.MiddleCenter;
    this.label.ForeColor = Color.FromArgb(255, 215, 0);
    this.label.BackColor = Color.Transparent;
    this.label.Font = new Font("Consolas", 10.5f, FontStyle.Bold);
    this.label.Text = "";
    this.Controls.Add(this.label);
    this.timer = new Timer();
    this.timer.Interval = 80;
    this.timer.Tick += OnTick;
    MPNative.POINT p;
    MPNative.GetCursorPos(out p);
    this.lastX = p.X;
    this.lastY = p.Y;
    this.lastMove = DateTime.UtcNow;
    this.timer.Start();
  }

  protected override bool ShowWithoutActivation { get { return true; } }

  protected override CreateParams CreateParams {
    get {
      CreateParams cp = base.CreateParams;
      cp.ExStyle |= 0x00000080;
      cp.ExStyle |= 0x00000020;
      cp.ExStyle |= 0x08000000;
      return cp;
    }
  }

  private void OnTick(object sender, EventArgs e) {
    MPNative.POINT p;
    if (!MPNative.GetCursorPos(out p)) return;
    DateTime now = DateTime.UtcNow;
    if (Math.Abs(p.X - this.lastX) > this.tol || Math.Abs(p.Y - this.lastY) > this.tol) {
      this.lastX = p.X;
      this.lastY = p.Y;
      this.lastMove = now;
      if (this.Visible) this.Visible = false;
      return;
    }
    if (!this.Visible && (now - this.lastMove).TotalMilliseconds >= this.holdMs) {
      this.lastX = p.X;
      this.lastY = p.Y;
      this.Place(p.X, p.Y);
      this.label.Text = "X " + p.X + "   Y " + p.Y;
      this.Visible = true;
      Console.WriteLine("SHOW " + p.X + " " + p.Y);
    }
    if (this.Visible) {
      this.label.Text = "X " + p.X + "   Y " + p.Y;
      this.Place(p.X, p.Y);
    }
  }

  private void Place(int x, int y) {
    int nx = x + 16;
    int ny = y + 22;
    Screen scr = Screen.FromPoint(new Point(x, y));
    if (nx + this.Width > scr.WorkingArea.Right) nx = x - this.Width - 8;
    if (ny + this.Height > scr.WorkingArea.Bottom) ny = y - this.Height - 8;
    if (nx < scr.WorkingArea.Left) nx = scr.WorkingArea.Left;
    if (ny < scr.WorkingArea.Top) ny = scr.WorkingArea.Top;
    this.Location = new Point(nx, ny);
  }
}
"@

if (-not ('MPNative' -as [type])) {
  Add-Type -TypeDefinition $src -ReferencedAssemblies System.Windows.Forms, System.Drawing
}

[void][MPNative]::SetProcessDPIAware()

if ($cmd -eq 'overlay') {
  try {
    if ($pidFile -ne '') { [System.IO.File]::WriteAllText($pidFile, [string]$PID) }
    [Console]::WriteLine("overlay start pid=" + $PID + " holdMs=" + $holdMs + " tol=" + $tol)
    $form = New-Object MouseCoordsOverlay($holdMs, $tol)
    [System.Windows.Forms.Application]::Run($form)
    exit 0
  } catch {
    [Console]::Error.WriteLine("overlay error: " + $_.Exception.ToString())
    exit 1
  }
}

$pt = New-Object MPNative+POINT
$ok = [MPNative]::GetCursorPos([ref]$pt)
$o = [ordered]@{
  ok = [bool]$ok
  x = $pt.X
  y = $pt.Y
  screenW = [MPNative]::GetSystemMetrics(0)
  screenH = [MPNative]::GetSystemMetrics(1)
  virtualX = [MPNative]::GetSystemMetrics(76)
  virtualY = [MPNative]::GetSystemMetrics(77)
  virtualW = [MPNative]::GetSystemMetrics(78)
  virtualH = [MPNative]::GetSystemMetrics(79)
}
$o | ConvertTo-Json -Compress
