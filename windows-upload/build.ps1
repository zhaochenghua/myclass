$ErrorActionPreference = 'Stop'

$srcDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent $srcDir
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) {
    throw "未找到 .NET Framework 4.x 编译器：$csc"
}

$distDir = Join-Path $srcDir 'dist'
$publicDir = Join-Path $repoRoot 'web\public'
New-Item -ItemType Directory -Force -Path $distDir, $publicDir | Out-Null

$outExe = Join-Path $distDir 'myclass-upload.exe'
$publicExe = Join-Path $publicDir 'myclass-upload.exe'
$iconPath = Join-Path $repoRoot 'windows\assets\icon.ico'
$srcFile = Join-Path $srcDir 'MyClassUpload.cs'

$argsList = @(
    '/nologo',
    '/target:winexe',
    '/optimize+',
    '/platform:anycpu',
    "/out:$outExe",
    '/reference:System.dll',
    '/reference:System.Core.dll',
    '/reference:System.Drawing.dll',
    '/reference:System.Windows.Forms.dll',
    '/reference:System.Web.Extensions.dll'
)
if (Test-Path $iconPath) {
    $argsList += "/win32icon:$iconPath"
}
$argsList += $srcFile

& $csc @argsList
if ($LASTEXITCODE -ne 0) {
    throw "csc 编译失败，退出码：$LASTEXITCODE"
}

Copy-Item -Path $outExe -Destination $publicExe -Force
$info = Get-Item $publicExe
Write-Host ("构建成功：{0} ({1:N1} KB)" -f $info.FullName, ($info.Length / 1KB))
