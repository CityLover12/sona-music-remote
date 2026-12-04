$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$VenvDir = Join-Path $ProjectRoot '.venv'
$PipCache = Join-Path $ProjectRoot '.pip-cache'

$BasePython = $null
$pythonCmd = Get-Command python -ErrorAction SilentlyContinue | Select-Object -First 1
if ($pythonCmd -and (Test-Path -LiteralPath $pythonCmd.Source)) {
    $BasePython = $pythonCmd.Source
}
if (-not $BasePython) {
    $pyLauncher = Get-Command py -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($pyLauncher) {
        $resolved = & $pyLauncher.Source -3 -c "import sys; print(sys.executable)" 2>$null
        if ($resolved -and (Test-Path -LiteralPath $resolved.Trim())) {
            $BasePython = $resolved.Trim()
        }
    }
}
if (-not $BasePython) {
    throw 'Python 3.11+ was not found in PATH. Please install Python 3.11+ first.'
}

if (-not (Test-Path -LiteralPath $VenvDir)) {
    Write-Host "Creating virtual environment in $VenvDir ..." -ForegroundColor Cyan
    & $BasePython -m venv $VenvDir
}

$VenvPython = Join-Path $VenvDir 'Scripts\python.exe'
& $VenvPython -m pip install --cache-dir $PipCache --upgrade pip
& $VenvPython -m pip install --cache-dir $PipCache -e "$ProjectRoot[dev]"
Write-Host 'Installation complete.' -ForegroundColor Green
