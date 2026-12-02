# 大图查看器的缩放、拖动、触屏手势检查（无头 Edge 上的 demo）。期望写在 zoom-check.mjs 开头，截图在 .cc\shots\zoom-*.jpg。
# 用法：pcrun "powershell -ExecutionPolicy Bypass -File scripts\zoom-check.ps1"；改了 ZoomView.tsx、zoom.ts 或查看器的样式后跑。
param([string]$Size = "1200,800")
$edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
if (-not (Test-Path $edge)) { $edge = "C:\Program Files\Microsoft\Edge\Application\msedge.exe" }
New-Item -ItemType Directory -Force ".cc" | Out-Null
$p = Start-Process -PassThru -WindowStyle Hidden -FilePath "cmd.exe" -ArgumentList "/c npx vite --host 127.0.0.1 --port 5199 --strictPort > ..\.cc\vite-zoom.log 2>&1" -WorkingDirectory "web"
for ($i = 0; $i -lt 80; $i++) { try { Invoke-WebRequest -UseBasicParsing http://127.0.0.1:5199/ -TimeoutSec 2 | Out-Null; break } catch { Start-Sleep -Milliseconds 500 } }
$prof = Join-Path $env:TEMP ("cchub-zoom-" + [guid]::NewGuid())
$e = Start-Process -PassThru -FilePath $edge -ArgumentList "--headless=new","--disable-gpu","--remote-debugging-port=9334","--user-data-dir=$prof","--window-size=$Size","about:blank"
Start-Sleep -Seconds 3
node scripts\zoom-check.mjs 9334 5199
$code = $LASTEXITCODE
Stop-Process -Id $e.Id -Force -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like "*cchub-zoom-*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
taskkill /PID $p.Id /T /F | Out-Null
Remove-Item -Recurse -Force $prof -ErrorAction SilentlyContinue
exit $code
