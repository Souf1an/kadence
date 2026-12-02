# FALLBACK for a bad migration: empties schema public and restores a dump made by dump-prod.ps1, in ONE
# transaction. EVERYTHING written after the dump is LOST. When to use it: DEPLOY.md section R8.
#   Production (run it yourself, in a PowerShell window you close afterwards):
#     powershell -ExecutionPolicy Bypass -File scripts\localdb\fallback-restore.ps1 -Dump <file>
#   Local rehearsal on kadence_rehearsal (connection from .env.localdb.rehearsal):
#     powershell -ExecutionPolicy Bypass -File scripts\localdb\fallback-restore.ps1 -Dump <file> -Rehearsal [-Yes]
#
#   TEST on the DEV Supabase project (wipes dev's public schema and restores a dev dump):
#     powershell -ExecutionPolicy Bypass -File scripts\localdb\fallback-restore.ps1 -Dump <dev-public-*.dump> -DevTest [-Yes]
# -DevTest reads DIRECT_URL from .env (no prompt) and runs ONLY if DIRECT_URL, DATABASE_URL and
# NEXT_PUBLIC_SUPABASE_URL in .env all name the same project (a .env holding one production value is refused),
# and only with a file named dev-public-*.dump.
#
# Production mode prompts for the SESSION pooler URL (hidden; port 5432, never 6543 or the direct host), refuses
# the DEV project (ref read from .env), prints the MASKED ref and how many migrations the target has applied, and
# writes only after you type "yes". -Yes is refused there. -Dump is required: no "newest file" default.
# Restored from the archive: everything EXCEPT the schema itself, the schema's comment and ACL (the schema is
# kept) and supabase_admin's default privileges (they survive the drops, and postgres cannot set them on
# Supabase). The generated SQL holds password hashes and session tokens: it is a temp file, deleted at the end.
# Rehearsed locally and on Supabase DEV (2 Dec 2026), never on production. It locks every table until it commits
# (about a minute on dev from home): for a real emergency only.
param([Parameter(Mandatory = $true)][string]$Dump, [switch]$Rehearsal, [switch]$DevTest, [switch]$Yes)

$ErrorActionPreference = "Stop"
$Bin = "C:\Program Files\PostgreSQL\17\bin"
$Psql = Join-Path $Bin "psql.exe"
$PgRestore = Join-Path $Bin "pg_restore.exe"
$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$EmptySql = Join-Path $PSScriptRoot "empty-public.sql"
foreach ($f in $Psql, $PgRestore, $EmptySql) { if (-not (Test-Path $f)) { throw "not found: $f" } }
if (-not (Test-Path $Dump)) { throw "dump not found: $Dump" }
$Dump = (Resolve-Path $Dump).Path
if ($Dump -match '\s') { throw "the dump path must not contain spaces: $Dump" }
if ($EmptySql -match '\s') { throw "the repository path must not contain spaces" }
if ($Rehearsal -and $DevTest) { throw "choose -Rehearsal or -DevTest, not both" }
if ($Yes -and -not ($Rehearsal -or $DevTest)) { throw "-Yes is for -Rehearsal and -DevTest only: production always asks" }
if ($DevTest -and (Split-Path $Dump -Leaf) -notlike "dev-public-*.dump") { throw "-DevTest restores only a dev-public-*.dump" }

function Invoke-Native {
  param([string]$Exe, [string[]]$ToolArguments, [string]$StdoutFile, [string]$StderrFile)
  $p = Start-Process -FilePath $Exe -ArgumentList $ToolArguments -NoNewWindow -Wait -PassThru -RedirectStandardOutput $StdoutFile -RedirectStandardError $StderrFile
  return $p.ExitCode
}
function Write-Scrubbed {
  param([string]$Path, [int]$Last = 8)
  if (-not (Test-Path $Path)) { return }
  # DETAIL and CONTEXT lines can quote row data, so they are never shown.
  Get-Content $Path | Where-Object { $_ -notmatch '^(DETAIL|CONTEXT|LINE \d+):' } | Select-Object -Last $Last | ForEach-Object {
    $l = $_ -replace '\b\d{1,3}(\.\d{1,3}){3}\b', '<ip>'
    $l = $l -replace '(?i)\b[0-9a-f]{0,4}(:[0-9a-f]{0,4}){3,7}\b', '<ip>'
    $l = $l -replace 'postgres\.[A-Za-z0-9]+', 'postgres.<ref>'
    $l = $l -replace '(?i)[a-z0-9.-]+\.supabase\.(com|co)', '<host>'
    Write-Host "  $l"
  }
}
function Get-ProjectRefFromUrl {
  param([string]$Text)
  try {
    $x = [uri]$Text
    $user = [uri]::UnescapeDataString($x.UserInfo.Split(":", 2)[0])
    if ($user.StartsWith("postgres.")) { return $user.Substring(9) }
  } catch { }
  return $null
}

