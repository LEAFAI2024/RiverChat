[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$TlsDirectory,
  [Parameter(Mandatory = $true)]
  [string]$OpenSslImage
)

$ErrorActionPreference = 'Stop'
$target = [System.IO.Path]::GetFullPath($TlsDirectory)
if (-not [System.IO.Path]::IsPathFullyQualified($TlsDirectory) -or
    [System.IO.Path]::GetPathRoot($target) -eq [System.IO.Path]::GetPathRoot($env:SystemRoot)) {
  throw 'EMAIL_CALLBACK_REQUIRES_NON_SYSTEM_ABSOLUTE_DIRECTORY'
}
if ($OpenSslImage -notmatch '^sha256:[a-f0-9]{64}$') {
  throw 'EMAIL_CALLBACK_REQUIRES_PINNED_LOCAL_IMAGE'
}
if (Test-Path -LiteralPath $target) {
  $directory = Get-Item -Force -LiteralPath $target
  if (-not $directory.PSIsContainer -or
      ($directory.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0 -or
      @(Get-ChildItem -Force -LiteralPath $target).Count -ne 0) {
    throw 'EMAIL_CALLBACK_TLS_DIRECTORY_MUST_BE_EMPTY'
  }
} else {
  New-Item -ItemType Directory -Path $target | Out-Null
}
$acl = New-Object System.Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true, $false)
$currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
foreach ($sid in @($currentUser, [System.Security.Principal.SecurityIdentifier]'S-1-5-18',
    [System.Security.Principal.SecurityIdentifier]'S-1-5-32-544')) {
  $rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
    $sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'
  )
  $acl.AddAccessRule($rule)
}
Set-Acl -LiteralPath $target -AclObject $acl

# These are deployment credentials. They stay in the explicitly selected private directory.
$script = @'
set -eu
umask 077
openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -sha256 \
  -subj /CN=LEAF-Email-Callback-CA \
  -addext basicConstraints=critical,CA:TRUE \
  -addext keyUsage=critical,keyCertSign,cRLSign \
  -keyout /certs/ca.key -out /certs/ca.crt
openssl req -new -newkey rsa:3072 -nodes -sha256 \
  -subj /CN=email-callback -keyout /certs/tls.key -out /certs/tls.csr
printf '%s\n' 'subjectAltName=DNS:email-callback' 'extendedKeyUsage=serverAuth' \
  'keyUsage=critical,digitalSignature,keyEncipherment' 'basicConstraints=critical,CA:FALSE' \
  > /certs/tls.ext
openssl x509 -req -in /certs/tls.csr -CA /certs/ca.crt -CAkey /certs/ca.key \
  -CAcreateserial -days 1095 -sha256 -extfile /certs/tls.ext -out /certs/tls.crt
openssl verify -CAfile /certs/ca.crt -verify_hostname email-callback /certs/tls.crt
'@
$script = $script -replace "`r`n", "`n"
$dockerArguments = @(
  'run', '--pull', 'never', '--rm', '--network', 'none',
  '--mount', "type=bind,source=$target,target=/certs",
  '--entrypoint', 'sh', $OpenSslImage, '-c', $script
)
& docker @dockerArguments
if ($LASTEXITCODE -ne 0) {
  throw 'EMAIL_CALLBACK_TLS_INITIALIZATION_FAILED_RETAIN_DIRECTORY_FOR_INSPECTION'
}
foreach ($name in @('ca.crt', 'ca.key', 'tls.crt', 'tls.key')) {
  if (-not (Test-Path -LiteralPath (Join-Path $target $name) -PathType Leaf)) {
    throw 'EMAIL_CALLBACK_TLS_OUTPUT_MISSING'
  }
}
Write-Output 'Email callback certificates created; no service was started and no private key was printed.'
