# Dotrino — instalador universal de CLIs/agentes del ecosistema (Windows PowerShell).
#
#   & ([scriptblock]::Create((irm https://install.dotrino.com/install.ps1))) <paquete-npm> [args...]
#
# Ejemplo:
#   & ([scriptblock]::Create((irm https://install.dotrino.com/install.ps1))) @dotrino/inspector
#   …y a partir de ahí, desde cualquier ventana:  dotrino-inspector
#
# INSTALA DE VERDAD: deja el comando en el PATH del USUARIO, sin administrador. Todo vive
# bajo %USERPROFILE%\.dotrino (Node incluido si hubo que bajarlo), así que desinstalar es
# borrar esa carpeta y quitar la entrada del PATH. En Linux/macOS:
#   curl -fsSL https://install.dotrino.com/install.sh | sh -s -- <paquete-npm> [args]
param(
  [Parameter(Position = 0)][string]$Pkg,
  [Parameter(ValueFromRemainingArguments = $true)][string[]]$Rest
)
$ErrorActionPreference = 'Stop'

# Banderas, con la misma forma que en install.sh: van ANTES del paquete.
$RunOnce = $false; $NoPath = $false; $IgnoreScripts = $false
while ($Pkg -and $Pkg.StartsWith('-')) {
  switch ($Pkg) {
    '--run-once' { $RunOnce = $true }
    '--no-path' { $NoPath = $true }
    '--ignore-scripts' { $IgnoreScripts = $true }
  }
  $Pkg = if ($Rest.Count) { $Rest[0] } else { $null }
  $Rest = if ($Rest.Count -gt 1) { $Rest[1..($Rest.Count - 1)] } else { @() }
}

if (-not $Pkg) { $Pkg = $env:DOTRINO_PKG }
if (-not $Pkg) {
  Write-Host 'usage: & ([scriptblock]::Create((irm https://install.dotrino.com/install.ps1))) <npm-package> [args]'
  Write-Host 'e.g.:  ... @dotrino/inspector'
  exit 2
}

# Cada paso se dice EN CUANTO EMPIEZA, no cuando termina: lo que hace que un instalador
# parezca colgado no es que tarde, es que tarde sin decir en qué está.
function Step($m) { Write-Host "  . $m" }

$NodeMin = 20
# El Node del bootstrap no puede ser más viejo que lo que piden los paquetes que se instalan:
# con v20.18.1 npm resolvía HACIA ATRÁS sin decir nada (`@dotrino/terminal-agent` pide
# `^20.19.0 || >=22.12.0`, y plantaba la 0.47.3 en vez de la 0.49.2). Misma constante en
# `install.sh`: si se sube aquí, se sube allí.
$NodeVer = 'v22.20.0'
$DotDir = if ($env:DOTRINO_HOME) { $env:DOTRINO_HOME } else { Join-Path $env:USERPROFILE '.dotrino' }
$BinDir = Join-Path $DotDir 'bin'          # lo ÚNICO que entra al PATH
$NpmPrefix = Join-Path $DotDir 'npm'

# NADA de comillas DOBLES en lo que se le pasa a un .exe: PowerShell no las escapa al armar
# la línea de comandos, así que `split(".")` le llegaba a node como `split(.)`, se caía, y el
# `catch` contestaba «aquí no hay Node» — con Node 24 delante. El instalador se bajaba 25 MB
# para nada y encima estrenaba un Node más viejo que el de la máquina. El partido se hace aquí.
function Test-NodeOk {
  try {
    $v = (& node -p 'process.versions.node' 2>$null | Select-Object -First 1)
    if (-not $v) { return $false }
    return ([int](($v -split '\.')[0]) -ge $NodeMin)
  } catch { return $false }
}

Write-Host "Dotrino installer - $Pkg"
$HadNode = Test-NodeOk
$NodeDir = $null
if ($HadNode) { Step "Node $(& node -p 'process.versions.node') found, using it" }
if (-not $HadNode) {
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
  $NodeDir = Join-Path $DotDir "node-$NodeVer-win-$arch"
  if (-not (Test-Path (Join-Path $NodeDir 'node.exe'))) {
    Step "Node $NodeMin+ not found - downloading Node $NodeVer (win-$arch), about 25 MB, no admin needed"
    New-Item -ItemType Directory -Force -Path $DotDir | Out-Null
    $zip = Join-Path $env:TEMP "dotrino-node-$NodeVer-$arch.zip"
    Invoke-WebRequest -Uri "https://nodejs.org/dist/$NodeVer/node-$NodeVer-win-$arch.zip" -OutFile $zip
    Step "unpacking Node into $DotDir"
    Expand-Archive -Path $zip -DestinationPath $DotDir -Force
    Remove-Item $zip -Force
  } else { Step "using the Node already downloaded in $DotDir" }
  $env:Path = "$NodeDir;$env:Path"
}