$stamp = [guid]::NewGuid().ToString("N")
$stdout = Join-Path $env:TEMP "fallback-$stamp.out"
$stderr = Join-Path $env:TEMP "fallback-$stamp.err"
$listFile = Join-Path $env:TEMP "fallback-$stamp.list"
$sqlFile = Join-Path $env:TEMP "fallback-$stamp.sql"
$raw = $null

function Get-Scalar {
  param([string]$Query)
  $rc = Invoke-Native $Psql @("-X", "-w", "-At", "-v", "ON_ERROR_STOP=1", "-c", ('"' + $Query + '"')) $stdout $stderr
  if ($rc -ne 0) { Write-Scrubbed $stderr; throw "psql failed (exit $rc)" }
  return (Get-Content $stdout | Select-Object -First 1)
}

try {
  if ($Rehearsal) {
    $envFile = Join-Path $Root ".env.localdb.rehearsal"
    $line = Get-Content $envFile | Where-Object { $_ -match '^DATABASE_URL=' } | Select-Object -First 1
    if (-not $line) { throw "DATABASE_URL not found in .env.localdb.rehearsal" }
    $u = [uri]($line -replace '^DATABASE_URL=', '')
    if ($u.Host -notin @("localhost", "127.0.0.1", "[::1]")) { throw "refused: the rehearsal URL host is not local" }
    $db = $u.AbsolutePath.TrimStart("/")
    if ($db -ne "kadence_rehearsal") { throw "refused: the rehearsal URL names a database other than kadence_rehearsal" }
    $parts = $u.UserInfo.Split(":", 2)
    $label = "LOCAL database $db on $($u.Host):$($u.Port)"
    $port = [string]$u.Port
  } elseif ($DevTest) {
    $values = @{}
    foreach ($l in (Get-Content (Join-Path $Root ".env"))) {
      if ($l -match '^\s*(DATABASE_URL|DIRECT_URL|NEXT_PUBLIC_SUPABASE_URL)\s*=\s*"?([^"\s]+)') { $values[$Matches[1]] = $Matches[2] }
    }
    foreach ($n in "DATABASE_URL", "DIRECT_URL", "NEXT_PUBLIC_SUPABASE_URL") { if (-not $values[$n]) { throw "$n is missing in .env" } }
    $u = [uri]$values["DIRECT_URL"]
    $ref = Get-ProjectRefFromUrl $values["DIRECT_URL"]
    $siteHost = ([uri]$values["NEXT_PUBLIC_SUPABASE_URL"]).Host
    if (-not $ref -or $ref -cne (Get-ProjectRefFromUrl $values["DATABASE_URL"]) -or $siteHost -ne "$ref.supabase.co") {
      throw "refused: DIRECT_URL, DATABASE_URL and NEXT_PUBLIC_SUPABASE_URL in .env do not name the same project"
    }
    if ($u.Port -ne 5432 -or -not $u.Host.EndsWith(".pooler.supabase.com")) { throw "refused: .env DIRECT_URL is not a session pooler URL (port 5432)" }
    $parts = $u.UserInfo.Split(":", 2)
    $db = $u.AbsolutePath.TrimStart("/"); if ($db -eq "") { $db = "postgres" }
    $label = "DEV project " + $ref.Substring(0, [Math]::Min(4, $ref.Length)) + "... (" + $ref.Length + " chars), pooler " + $u.Host.Split(".")[0] + ", database " + $db
    $port = "5432"
  } else {
    $devRefs = @()
    $devEnv = Join-Path $Root ".env"
    if (Test-Path $devEnv) {
      foreach ($l in (Get-Content $devEnv)) {
        if ($l -match '^\s*(DATABASE_URL|DIRECT_URL)\s*=\s*"?([^"\s]+)') {
          $r = Get-ProjectRefFromUrl $Matches[2]
          if ($r) { $devRefs += $r }
        }
      }
    }
    $secure = Read-Host "Production DIRECT_URL (SESSION pooler, port 5432), hidden" -AsSecureString
    $raw = ([System.Net.NetworkCredential]::new("", $secure).Password).Trim()
    try { $u = [uri]$raw } catch { throw "that is not a URL" }
    if ($u.Scheme -ne "postgresql" -and $u.Scheme -ne "postgres") { throw "the URL must start with postgresql://" }
    if ($u.Host -match '^db\.[a-z0-9]+\.supabase\.co$') { throw "that is the DIRECT host. Paste the SESSION pooler URL (port 5432)" }
    if ($u.Port -ne 5432) { throw "the URL must name port 5432 (session pooler); 6543 is the transaction pooler" }
    if (-not $u.Host.EndsWith(".pooler.supabase.com")) { throw "the host must be a Supabase pooler (*.pooler.supabase.com)" }
    $parts = $u.UserInfo.Split(":", 2)
    if ($parts.Count -ne 2 -or $parts[1] -eq "") { throw "the URL has no password" }
    $ref = Get-ProjectRefFromUrl $raw
    if (-not $ref) { throw "the user name must look like postgres.<project-ref>" }
    if ($devRefs -contains $ref) { throw "this is the DEV project (its ref equals the one in .env). Paste PRODUCTION's URL" }
    $db = $u.AbsolutePath.TrimStart("/"); if ($db -eq "") { $db = "postgres" }
    $label = "project " + $ref.Substring(0, [Math]::Min(4, $ref.Length)) + "... (" + $ref.Length + " chars), pooler " + $u.Host.Split(".")[0] + ", database " + $db
    $port = "5432"
  }

  # The archive must be readable, and the restore SQL is generated BEFORE any connection that writes.
  $rc = Invoke-Native $PgRestore @("-l", ('"' + $Dump + '"')) $stdout $stderr
  if ($rc -ne 0) { throw "pg_restore -l failed (exit $rc): the dump is not readable" }
  $toc = @(Get-Content $stdout -Encoding UTF8)
  if (@($toc | Where-Object { $_ -match ' TABLE DATA public _prisma_migrations ' }).Count -ne 1) { throw "the archive has no _prisma_migrations data: not a dump of dump-prod.ps1" }
  $skip = '^\d+; \d+ \d+ (SCHEMA - public |COMMENT - SCHEMA public |ACL - SCHEMA public |DEFAULT ACL public DEFAULT PRIVILEGES FOR [A-Z]+ supabase_admin)'
  $skipped = @($toc | Where-Object { $_ -match $skip })
  [IO.File]::WriteAllLines($listFile, [string[]]@($toc | Where-Object { $_ -notmatch $skip }), (New-Object Text.UTF8Encoding($false)))
  $rc = Invoke-Native $PgRestore @("--no-owner", "-L", ('"' + $listFile + '"'), "-f", ('"' + $sqlFile + '"'), ('"' + $Dump + '"')) $stdout $stderr
  if ($rc -ne 0) { throw "pg_restore could not generate the SQL (exit $rc)" }

  $env:PGHOST = $u.Host; $env:PGPORT = $port; $env:PGDATABASE = $db
  $env:PGUSER = [uri]::UnescapeDataString($parts[0]); $env:PGPASSWORD = [uri]::UnescapeDataString($parts[1])
  $env:PGCONNECT_TIMEOUT = "20"; $env:PGCLIENTENCODING = "UTF8"
  if (-not $Rehearsal) { $env:PGSSLMODE = "require" }

  $file = Get-Item $Dump
  Write-Host "Target: $label"
  Write-Host ("Dump:   {0} ({1:N2} MB, written {2:yyyy-MM-dd HH:mm}); {3} archive entries skipped" -f $file.Name, ($file.Length / 1MB), $file.LastWriteTime, $skipped.Count)
  if (-not $Yes) {
    if ((Read-Host 'This DROPS everything in schema public and restores the dump. Later writes are LOST. Type "yes"') -ne "yes") {
      Write-Host "Cancelled, nothing was done."; return
    }
  }

  $before = Get-Scalar "SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL"
  Write-Host "migrations applied on the target now: $before"

  $sw = [Diagnostics.Stopwatch]::StartNew()
  $rc = Invoke-Native $Psql @("-X", "-w", "-q", "-v", "ON_ERROR_STOP=1", "--single-transaction", "-f", $EmptySql, "-f", ('"' + $sqlFile + '"')) $stdout $stderr
  $sw.Stop()
  if ($rc -ne 0) {
    Write-Host "STOP: the fallback failed (psql exit $rc). It runs in one transaction: nothing should have changed. Check with 'npx prisma migrate status'."
    Write-Scrubbed $stderr
    exit 1
  }
  $tables = Get-Scalar "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'"
  $after = Get-Scalar "SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL"
  Write-Host ("fallback restore OK in {0:N1} s: {1} public tables, {2} migrations applied" -f $sw.Elapsed.TotalSeconds, $tables, $after)
  Write-Host "Next: npx prisma migrate status (the migrations made after the dump must be pending), then DEPLOY.md section 5."
} catch {
  Write-Host ("STOP: " + $_.Exception.Message)
  exit 1
} finally {
  Remove-Item Env:PGHOST, Env:PGPORT, Env:PGDATABASE, Env:PGUSER, Env:PGPASSWORD, Env:PGCONNECT_TIMEOUT, Env:PGCLIENTENCODING, Env:PGSSLMODE -ErrorAction SilentlyContinue
  Remove-Item $stdout, $stderr, $listFile, $sqlFile -Force -ErrorAction SilentlyContinue
  $raw = $null; $secure = $null; $u = $null; $parts = $null
}
