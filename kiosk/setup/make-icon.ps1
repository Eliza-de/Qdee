# Draws the Qdee queue-ticket icon and saves it as mediq.ico (sizes 16 to 256, PNG inside). Run:  powershell -NoProfile -ExecutionPolicy Bypass -File make-icon.ps1
Add-Type -AssemblyName System.Drawing
function New-TicketBitmap ([int]$size) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'; $g.TextRenderingHint = 'AntiAliasGridFit'; $g.Clear([System.Drawing.Color]::Transparent)
  $u = $size / 64.0
  # rounded square, cyan to indigo
  $r = 14 * $u; $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.AddArc(0, 0, 2 * $r, 2 * $r, 180, 90); $path.AddArc($size - 2 * $r, 0, 2 * $r, 2 * $r, 270, 90)
  $path.AddArc($size - 2 * $r, $size - 2 * $r, 2 * $r, 2 * $r, 0, 90); $path.AddArc(0, $size - 2 * $r, 2 * $r, 2 * $r, 90, 90); $path.CloseFigure()
  $grad = New-Object System.Drawing.Drawing2D.LinearGradientBrush ([System.Drawing.PointF]::new(0, 0)), ([System.Drawing.PointF]::new($size, $size)), ([System.Drawing.Color]::FromArgb(34, 211, 238)), ([System.Drawing.Color]::FromArgb(99, 102, 241))
  $g.FillPath($grad, $path)
  # the ticket: white, with a notch on each side
  $t = New-Object System.Drawing.Drawing2D.GraphicsPath
  $t.AddRectangle([System.Drawing.RectangleF]::new(14 * $u, 18 * $u, 36 * $u, 28 * $u))
  $g.FillPath([System.Drawing.Brushes]::White, $t)
  $bg = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(48, 150, 240))
  $g.FillEllipse($bg, 10 * $u, 28 * $u, 8 * $u, 8 * $u); $g.FillEllipse($bg, 46 * $u, 28 * $u, 8 * $u, 8 * $u)
  $bar = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(99, 102, 241))
  $g.FillRectangle($bar, 21 * $u, 23 * $u, 22 * $u, 3 * $u)
  if ($size -ge 32) {
    $font = New-Object System.Drawing.Font('Arial', [single](14 * $u), [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
    $sf = New-Object System.Drawing.StringFormat; $sf.Alignment = 'Center'
    $g.DrawString('A12', $font, (New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(15, 23, 42))), [System.Drawing.RectangleF]::new(14 * $u, 29 * $u, 36 * $u, 16 * $u), $sf)
  }
  $g.Dispose()
  $bmp
}
$sizes = 16, 24, 32, 48, 64, 128, 256
$pngs = foreach ($s in $sizes) { $b = New-TicketBitmap $s; $ms = New-Object System.IO.MemoryStream; $b.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); ,$ms.ToArray() }
$out = Join-Path $PSScriptRoot 'mediq.ico'
$fs = [System.IO.File]::Create($out); $bw = New-Object System.IO.BinaryWriter $fs
$bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $s = $sizes[$i]; $bw.Write([byte]($(if ($s -ge 256) { 0 } else { $s }))); $bw.Write([byte]($(if ($s -ge 256) { 0 } else { $s })))
  $bw.Write([byte]0); $bw.Write([byte]0); $bw.Write([uint16]1); $bw.Write([uint16]32); $bw.Write([uint32]$pngs[$i].Length); $bw.Write([uint32]$offset)
  $offset += $pngs[$i].Length
}
foreach ($p in $pngs) { $bw.Write($p) }
$bw.Close(); $fs.Close()

Write-Output ('saved ' + $out + ' (' + (Get-Item $out).Length + ' bytes)')
