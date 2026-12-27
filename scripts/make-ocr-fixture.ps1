# 生成一张带中文印刷体文字的图片，用于真实 OCR 验证
Add-Type -AssemblyName System.Drawing
$text = "长方形是指有四个角、对边相等的平面图形。"
$width = 1000
$height = 220
$bmp = New-Object System.Drawing.Bitmap($width, $height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$g.Clear([System.Drawing.Color]::White)
$font = New-Object System.Drawing.Font("Microsoft YaHei", 36, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
$brush = [System.Drawing.Brushes]::Black
$g.DrawString($text, $font, $brush, 40, 70)
$g.Dispose()
$out = Join-Path $PSScriptRoot "..\tests\fixtures\ocr-sample.png"
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Output ("generated: " + (Resolve-Path $out).Path)