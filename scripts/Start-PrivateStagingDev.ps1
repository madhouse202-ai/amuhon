param(
  [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $repoRoot

$existing = Get-NetTCPConnection -LocalPort 3001 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($existing) {
  throw 'Port 3001 is already in use. Inspect the existing local process before continuing.'
}

$env:NODE_ENV = 'development'
$env:AMUHON_PRIVATE_DEMO = '1'
$env:STRIPE_MODE = 'test'

$preflight = @'
const { loadEnvConfig } = require('@next/env');
loadEnvConfig(process.cwd());
const e = process.env;
const result = {
  privateDemo: e.AMUHON_PRIVATE_DEMO === '1',
  stripeTest: e.STRIPE_MODE === 'test' && typeof e.STRIPE_SECRET_KEY === 'string' && e.STRIPE_SECRET_KEY.startsWith('sk_test_'),
  stagingSupabase: e.SUPABASE_URL === 'https://ahxnmkuvdpzctcwcyadl.supabase.co' && e.NEXT_PUBLIC_SUPABASE_URL === 'https://ahxnmkuvdpzctcwcyadl.supabase.co',
  serviceCredentialPresent: typeof e.SUPABASE_SECRET_KEY === 'string' && /^sb_secret_[A-Za-z0-9_-]+$/.test(e.SUPABASE_SECRET_KEY),
};
process.stdout.write(JSON.stringify(result));
'@
$checkJson = & node -e $preflight
if ($LASTEXITCODE -ne 0) { throw 'Private staging configuration check failed.' }
$check = $checkJson | ConvertFrom-Json
if (-not ($check.privateDemo -and $check.stripeTest -and $check.stagingSupabase -and $check.serviceCredentialPresent)) {
  throw 'Private mode, Stripe test mode, staging Supabase, or service credential configuration did not pass. No server was started.'
}

Write-Host 'Starting the owner-only development server at http://127.0.0.1:3001'
Write-Host 'Configuration check passed. Secret values were not displayed.'
if (-not $NoBrowser) { Start-Process 'http://127.0.0.1:3001/admin' }
& npm.cmd run dev -- --hostname 127.0.0.1 --port 3001
exit $LASTEXITCODE
