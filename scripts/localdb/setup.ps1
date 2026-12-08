# One-time, repeatable setup of the LOCAL PostgreSQL 17 used for the tests and the deploy rehearsal.
#   powershell -ExecutionPolicy Bypass -File scripts\localdb\setup.ps1   [-Rewrite]
# Creates the databases kadence_test and kadence_rehearsal if absent, applies scripts\localdb\setup.sql to
# each (roles, realtime.send stub), applies setup-default-privileges.sql to kadence_test ONLY and only while it
# has no _prisma_migrations table, and writes .env.localdb and .env.localdb.rehearsal
# (gitignored) unless they exist. -Rewrite regenerates them (new secrets, new password).
# The password is typed into a hidden prompt and written only into those two files. Nothing is printed
# about it. Uses ONLY the PostgreSQL 17 tools by full path, never the ones on PATH (an 18 is installed too).
# Does not touch .env, any Supabase project or the migrations.
param([switch]$Rewrite)

$ErrorActionPreference = "Stop"
$Bin = "C:\Program Files\PostgreSQL\17\bin"
$Psql = Join-Path $Bin "psql.exe"
if (-not (Test-Path $Psql)) { throw "PostgreSQL 17 psql not found at $Psql" }
$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$SqlFile = Join-Path $PSScriptRoot "setup.sql"
if (-not (Test-Path $SqlFile)) { throw "setup.sql not found next to this script" }
$PrivilegesFile = Join-Path $PSScriptRoot "setup-default-privileges.sql"
if (-not (Test-Path $PrivilegesFile)) { throw "setup-default-privileges.sql not found next to this script" }
$Dbs = @(
  @{ Name = "kadence_test";      File = ".env.localdb" },
  @{ Name = "kadence_rehearsal"; File = ".env.localdb.rehearsal" }
)

function Invoke-LocalPsql {
  param([string]$Database, [string[]]$PsqlArguments)
  $out = & $Psql -X -w -v ON_ERROR_STOP=1 -d $Database @PsqlArguments
  if ($LASTEXITCODE -ne 0) { throw "psql failed on database '$Database' (exit $LASTEXITCODE)" }
  return $out
}
function New-Base64Secret { $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b) }
function New-HexSecret { $b = New-Object byte[] 16; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); -join ($b | ForEach-Object { $_.ToString("x2") }) }

$secure = Read-Host "Local postgres password (user postgres, localhost:5432)" -AsSecureString
$plain = [System.Net.NetworkCredential]::new("", $secure).Password
$env:PGHOST = "localhost"; $env:PGPORT = "5432"; $env:PGUSER = "postgres"; $env:PGPASSWORD = $plain
try {
  $num = [int](("" + (Invoke-LocalPsql "postgres" @("-At", "-c", "SHOW server_version_num"))).Trim())
  if ($num -lt 170000 -or $num -ge 180000) { throw "the server on localhost:5432 is version number $num, not PostgreSQL 17" }
  Write-Host ("server: " + (("" + (Invoke-LocalPsql "postgres" @("-At", "-c", "SELECT version()"))).Trim()))

  $enc = [uri]::EscapeDataString($plain)
  foreach ($db in $Dbs) {
    $exists = ("" + (Invoke-LocalPsql "postgres" @("-At", "-c", "SELECT 1 FROM pg_database WHERE datname = '$($db.Name)'"))).Trim()
    if ($exists -ne "1") {
      Invoke-LocalPsql "postgres" @("-q", "-c", "CREATE DATABASE $($db.Name) ENCODING 'UTF8' TEMPLATE template0") | Out-Null
      Write-Host "created database $($db.Name)"
    } else { Write-Host "database $($db.Name) exists" }
    # Sessions in UTC like Supabase (initdb copies the machine's zone, here Africa/Casablanca, into
    # postgresql.conf). The app also asks for UTC per connection (lib/db-session.ts); this covers psql,
    # pg_dump/pg_restore and any client that does not. Idempotent.
    Invoke-LocalPsql "postgres" @("-q", "-c", "ALTER DATABASE $($db.Name) SET timezone = 'UTC'") | Out-Null
    Invoke-LocalPsql $db.Name @("-q", "-f", $SqlFile) | Out-Null
    if ($db.Name -eq "kadence_test") {
      $migrated = ("" + (Invoke-LocalPsql $db.Name @("-At", "-c", "SELECT to_regclass('public._prisma_migrations') IS NOT NULL"))).Trim()
      if ($migrated -eq "t") { Write-Host "  already migrated: default privileges left as they are" }
      else { Invoke-LocalPsql $db.Name @("-q", "-f", $PrivilegesFile) | Out-Null; Write-Host "  default privileges applied" }
    }
    Write-Host ("  " + (("" + (Invoke-LocalPsql $db.Name @("-At", "-F", " ", "-c", "SELECT 'encoding=' || pg_encoding_to_char(encoding), 'collate=' || datcollate, 'ctype=' || datctype FROM pg_database WHERE datname = current_database()"))).Trim()))

    $path = Join-Path $Root $db.File
    if ((Test-Path $path) -and -not $Rewrite) { Write-Host "  $($db.File) kept (use -Rewrite to regenerate)"; continue }
    $url = "postgresql://postgres:$enc@localhost:5432/$($db.Name)"
    # The DEV Blob store's token (kadence-dev), copied as one line from .env (read only; never printed),
    # so local runs keep the same names as .env (with-localdb requires it). Empty when .env has none.
    $blobLine = Get-Content (Join-Path $Root ".env") -ErrorAction SilentlyContinue | Where-Object { $_ -match '^BLOB_READ_WRITE_TOKEN=' } | Select-Object -First 1
    if (-not $blobLine) { $blobLine = "BLOB_READ_WRITE_TOKEN=" }
    $lines = @(
      "# LOCAL database only (scripts/localdb/setup.ps1). Gitignored. Used through scripts/with-localdb.ts.",
      "# Mirrors the names in .env; the Supabase values are dummies on purpose.",
      "DATABASE_URL=$url",
      "DIRECT_URL=$url",
      "BETTER_AUTH_SECRET=$(New-Base64Secret)",
      "BETTER_AUTH_URL=http://localhost:3100",
      "NEXT_PUBLIC_SUPABASE_URL=http://localhost:54321",
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_local_dummy_not_a_real_key",
      "DEMO_PASSWORD=$(New-HexSecret)",
      "NEXT_PUBLIC_CONTACT_NAME=",
      "NEXT_PUBLIC_CONTACT_EMAIL=",
      "NEXT_PUBLIC_CONTACT_PHONE=",
      "NEXT_PUBLIC_CONTACT_WHATSAPP=",
      "NEXT_PUBLIC_PORTFOLIO_URL=",
      $blobLine
    )
    [IO.File]::WriteAllText($path, (($lines -join "`n") + "`n"), (New-Object Text.UTF8Encoding($false)))
    Write-Host "  wrote $($db.File)"
  }
  Write-Host "Done. Check with: npx tsx scripts/with-localdb.ts --check"
} finally {
  Remove-Item Env:PGHOST, Env:PGPORT, Env:PGUSER, Env:PGPASSWORD -ErrorAction SilentlyContinue
  $plain = $null; $enc = $null; $secure = $null
}
