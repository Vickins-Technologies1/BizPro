$ErrorActionPreference = 'Stop'
$root = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$data = [System.IO.Path]::GetFullPath((Join-Path $root ('.notification-test-' + [guid]::NewGuid().ToString('N'))))
if (-not $data.StartsWith($root + [System.IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Unexpected test directory' }
New-Item -ItemType Directory -Path $data | Out-Null
$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
$listener.Start()
$port = ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
$listener.Stop()
$server = $null
try {
  $mongod = (Get-Command mongod -ErrorAction Stop).Source
  $server = Start-Process -FilePath $mongod -ArgumentList @('--dbpath', ('"' + $data + '"'), '--bind_ip', '127.0.0.1', '--port', "$port", '--logpath', ('"' + (Join-Path $data 'mongod.log') + '"')) -WindowStyle Hidden -PassThru
  $env:NOTIFICATION_TEST_MONGODB_URI = "mongodb://127.0.0.1:$port"
  Push-Location (Join-Path $root 'apps/api')
  try { node ../../node_modules/ts-node/dist/bin.js --transpile-only test/notification-campaign.integration.ts; $result = $LASTEXITCODE } finally { Pop-Location }
} finally {
  if ($server -and -not $server.HasExited) { Stop-Process -Id $server.Id -Force; $server.WaitForExit() }
  $item = Get-Item -LiteralPath $data -ErrorAction SilentlyContinue
  if ($item -and -not ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) { Remove-Item -LiteralPath $data -Recurse -Force }
  Remove-Item Env:NOTIFICATION_TEST_MONGODB_URI -ErrorAction SilentlyContinue
}
exit $result
