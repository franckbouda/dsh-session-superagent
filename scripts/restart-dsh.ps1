# Redémarrage manuel de DSH sous Windows, réservé à la personne qui exploite le profil.
# La vérification préalable contrôle la version et copie le fichier d’état avant tout arrêt.
# Exemple de simulation depuis PowerShell
#   .\scripts\restart-dsh.ps1 -Exe "C:\Applications\DeepSeek Harness.exe" -WhatIf

param(
  [Parameter(Mandatory = $true)][string]$Exe,
  [string]$ProfileName = 'desktop-web-test',
  [int]$Port = 55196,
  [switch]$WhatIf,
  [int]$WaitSeconds = 45
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$DshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$StateFile = Join-Path $DshHome 'state\session-superagent\watchers.json'

# 1. Vérifier le port et les versions.
if (-not (Test-Path -LiteralPath $Exe -PathType Leaf)) { throw "Exécutable introuvable : $Exe" }
$Exe = (Resolve-Path -LiteralPath $Exe).Path
$listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $listener) { throw "Aucun processus sur le port $Port. Vérifiez que DSH est en cours de fonctionnement." }
$oldPid = [int]$listener.OwningProcess
$oldProc = Get-Process -Id $oldPid -ErrorAction SilentlyContinue
if (-not $oldProc -or $oldProc.Path -ne $Exe) { throw "Le processus $oldPid ne correspond pas à $Exe. Arrêt annulé." }

$pluginPkg = Join-Path $DshHome "profiles\$ProfileName\node_modules\dabou-dsh-superagent\package.json"
$repoPkg   = Join-Path $RepoRoot 'package.json'
$pluginVer = if (Test-Path -LiteralPath $pluginPkg) { (Get-Content -LiteralPath $pluginPkg -Raw | ConvertFrom-Json).version } else { '(absent)' }
$repoVer   = (Get-Content -LiteralPath $repoPkg -Raw | ConvertFrom-Json).version
if ($pluginVer -ne $repoVer) {
  throw "Version du plugin $pluginVer différente de celle du dépôt $repoVer. Vérifiez le profil avant de redémarrer."
}

Write-Output "Vérifications réussies"
Write-Output "  Exécutable : $Exe"
Write-Output "  PID actuel   : ${oldPid} (démarré le $($oldProc.StartTime))"
Write-Output "  Version du plugin   : ${pluginVer} (identique au dépôt)"

# 2. Sauvegarder l’état.
$stamp  = Get-Date -Format 'yyyyMMdd-HHmmss'
$Backup = Join-Path $DshHome "state-backup-$stamp"
if (Test-Path -LiteralPath $StateFile) {
  New-Item -ItemType Directory -Path $Backup -Force | Out-Null
  Copy-Item -LiteralPath $StateFile -Destination $Backup -Force
  $h1 = (Get-FileHash -LiteralPath $StateFile -Algorithm SHA256).Hash
  $h2 = (Get-FileHash -LiteralPath (Join-Path $Backup 'watchers.json') -Algorithm SHA256).Hash
  if ($h1 -ne $h2) { throw 'Les empreintes de la sauvegarde diffèrent. Annulation.' }
  Write-Output "  Sauvegarde   : $Backup (SHA256 $($h1.Substring(0,12))…)"
} else {
  Write-Output '  Sauvegarde   : aucun état à sauvegarder'
}

if ($WhatIf) {
  Write-Output ''
  Write-Output '===== -WhatIf — vérification sans arrêt du processus ====='
  Write-Output "Un lancement sans -WhatIf arrêterait le processus $oldPid avant de relancer le même exécutable."
  exit 0
}

# 3. Arrêter uniquement le processus vérifié.
Write-Output ''
Write-Output "Arrêt du processus $oldPid …"
Stop-Process -Id $oldPid -Force
$deadline = (Get-Date).AddSeconds(20)
while ((Get-Process -Id $oldPid -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 300
}
if (Get-Process -Id $oldPid -ErrorAction SilentlyContinue) { throw "PID $oldPid toujours actif. Relance annulée." }
Write-Output 'Processus arrêté'

# 4. Relancer le même exécutable.
Write-Output 'Redémarrage …'
Start-Process -FilePath $Exe -WorkingDirectory (Split-Path -Parent $Exe)

# 5. Contrôler la date de démarrage et le chemin du nouveau processus.
$pluginMtime = if (Test-Path -LiteralPath $pluginPkg) { (Get-Item -LiteralPath $pluginPkg).LastWriteTime } else { Get-Date }
$ok = $false
$newProc = $null
$deadline = (Get-Date).AddSeconds($WaitSeconds)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 2
  $newProc = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue |
    Where-Object { $_.Id -ne $oldPid -and $_.Path -eq $Exe } |
    Sort-Object StartTime -Descending |
    Select-Object -First 1
  if ($newProc -and $newProc.StartTime -gt $pluginMtime) { $ok = $true; break }
}

Write-Output ''
if ($ok) {
  Write-Output '===== Redémarrage terminé ====='
  Write-Output "  Nouveau PID : $($newProc.Id) (démarré le $($newProc.StartTime))"
  Write-Output "  Plugin : ${pluginVer} (modifié le ${pluginMtime})"
  Write-Output '  Le processus a démarré après la mise à jour. Confirmez la version chargée avec watch_doctor.'
} else {
  Write-Output '===== Démarrage demandé, version à confirmer ====='
  Write-Output '  Le démarrage peut prendre plus de temps. Vérification manuelle :'
  Write-Output "    Get-Process -Name 'DeepSeek Harness' | Select-Object Id,StartTime"
  Write-Output "    Dernière modification du plugin = $pluginMtime"
  Write-Output '  Vérifiez la version réellement chargée avec watch_doctor.'
}

Write-Output ''
Write-Output "Interface : http://127.0.0.1:$Port"
Write-Output ''
if (Test-Path -LiteralPath (Join-Path $Backup 'watchers.json')) {
  Write-Output 'Retour arrière pour restaurer les veilles sauvegardées avant le redémarrage :'
  Write-Output ("  Copy-Item -LiteralPath '" + (Join-Path $Backup 'watchers.json') + "' -Destination '" + $StateFile + "' -Force")
}
