# Rebuilds the LOCAL database kadence_rehearsal from a production dump (made by dump-prod.ps1).
#   powershell -ExecutionPolicy Bypass -File scripts\localdb\restore-rehearsal.ps1 [-Dump <file>] [-Yes]
# Default dump: the newest prod-public-*.dump in C:\Users\soufi\Desktop\kadence-handoff.
#
# LOCAL ONLY: it takes the connection from .env.localdb.rehearsal, refuses unless that URL is local and names
# exactly kadence_rehearsal (no other database name is ever dropped), and never reads a production URL.
# Steps: DROP DATABASE kadence_rehearsal (WITH FORCE) -> CREATE (UTF8, as setup.ps1) -> scripts\localdb\setup.sql
# -> PostgreSQL 17 pg_restore (full path, never PATH) -> check. Prints timings for the DEPLOY.md R4 table.
#
# OWNERS AND PRIVILEGES (the decision): the archive keeps both. Restore uses --no-owner, so every object is
# owned by the local postgres user (the owners are postgres on Supabase too; none of them matters locally).
# Privileges are KEPT and come from the dump ALONE (setup.sql grants nothing; never run
# setup-default-privileges.sql here), so the privilege migrations act on production's real ACLs, whatever they
# are. The three API roles exist from setup.sql. Any
# OTHER role the archive mentions is found from pg_restore's own "role X does not exist" errors and created as
# a NOLOGIN stub, then the restore is repeated (at most 3 repeats). Any other restore error stops the script.
param([string]$Dump, [switch]$Yes)

$ErrorActionPreference = "Stop"
$Bin = "C:\Program Files\PostgreSQL\17\bin"
$Psql = Join-Path $Bin "psql.exe"
$PgRestore = Join-Path $Bin "pg_restore.exe"
$HandoffDir = "C:\Users\soufi\Desktop\kadence-handoff"
$Target = "kadence_rehearsal"
$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$SetupSql = Join-Path $PSScriptRoot "setup.sql"
$EnvFile = Join-Path $Root ".env.localdb.rehearsal"
foreach ($f in $Psql, $PgRestore, $SetupSql, $EnvFile) { if (-not (Test-Path $f)) { throw "not found: $f (run scripts\localdb\setup.ps1 first for the env file)" } }

function Invoke-Native {
  param([string]$Exe, [string[]]$ToolArguments, [string]$StdoutFile, [string]$StderrFile)
  $p = Start-Process -FilePath $Exe -ArgumentList $ToolArguments -NoNewWindow -Wait -PassThru -RedirectStandardOutput $StdoutFile -RedirectStandardError $StderrFile
  return $p.ExitCode
}

# Local connection, from the env file; refuse anything that is not local kadence_rehearsal.
$line = Get-Content $EnvFile | Where-Object { $_ -match '^DATABASE_URL=' } | Select-Object -First 1
if (-not $line) { throw "DATABASE_URL not found in .env.localdb.rehearsal" }
$u = [uri]($line -replace '^DATABASE_URL=', '')
if ($u.Host -notin @("localhost", "127.0.0.1", "[::1]")) { throw "refused: the rehearsal URL host is not local" }
if ($u.AbsolutePath.TrimStart("/") -ne $Target) { throw "refused: the rehearsal URL names a database other than $Target" }
$parts = $u.UserInfo.Split(":", 2)

if (-not $Dump) {
  $newest = Get-ChildItem $HandoffDir -Filter "prod-public-*.dump" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $newest) { throw "no prod-public-*.dump in $HandoffDir (run dump-prod.ps1 first)" }
  $Dump = $newest.FullName
}
if (-not (Test-Path $Dump)) { throw "dump not found: $Dump" }
if ($Dump -match '\s') { throw "the dump path must not contain spaces: $Dump" }
$mb = (Get-Item $Dump).Length / 1MB
Write-Host ("Dump: {0} ({1:N2} MB). Target: LOCAL database {2} on {3}:{4}" -f (Split-Path $Dump -Leaf), $mb, $Target, $u.Host, $u.Port)
if (-not $Yes) { if ((Read-Host "This DROPS and recreates the local database $Target. Type yes") -ne "yes") { Write-Host "Cancelled, nothing was done."; return } }

$stamp = Get-Date -Format "yyyyMMdd-HHmm"
$log = Join-Path $HandoffDir "restore-$stamp.log"
$stdout = Join-Path $env:TEMP ("restore-" + [guid]::NewGuid().ToString("N") + ".out")
$stderr = Join-Path $env:TEMP ("restore-" + [guid]::NewGuid().ToString("N") + ".err")
$env:PGHOST = "localhost"; $env:PGPORT = [string]$u.Port; $env:PGUSER = [uri]::UnescapeDataString($parts[0])
$env:PGPASSWORD = [uri]::UnescapeDataString($parts[1])
$timings = [ordered]@{}

