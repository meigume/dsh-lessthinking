# 在专用目录中验证，保留运行记录，不读取日常配置。
$ErrorActionPreference='Stop'
$repo=Split-Path $PSScriptRoot
$exe=Join-Path ([Environment]::GetFolderPath('UserProfile')) 'AppData/Local/Programs/DeepSeek Harness/DeepSeek Harness.exe'
if (!(Test-Path $exe)) {throw '未找到本地 DSH'}
$base=Join-Path $repo '.lab'
[void][IO.Directory]::CreateDirectory($base)
if ((Get-Item -Force $base).Attributes -band [IO.FileAttributes]::ReparsePoint) {throw '隔离目录不可为链接'}
$id=[guid]::NewGuid().ToString('N')
$lab=Join-Path $base $id
$dir=Join-Path $lab '.dsh'
$work=Join-Path $lab 'project'
$file=Join-Path $dir 'AGENTS.md'
$script=Join-Path $repo 'tools/rules.ps1'
$original=@{}
foreach ($key in 'DSH_HOME','AGENTS_HOME','ELECTRON_RUN_AS_NODE','HOME','USERPROFILE','APPDATA','LOCALAPPDATA') {
  $original[$key]=[Environment]::GetEnvironmentVariable($key)
}
function Invoke-DshCheck([string]$Entry,[string]$Mode) {
  & $exe (Join-Path $repo $Entry) $Mode | Out-String
  if ($LASTEXITCODE -ne 0) {throw "DSH 验证失败 $Mode"}
}
function Assert-Refusal([scriptblock]$Operation) {
  try { & $Operation } catch { return }
  throw '未拒绝受保护操作'
}
[void](New-Item -ItemType Directory -Path $lab)
[void](New-Item -ItemType Directory -Path $work,$dir)
Push-Location $work
try {
  $env:DSH_HOME=$dir
  $env:AGENTS_HOME=Join-Path $lab '.agents'
  $env:HOME=$env:USERPROFILE=$env:APPDATA=$env:LOCALAPPDATA=$lab
  $env:ELECTRON_RUN_AS_NODE='1'
  Invoke-DshCheck 'tests/loader.cjs' empty
  Assert-Refusal { & $script -Lab $id -Action Check }
  if (Test-Path $file) {throw '出现意外文件'}
  [IO.File]::WriteAllText($file,"# 工作说明`r`n",[Text.UTF8Encoding]::new($true))
  $state=& $script -Lab $id -Action Check
  if ($state.Hash -ne (Get-FileHash $file).Hash) {throw '隔离路径不一致'}
  Assert-Refusal { & $script -Lab $id -Action Apply -Rule Both -Expected 'stale' }
  foreach ($rule in 'Protect','Budget','Clarify','Both') {
    $change=& $script -Lab $id -Action Apply -Rule $rule -Expected $state.Hash
    $check=& $script -Lab $id -Action Verify -Record $change.Record
    if (!$check.Verified -or $check.Rule -ne $rule) {throw '校验失败'}
    Assert-Refusal { & $script -Lab $id -Action Apply -Rule Both -Expected $change.Hash }
    if ($rule -eq 'Both') { Invoke-DshCheck 'tests/loader.cjs' loaded }
    $restored=& $script -Lab $id -Action Undo -Record $change.Record
    if ($restored.Hash -ne $state.Hash) {throw '字节恢复失败'}
  }
  $last=& $script -Lab $id -Action Apply -Rule Both -Expected $state.Hash
  [IO.File]::AppendAllText($file,"`r`n## 后续编辑`r`n")
  $new=(Get-FileHash $file).Hash
  Assert-Refusal { & $script -Lab $id -Action Undo -Record $last.Record }
  if ((Get-FileHash $file).Hash -ne $new) { throw '后续编辑丢失' }
  '备份、四种追加、版本冲突、重复保护与撤销 OK'
  Invoke-DshCheck 'plugin/runtime.cjs' runtime
} finally {
  Pop-Location
  foreach ($key in $original.Keys) { [Environment]::SetEnvironmentVariable($key,$original[$key]) }
}
