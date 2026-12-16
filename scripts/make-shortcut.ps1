# Puts a "Music Maker" shortcut on the desktop that opens the app with a
# double-click: Electron runs this folder directly, with no terminal window.
# It opens the last build, so run `npm run build` (or `npm start`) after
# changing the code.
$root = Split-Path -Parent $PSScriptRoot
$electron = Join-Path $root 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path $electron)) { throw "Electron is not installed here: run npm install first." }
if (-not (Test-Path (Join-Path $root 'dist\index.html'))) { throw "No build yet: run npm run build first." }

$desktop = [Environment]::GetFolderPath('Desktop')
$link = Join-Path $desktop 'Music Maker.lnk'
$shell = New-Object -ComObject WScript.Shell
$s = $shell.CreateShortcut($link)
$s.TargetPath = $electron
$s.Arguments = '"' + $root + '"'
$s.WorkingDirectory = $root
$s.IconLocation = (Join-Path $root 'electron\icon.ico') + ',0'
$s.Description = 'Music Maker'
$s.Save()
Write-Output "Shortcut: $link"
