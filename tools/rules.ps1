# PowerShell 7。本工具只处理已确认的默认用户文件，不寻找其他配置。
[CmdletBinding()]
param(
  [ValidateSet('Check','Apply','Verify','Undo')][string]$Action='Check',
  [ValidateSet('Clarify','Budget','Both','Protect')][string]$Rule,
  [string]$Expected,
  [string]$Record,
  [ValidatePattern('^[a-f0-9]{32}$')][string]$Lab
)
$ErrorActionPreference='Stop'
if ($PSVersionTable.PSVersion -lt [version]'7.4' -or !$IsWindows) { throw '需要 Windows 上的 PowerShell 7.4 或更新版本' }
$homeDir=[Environment]::GetFolderPath('UserProfile')
if ($PSBoundParameters.ContainsKey('Lab')) {
  $labDir=Join-Path (Split-Path $PSScriptRoot) '.lab'
  if (!$Lab -or ((Get-Item -Force $labDir).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw '隔离目录无效' }
  $homeDir=Join-Path $labDir $Lab
}
$dir=Join-Path $homeDir '.dsh'
if ($env:DSH_HOME -and [IO.Path]::GetFullPath($env:DSH_HOME) -ne $dir) { throw '非默认目录，仅建议' }
$file=Join-Path $dir 'AGENTS.md'
function Assert-LocalItem([string]$Path) {
  $item=Get-Item -LiteralPath $Path -Force
  if ($item.LinkType -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw '拒绝链接' }
}
function Get-BytesHash([byte[]]$Bytes) {
  [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($Bytes))
}
function Read-Locked([IO.FileStream]$Stream) {
  if ($Stream.Length -gt 1048576) { throw '文件超限' }
  $Stream.Position=0
  $bytes=[byte[]]::new($Stream.Length)
  $Stream.ReadExactly($bytes,0,$bytes.Length)
  return ,$bytes
}
function Write-NewPrivateFile([string]$Path,[byte[]]$Bytes) {
  $out=[IO.File]::Open($Path,'CreateNew','Write','None')
  try { $out.Write($Bytes,0,$Bytes.Length); $out.Flush($true) } finally { $out.Dispose() }
}
foreach ($p in $homeDir,$dir,$file) { Assert-LocalItem $p }
$write=$Action -in 'Apply','Undo'
$stream=if ($write) { [IO.File]::Open($file,'Open','ReadWrite','None') } else { [IO.File]::OpenRead($file) }
try {
  $before=Read-Locked $stream
  $hash=Get-BytesHash $before
  $utf8=[Text.UTF8Encoding]::new($false,$true)
  $text=$utf8.GetString($before)
  if ($text.Contains([char]0) -or $text -match '\r(?!\n)' -or ($text.Contains("`r`n") -and $text -match '(?<!\r)\n')) { throw '不支持的编码或换行' }
  $marker='<!-- dsh-less-thinking LT-1 -->'
  $nl=if ($text.Contains("`r`n")) { "`r`n" } else { "`n" }
  if ($Action -eq 'Check') {
    [pscustomobject]@{Hash=$hash;Bytes=$before.Length;Managed=$text.Contains($marker)}
    return
  }
  $store=Join-Path $dir 'less-thinking-backups'
  if ($Action -eq 'Apply') {
    if (!$Rule -or $Expected -ne $hash -or $text.Contains($marker)) { throw '规则缺失、版本变化或已应用' }
    $lines=@($marker)
    if ($Rule -in 'Clarify','Both') { $lines+='- 普通故障缺少定位信息时，DSH 先问一个关键问题。已有时间或入口时仅核对相关事件。' }
    if ($Rule -in 'Budget','Both') { $lines+='- 普通初查优先使用 1 至 3 次工具。无新证据就停止，仅有具体异常时继续，累计最多 5 次，含并行、失败和重试。' }
    if ($Rule -in 'Budget','Both','Protect') { $lines+='- 科研、编程、数据处理、指定的多步验证、必要安全核验和深入排查不受普通初查次数限制。' }
    $lines+='<!-- end dsh-less-thinking -->'
    $delta=$utf8.GetBytes($nl+$nl+($lines -join $nl)+$nl)
    $after=[byte[]]($before+$delta)
    if ($after.Length -gt 1048576) { throw '新增内容超限' }
    [void][IO.Directory]::CreateDirectory($store)
    Assert-LocalItem $store
    $Record=[guid]::NewGuid().ToString('N')
    $backup=Join-Path $store "$Record.bak"
    Write-NewPrivateFile $backup $before
    if ((Get-BytesHash ([IO.File]::ReadAllBytes($backup))) -ne $hash) { throw '备份未通过核验' }
    $info=@{before=$hash;after=(Get-BytesHash $after);rule=$Rule;time=[DateTime]::UtcNow.ToString('o')}
    Write-NewPrivateFile (Join-Path $store "$Record.json") ($utf8.GetBytes(($info|ConvertTo-Json -Compress)))
  } else {
    if ($Record -cnotmatch '^[0-9a-f]{32}$') { throw '编号无效' }
    Assert-LocalItem $store
    $manifest=Join-Path $store "$Record.json"
    $backup=Join-Path $store "$Record.bak"
    Assert-LocalItem $manifest
    Assert-LocalItem $backup
    $info=Get-Content -LiteralPath $manifest -Encoding UTF8 -Raw|ConvertFrom-Json
    $after=[IO.File]::ReadAllBytes($backup)
    $prefix=$utf8.GetString($after)+$nl+$nl+$marker
    if ((Get-BytesHash $after) -ne $info.before -or $hash -ne $info.after -or !$text.StartsWith($prefix,[StringComparison]::Ordinal)) { throw '备份或当前文件发生变化，停止自动恢复' }
    if ($Action -eq 'Verify') { [pscustomobject]@{Verified=$true;Record=$Record;Rule=$info.rule};return }
  }
  if ((Get-BytesHash (Read-Locked $stream)) -ne $hash) { throw '检测到并发更改' }
  try {
    if ($Action -eq 'Apply') {
      $stream.Position=$stream.Length
      $stream.Write($delta,0,$delta.Length)
    } else { $stream.SetLength($after.Length) }
    $stream.Flush($true)
    if ((Get-BytesHash (Read-Locked $stream)) -ne (Get-BytesHash $after)) { throw '回读失败' }
  } catch {
    $stream.Position=0
    $stream.Write($before,0,$before.Length)
    $stream.SetLength($before.Length)
    $stream.Flush($true)
    if ((Get-BytesHash (Read-Locked $stream)) -ne $hash) { throw "恢复失败，需核查备份 $Record" }
    throw
  }
  [pscustomobject]@{Action=$Action;Record=$Record;Verified=$true;Hash=(Get-BytesHash $after)}
} finally { $stream.Dispose() }
