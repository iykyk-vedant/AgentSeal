$ErrorActionPreference = 'Stop'
$encrypted = Get-Content -Raw 'apps/api/.env.owner-password'
$secure = ConvertTo-SecureString $encrypted
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
$plain = $null
try {
  $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
  Set-Clipboard -Value $plain
  Write-Output 'Owner password copied to clipboard. Paste it into the local sign-in form, then clear the clipboard.'
} finally {
  $plain = $null
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
  $secure.Dispose()
}
