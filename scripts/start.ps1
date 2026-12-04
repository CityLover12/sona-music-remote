param(
    [int]$Port = 8780,
    [switch]$Tray,
    [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$VenvPython = Join-Path $ProjectRoot '.venv\Scripts\python.exe'
$VenvPythonW = Join-Path $ProjectRoot '.venv\Scripts\pythonw.exe'

if (-not (Test-Path -LiteralPath $VenvPython)) {
    & (Join-Path $PSScriptRoot 'install.ps1')
}

$existing = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($existing) {
    Write-Host "PulseRemote is already listening on port $Port (PID $($existing.OwningProcess))." -ForegroundColor Yellow
    if (-not $NoBrowser) {
        Start-Process "http://127.0.0.1:$Port/?qr=1"
    }
    exit 0
}

$argsList = @('-m', 'app.main', '--host', '0.0.0.0', '--port', "$Port")
if ($NoBrowser) { $argsList += '--no-browser' }

if ($Tray) {
    $argsList += '--tray'
    $exe = if (Test-Path -LiteralPath $VenvPythonW) { $VenvPythonW } else { $VenvPython }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $exe
    $psi.Arguments = ($argsList -join ' ')
    $psi.WorkingDirectory = $ProjectRoot
    $psi.UseShellExecute = $true
    $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
    [System.Diagnostics.Process]::Start($psi) | Out-Null
    Write-Host "PulseRemote started in system tray on port $Port." -ForegroundColor Green
    exit 0
}

Set-Location -LiteralPath $ProjectRoot
& $VenvPython @argsList