if ($Pkg -match ':') {
  $base, $ver = $Pkg -split ':', 2
  Write-Host "`"$Pkg`" is not a valid package: the version goes with @, not with :."
  Write-Host "  try:  $base@$ver"
  exit 2
}

# Los @dotrino/* salen del registro de Dotrino (el espejo de la forja), no de npmjs (2026-12-10).
$dotrinoRegistry = '--@dotrino:registry=https://dotrino-deps.s3.amazonaws.com/npm/'

# ── Lo de antes: correr y no dejar nada ─────────────────────────────────────────────
if ($RunOnce) {
  Write-Host "-> npx -y $dotrinoRegistry $Pkg $($Rest -join ' ')"
  & npx.cmd -y $dotrinoRegistry $Pkg @Rest
  exit $LASTEXITCODE
}

# ── Instalar de verdad ──────────────────────────────────────────────────────────────
# Los scripts de instalación van ACTIVADOS a propósito, al revés que en los repos del
# ecosistema (CONVENCIONES §1.1): aquí se instala un programa para USARLO, y alguno trae
# binario nativo que se elige en su `postinstall`. Con --ignore-scripts quedaría
# instalado y roto, que es peor que no instalarlo.
$scriptsFlag = if ($IgnoreScripts) { '--ignore-scripts' } else { $null }

# El nombre del paquete sin la versión (`@dotrino/x@1.2.3` -> `@dotrino/x`).
$PkgName = $Pkg -replace '(.)@[^@/]*$', '$1'

# La versión y los comandos que deja el paquete. $Root es la carpeta `node_modules` donde quedó.
# El nombre del comando lo dice el paquete, no lo adivinamos, y lo lee PowerShell: esto iba por
# `node -e` con un script lleno de comillas dobles, que es el mismo agujero que `Test-NodeOk`:
# node recibía `require(node:path)`, se caía, y el instalador terminaba con «declares no command»
# tras haber instalado bien. Un package.json que no se puede leer NO es «no declara ninguno»: se
# dice y se sale con error. Misma regla en `install.sh` (package_bins).
#
# `Bins` va SIEMPRE dentro de @(): una lista de un solo elemento que sale de una tubería se queda
# en el texto suelto, y entonces `[0]` da la primera LETRA del comando.
function Read-Package($Root) {
  try {
    $pj = Get-Content -LiteralPath (Join-Path $Root "$PkgName\package.json") -Raw | ConvertFrom-Json
    if (-not $pj) { throw 'the file is empty' }
    $names = if ($pj.bin -is [string]) { ($pj.name -split '/')[-1] } else { $pj.bin.PSObject.Properties.Name }
    return [pscustomobject]@{ Version = $pj.version; Bins = @($names | Where-Object { $_ }) }
  } catch {
    Write-Host "installed, but the package.json of $PkgName cannot be read back from ${Root}: $($_.Exception.Message)"
    exit 1
  }
}

# ¿YA ESTÁ INSTALADO EN OTRO SITIO? Igual que en install.sh: el npm del PATH puede tener el
# paquete en SU carpeta global, y una segunda copia aquí deja dos versiones del mismo
# comando. Se actualiza la copia que el PATH ya usa: la de .dotrino si existe (avisando de
# la otra); si no, la del npm global cuando se puede escribir ahí; si no, se instala aquí.
$InstallGlobal = $false
if ($HadNode) {
  $gPrefix = (& npm.cmd prefix -g 2>$null | Select-Object -First 1)
  $gRoot = (& npm.cmd root -g 2>$null | Select-Object -First 1)
  if ($gPrefix -and ($gPrefix -ne $NpmPrefix) -and (Test-Path (Join-Path $gRoot "$PkgName\package.json"))) {
    if (Test-Path (Join-Path $NpmPrefix "node_modules\$PkgName\package.json")) {
      Write-Host "  ! $PkgName is installed twice: in $NpmPrefix (the one your PATH runs) and in $gPrefix."
      Write-Host "    Updating the first. To remove the other:  npm uninstall -g $PkgName"
    } else {
      $writable = $true
      try { $probe = Join-Path $gRoot ".dotrino-write-test"; [IO.File]::WriteAllText($probe, ''); Remove-Item $probe -Force } catch { $writable = $false }
      if ($writable) {
        Step "$PkgName is already installed in $gPrefix - updating that one instead of adding a second copy"
        $InstallGlobal = $true
      } else {
        Write-Host "  ! $PkgName is also installed in $gPrefix, which needs an administrator to change."
        Write-Host "    Installing in $DotDir, which goes first in your PATH."
      }
    }
  }
}
if ($InstallGlobal) {
  if ($scriptsFlag) { & npm.cmd install -g $dotrinoRegistry $scriptsFlag $Pkg } else { & npm.cmd install -g $dotrinoRegistry $Pkg }
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  Write-Host ''
  Write-Host "Updated $PkgName in $gPrefix. Nothing was added under $DotDir and your PATH was left untouched."
  Write-Host 'To update it later, run this same command again.'
  if (-not $Rest -or $Rest.Count -eq 0) { exit 0 }
  $first = (Read-Package $gRoot).Bins | Select-Object -First 1
  if (-not $first) { exit 0 }
  Write-Host "-> $first $($Rest -join ' ')"
  & (Join-Path $gPrefix "$first.cmd") @Rest
  exit $LASTEXITCODE
}
New-Item -ItemType Directory -Force -Path $BinDir, $NpmPrefix | Out-Null

# npm SIN silenciar: la instalación puede tardar bastante la primera vez y una ventana sin
# una sola línea se lee como un cuelgue.
Step "installing $Pkg into $DotDir (no admin) - the first time this can take a minute"
if ($scriptsFlag) { & npm.cmd install -g --prefix "$NpmPrefix" $dotrinoRegistry $scriptsFlag $Pkg }
else { & npm.cmd install -g --prefix "$NpmPrefix" $dotrinoRegistry $Pkg }
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$package = Read-Package (Join-Path $NpmPrefix 'node_modules')
$installed = $package.Version
$bins = $package.Bins
if (-not $bins) {
  Write-Host "installed, but $PkgName declares no command. Nothing to put in the PATH."
  exit 0
}

# En Windows npm deja los shims (.cmd/.ps1) en la RAÍZ del prefijo, y hay que llevarlos al
# único directorio que va al PATH. NO se pueden COPIAR: el shim de npm busca el script con
# `%~dp0\node_modules\…`, o sea relativo a DONDE ESTÁ, así que la copia en `bin` apunta a un
# `bin\node_modules` que no existe y el comando muere con MODULE_NOT_FOUND. (En `install.sh`
# no pasa porque allí se hace `ln -sf` y un enlace a un enlace resuelve al destino real;
# Windows no tiene enlaces sin administrador.) Se escribe un REENVIADOR por extensión, con la
# ruta relativa a `bin` para que mover `~/.dotrino` entero siga funcionando.
Step "pointing $($bins -join ' ') from $BinDir at the install"
foreach ($b in $bins) {
  if (Test-Path (Join-Path $NpmPrefix "$b.cmd")) {
    Set-Content -LiteralPath (Join-Path $BinDir "$b.cmd") -Encoding ASCII -Value @(
      '@ECHO OFF', "`"%~dp0..\npm\$b.cmd`" %*")
  }
  if (Test-Path (Join-Path $NpmPrefix "$b.ps1")) {
    Set-Content -LiteralPath (Join-Path $BinDir "$b.ps1") -Encoding UTF8 -Value @(
      "& `"`$PSScriptRoot\..\npm\$b.ps1`" @args", 'exit $LASTEXITCODE')
  }
  # El de sin extensión es para Git Bash / MSYS, que no mira los `.cmd`.
  if (Test-Path (Join-Path $NpmPrefix $b)) {
    Set-Content -LiteralPath (Join-Path $BinDir $b) -Encoding ASCII -Value @(
      '#!/bin/sh', "exec `"`$(dirname `"`$0`")/../npm/$b`" `"`$@`"")
  }
}
if ($NodeDir -and (Test-Path $NodeDir)) {
  Step "copying node, npm and npx there too (the command needs an interpreter)"
  foreach ($n in @('node.exe', 'npm.cmd', 'npx.cmd')) {
    $src = Join-Path $NodeDir $n
    if (Test-Path $src) { Copy-Item $src (Join-Path $BinDir $n) -Force }
  }
}