function Invoke-Psql {
  param([string]$Database, [string[]]$PsqlArguments)
  $rc = Invoke-Native $Psql (@("-X", "-w", "-q", "-v", "ON_ERROR_STOP=1", "-d", $Database) + $PsqlArguments) $stdout $stderr
  if ($rc -ne 0) { Get-Content $stderr | Select-Object -Last 8 | ForEach-Object { Write-Host "  $_" }; throw "psql failed on $Database (exit $rc)" }
  return @(Get-Content $stdout)
}
function Reset-Database {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  Invoke-Psql "postgres" @("-c", "`"DROP DATABASE IF EXISTS $Target WITH (FORCE)`"") | Out-Null
  Invoke-Psql "postgres" @("-c", "`"CREATE DATABASE $Target ENCODING 'UTF8' TEMPLATE template0`"") | Out-Null
  Invoke-Psql "postgres" @("-c", "`"ALTER DATABASE $Target SET timezone = 'UTC'`"") | Out-Null   # UTC sessions, as setup.ps1
  Invoke-Psql $Target @("-f", ('"' + $SetupSql + '"')) | Out-Null
  $sw.Stop(); return $sw.Elapsed.TotalSeconds
}

$listFile = Join-Path $env:TEMP ("restore-" + [guid]::NewGuid().ToString("N") + ".list")

try {
  # The archive creates schema "public", which every new database already has. Restore from a table of
  # contents without that ONE creation entry; its COMMENT and ACL entries stay. Nothing is ignored.
  $rc = Invoke-Native $PgRestore @("-l", ('"' + $Dump + '"')) $stdout $stderr
  if ($rc -ne 0) { throw "pg_restore -l failed (exit $rc)" }
  $toc = @(Get-Content $stdout -Encoding UTF8)
  $schemaEntry = '^\d+; \d+ \d+ SCHEMA - public '
  $removed = @($toc | Where-Object { $_ -match $schemaEntry }).Count
  if ($removed -gt 1) { throw "expected at most one 'SCHEMA - public' entry in the archive, found $removed" }
  [IO.File]::WriteAllLines($listFile, [string[]]@($toc | Where-Object { $_ -notmatch $schemaEntry }), (New-Object Text.UTF8Encoding($false)))
  Write-Host "restore list: $removed 'SCHEMA - public' creation entry removed"

  $stubs = @()
  $done = $false
  for ($attempt = 1; $attempt -le 4 -and -not $done; $attempt++) {
    $timings["drop+create+setup (pass $attempt)"] = Reset-Database
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $rc = Invoke-Native $PgRestore @("--no-owner", "-w", "-d", $Target, "-L", ('"' + $listFile + '"'), ('"' + $Dump + '"')) $stdout $stderr
    $sw.Stop(); $timings["pg_restore (pass $attempt)"] = $sw.Elapsed.TotalSeconds
    Copy-Item $stderr $log -Force
    $errors = @(Get-Content $stderr | Where-Object { $_ -like "pg_restore: error:*" })
    if ($rc -eq 0 -and $errors.Count -eq 0) { $done = $true; break }
    $roleMisses = @($errors | ForEach-Object { if ($_ -match 'role "([^"]+)" does not exist') { $Matches[1] } } | Sort-Object -Unique)
    $other = @($errors | Where-Object { $_ -notmatch 'role "[^"]+" does not exist' })
    if ($other.Count -gt 0) {
      Write-Host "STOP: pg_restore reported $($other.Count) error(s) that are not missing roles (log: $log). First lines:"
      $other | Select-Object -First 6 | ForEach-Object { Write-Host "  $_" }
      exit 1
    }
    if ($roleMisses.Count -eq 0 -or $attempt -ge 4) { Write-Host "STOP: restore still failing after $attempt pass(es) (log: $log)"; exit 1 }
    foreach ($r in $roleMisses) {
      if ($r -notmatch '^[A-Za-z0-9_]+$') { throw "unexpected role name in the dump: $r" }
      Invoke-Psql "postgres" @("-c", "`"CREATE ROLE $r NOLOGIN`"") | Out-Null
      $stubs += $r; Write-Host "stub role created: $r (named by the dump; repeating the restore)"
    }
  }

  $tables = (Invoke-Psql $Target @("-At", "-c", "`"SELECT count(*) FROM pg_tables WHERE schemaname = 'public'`"") | Select-Object -First 1)
  $mig = (Invoke-Psql $Target @("-At", "-c", "`"SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL`"") | Select-Object -First 1)
  $rls = (Invoke-Psql $Target @("-At", "-c", "`"SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' AND NOT rowsecurity`"") | Select-Object -First 1)
  Write-Host "restore OK into $Target"
  Write-Host "  public tables: $tables; migrations recorded as applied: $mig; tables without RLS (excluding _prisma_migrations): $rls"
  Write-Host ("  stub roles created: " + $(if ($stubs.Count) { $stubs -join ", " } else { "none" }))
  Write-Host "  timings (seconds), for the DEPLOY.md R4 table:"
  $timings.GetEnumerator() | ForEach-Object { Write-Host ("    {0}: {1:N1}" -f $_.Key, $_.Value) }
  Write-Host "  restore log: $log"
  Write-Host "Next: npx tsx scripts/with-localdb.ts --target rehearsal -- npx prisma migrate status"
} finally {
  Remove-Item Env:PGHOST, Env:PGPORT, Env:PGUSER, Env:PGPASSWORD -ErrorAction SilentlyContinue
  Remove-Item $stdout, $stderr, $listFile -Force -ErrorAction SilentlyContinue
  $parts = $null; $u = $null
}
