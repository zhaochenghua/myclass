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
$readmeTxt = Join-Path $distDir '使用说明.txt'
$publicZip = Join-Path $publicDir 'myclass-upload-win.zip'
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

$usageText = @"
MyClass Windows 课件上传插件（免管理员权限）
============================================

安装步骤：
1. 将本压缩包解压后，双击运行 myclass-upload.exe 一次。
2. 程序会自动安装并注册资源管理器右键菜单，无需管理员密码。
3. 在弹出的窗口中点击“登录 / 切换账号”登录一次即可（仅保存登录凭证，不保存明文密码）。

使用方法：
- 在任意课件文件（PPT/PDF/Word/HTML/图片/视频或 ZIP 压缩包）上右击，选择“上传到 MyClass 课件库”即可一键上传（支持多选；上传 ZIP 会自动解压批量导入里面的课件）。
- Windows 11 若未在第一层右键看到菜单，可点“显示更多选项”或右键“发送到 -> 上传到 MyClass 课件库”。
- 也已在课件文件的右键“打开方式”中注册“MyClass 课件上传”，选中即可上传。
- 也可直接双击 myclass-upload.exe，将课件拖入窗口上传。
- 校内自动优先走内网（10.30.13.1），校外自动切公网（myclass.imst.xyz）。

卸载方法：
- 从 Windows“设置 -> 应用 -> 已安装的应用”中找到“MyClass 课件上传插件”，点击“卸载”即可（会同时清理右键菜单、打开方式、快捷方式、登录配置与程序文件）。
- 也可从开始菜单运行 `myclass-upload.exe --uninstall` 完成完整卸载。
- 程序窗口里的“卸载右键菜单”只移除右键菜单、打开方式和快捷方式，不删除程序本体。
"@
[System.IO.File]::WriteAllText($readmeTxt, $usageText, (New-Object System.Text.UTF8Encoding($true)))

if (Test-Path $publicZip) { Remove-Item -Force $publicZip }
Compress-Archive -Path $outExe, $readmeTxt -DestinationPath $publicZip -CompressionLevel Optimal -Force

$info = Get-Item $publicZip
Write-Host ("构建成功：{0} ({1:N1} KB)" -f $info.FullName, ($info.Length / 1KB))