# ── El PATH del usuario, una sola vez y diciéndolo ──────────────────────────────────
$added = $false
if (-not $NoPath) {
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if ($userPath -notlike "*$BinDir*") {                      # idempotente
    $newPath = if ($userPath) { "$BinDir;$userPath" } else { $BinDir }
    [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
    Step "added to your user PATH"
    $added = $true
  }
}

Write-Host ''
# QUÉ versión quedó, no solo que quedó algo: npm resuelve hacia atrás en silencio cuando el
# Node de la máquina no llega a lo que pide el paquete, y así es como esto pasó desapercibido.
Write-Host "Installed: $PkgName$(if ($installed) { " $installed" }) - command: $($bins -join ' ')"
if ($added) {
  Write-Host "Added to your user PATH. A NEW window will find it. In this one:"
  Write-Host "  `$env:Path = `"$BinDir;`$env:Path`""
} else {
  Write-Host 'Your PATH already had it (or --no-path was used). If needed, add:'
  Write-Host "  `$env:Path = `"$BinDir;`$env:Path`""
}
Write-Host 'To update it later, run this same command again.'
Write-Host ''

# Sin argumentos NO se arranca la herramienta: muchas se quedan corriendo (un servidor,
# un agente, una UI) y el usuario, que pidió «instálame esto», ve una ventana parada sin
# haber pedido arrancar nada. Con argumentos sí, porque ahí pidió una acción concreta.
$env:Path = "$BinDir;$env:Path"
$first = $bins[0]
if (-not $Rest -or $Rest.Count -eq 0) {
  Write-Host "Now run it whenever you want:  $first"
  exit 0
}
Write-Host "-> $first $($Rest -join ' ')"
& (Join-Path $BinDir "$first.cmd") @Rest
exit $LASTEXITCODE
