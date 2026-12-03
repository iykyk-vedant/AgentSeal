$ErrorActionPreference = 'Stop'
$securePassword = Read-Host -Prompt 'Enter a new initial owner password (hidden; minimum 12 characters)' -AsSecureString
$passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
$plainPassword = $null
try {
  $plainPassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)
  if ($plainPassword.Length -lt 12 -or $plainPassword.Length -gt 1024) {
    throw 'Password must be between 12 and 1024 characters.'
  }
  $env:AGENTSEAL_BOOTSTRAP_PASSWORD = $plainPassword
  node --env-file=apps/api/.env --import tsx .agentseal/evidence/NEON/bootstrap-owner.mjs
  if ($LASTEXITCODE -ne 0) { throw 'Initial owner provisioning failed; see the safe error above.' }
} finally {
  Remove-Item Env:AGENTSEAL_BOOTSTRAP_PASSWORD -ErrorAction SilentlyContinue
  $plainPassword = $null
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
}
