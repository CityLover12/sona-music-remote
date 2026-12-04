param(
    [string]$Toolchain = $(if ($env:SONA_ANDROID_TOOLCHAIN) { $env:SONA_ANDROID_TOOLCHAIN } else { Join-Path (Split-Path -Parent $PSScriptRoot) 'toolchain' }),
    [string]$OutDir = (Join-Path $PSScriptRoot 'dist'),
    [string]$VersionName = '2.0',
    [int]$VersionCode = 200,
    [string]$KeystorePass = $(if ($env:SONA_KEYSTORE_PASS) { $env:SONA_KEYSTORE_PASS } else { 'changeit-local-debug' })
)

$ErrorActionPreference = 'Continue'
$root = $PSScriptRoot
$jdk = Join-Path $Toolchain 'jdk'
$sdk = Join-Path $Toolchain 'android-sdk'
$buildTools = Join-Path $sdk 'build-tools\34.0.0'
$androidJar = Join-Path $sdk 'platforms\android-34\android.jar'

$java = Join-Path $jdk 'bin\java.exe'
$javac = Join-Path $jdk 'bin\javac.exe'
$keytool = Join-Path $jdk 'bin\keytool.exe'
$aapt2 = Join-Path $buildTools 'aapt2.exe'
$d8 = Join-Path $buildTools 'd8.bat'
$zipalign = Join-Path $buildTools 'zipalign.exe'
$apksigner = Join-Path $buildTools 'apksigner.bat'

foreach ($tool in @($java, $javac, $keytool, $aapt2, $d8, $zipalign, $apksigner, $androidJar)) {
    if (-not (Test-Path -LiteralPath $tool)) {
        throw "Missing Android build tool: $tool (set -Toolchain or `$env:SONA_ANDROID_TOOLCHAIN)"
    }
}

$env:JAVA_HOME = $jdk
$env:PATH = "$jdk\bin;$env:PATH"

$build = Join-Path $root 'build'
if (Test-Path $build) { Remove-Item $build -Recurse -Force }
New-Item -ItemType Directory -Force -Path $build, (Join-Path $build 'classes'), (Join-Path $build 'dex'), $OutDir | Out-Null

Write-Host '1/7 Compiling Android resources...'
& $aapt2 compile --dir (Join-Path $root 'res') -o (Join-Path $build 'res.zip')
if ($LASTEXITCODE -ne 0) { throw 'aapt2 compile failed' }

Write-Host '2/7 Linking manifest and resources...'
$genDir = Join-Path $build 'gen'
New-Item -ItemType Directory -Force -Path $genDir | Out-Null
& $aapt2 link -o (Join-Path $build 'base.apk') `
    -I $androidJar `
    --manifest (Join-Path $root 'AndroidManifest.xml') `
    --min-sdk-version 24 --target-sdk-version 34 `
    --version-code $VersionCode --version-name $VersionName `
    --java $genDir `
    (Join-Path $build 'res.zip')
if ($LASTEXITCODE -ne 0) { throw 'aapt2 link failed' }

Write-Host '3/7 Compiling Java sources...'
$sources = @(Get-ChildItem (Join-Path $root 'src') -Recurse -Filter *.java | ForEach-Object { $_.FullName })
$generated = @(Get-ChildItem $genDir -Recurse -Filter *.java | ForEach-Object { $_.FullName })
$javacArgs = @(
    '-encoding', 'UTF-8', '-source', '17', '-target', '17', '-nowarn', '-Xlint:-options',
    '-classpath', $androidJar, '-d', (Join-Path $build 'classes')
) + $sources + $generated
& $javac @javacArgs
if ($LASTEXITCODE -ne 0) { throw 'javac failed' }

Write-Host '4/7 Generating classes.dex...'
$classes = @(Get-ChildItem (Join-Path $build 'classes') -Recurse -Filter *.class | ForEach-Object { $_.FullName })
$d8Args = @('--lib', $androidJar, '--min-api', '24', '--output', (Join-Path $build 'dex')) + $classes
& $d8 @d8Args
if ($LASTEXITCODE -ne 0) { throw 'd8 failed' }

Write-Host '5/7 Packaging APK...'
$unsigned = Join-Path $build 'unsigned.apk'
Copy-Item (Join-Path $build 'base.apk') $unsigned
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open($unsigned, 'Update')
try {
    $dexPath = Join-Path $build 'dex\classes.dex'
    [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
        $zip, $dexPath, 'classes.dex',
        [System.IO.Compression.CompressionLevel]::Optimal)
} finally {
    $zip.Dispose()
}

Write-Host '6/7 Aligning APK...'
$aligned = Join-Path $build 'aligned.apk'
& $zipalign -f -p 4 $unsigned $aligned
if ($LASTEXITCODE -ne 0) { throw 'zipalign failed' }

Write-Host '7/7 Signing APK...'
$keystoreDir = Join-Path $root 'keystore'
if (-not (Test-Path $keystoreDir)) { New-Item -ItemType Directory -Force -Path $keystoreDir | Out-Null }
$keystore = Join-Path $keystoreDir 'sona.keystore'
if (-not (Test-Path $keystore)) {
    Write-Host 'Generating local SONA signing keystore...'
    & $keytool -genkeypair -keystore $keystore -alias sona `
        -keyalg RSA -keysize 2048 -validity 10000 `
        -storepass $KeystorePass -keypass $KeystorePass `
        -dname 'CN=SONA, O=AtelierLocal, C=CN'
    if ($LASTEXITCODE -ne 0) { throw 'keytool failed' }
}
$apk = Join-Path $OutDir "SONA-$VersionName.apk"
& $apksigner sign --ks $keystore --ks-pass "pass:$KeystorePass" --key-pass "pass:$KeystorePass" `
    --out $apk $aligned
if ($LASTEXITCODE -ne 0) { throw 'apksigner failed' }

Write-Host 'Verifying APK signature...'
& $apksigner verify --print-certs $apk
if ($LASTEXITCODE -ne 0) { throw 'apksigner verify failed' }

$sizeMB = [math]::Round((Get-Item $apk).Length / 1MB, 2)
Write-Host "BUILD_OK: $apk ($sizeMB MB)" -ForegroundColor Green
