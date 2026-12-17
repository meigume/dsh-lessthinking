# 可选的普通排查限次插件

> [!WARNING]
> **本插件仅供经验交流，按现状提供，不作任何保证。** 插件可能误拦正常任务，配置错误可能导致 DSH 无法启动。即使兼容性检查通过，用户仍应在重要任务结束后备份配置，确认[撤销方法](#撤销)，再决定是否安装。

[返回首页](../README.md) · [插件源码](tool-limit.mjs) · [兼容性检查源码](runtime.cjs) · [测量方法](../docs/measure.md)

插件适合已试过[日常规则](../prompts/RULES.md)，仍遇到简单故障反复查找的用户。插件仅在 Windows 桌面版 DSH 0.3.0 标准预设验证，依赖内部接口，升级后需要重新检查。不熟悉 YAML 或配置结构不同的用户可只用日常规则。

## 它会限制什么

- 只对能识别的简短中文故障或配置查询计数。例如「查看 DSH 当前模型配置」和「QQ 机器人不回复」。按智能体和用户轮次分别计数。超过 120 个 JavaScript 码元、多行、附件、项目路径以及含研究、数据、脚本、测试、深入、继续等词的请求通常放行。关键词可能误判。
- 达到 3 次后在下一次模型步骤提醒，达到 5 次后要求总结。一次并行跨过两个阈值时可以直接要求总结。第 6 次起拒绝执行。失败、被拦和并行请求各自占用名额。模型收到总结提示后继续尝试，下一步骤可能被终止。界面仍可能显示超过 5 次尝试。
- 初查期间，`read` 需要明确给出 1 至 100 的整数 `limit`。插件也会拒绝部分敏感配置名、递归搜索、后台 PowerShell、`rg`、跨文件 grep、`**` 通配和子智能体请求。判断依据是工具名称和部分参数，单个命令依然可能做很多事。
- 插件不记录正文或参数，DSH 自身仍可能记录日志。它无法隔离凭证、限制思考时长或保证回答完整。误拦时新开会话明确说明需要深入排查，或按文末步骤移除插件。

## 第一步，检查兼容性

下载整个仓库并解压。等正在执行的任务完成后，从托盘退出 DSH。在仓库根目录打开 PowerShell 7。先阅读上方两个源码文件。以下检查使用已安装应用的 Electron 和真实工具调度，在内存会话中读取本地测试文件，不需要调用模型。

```powershell
chcp 65001 | Out-Null
$exe = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\DeepSeek Harness.exe'
if (!(Test-Path -LiteralPath $exe)) { throw '指定位置未找到 DSH，安装路径需要核对' }
$testFile = (Resolve-Path '.\plugin\runtime.cjs' -ErrorAction Stop).Path
$old = $env:ELECTRON_RUN_AS_NODE
try {
    $env:ELECTRON_RUN_AS_NODE = '1'
    & $exe $testFile | Out-String
    if ($LASTEXITCODE -ne 0) { throw '兼容性检查失败，安装应停止' }
} finally {
    $env:ELECTRON_RUN_AS_NODE = $old
}
```

应看到三行检查通过，最后一行是 `OK`。没有看到就停在这里。通过说明当前运行时支持这些测试，实际桌面预设还需单独验证。

## 第二步，备份并复制

保持 DSH 退出。在同一窗口执行。备份可能包含隐私信息，只保存在本机受保护的个人目录，不要发给模型或上传。已有同名插件时以下命令会停止。

```powershell
& {
    $ErrorActionPreference = 'Stop'
    $cfg = Join-Path $HOME '.dsh\profiles\desktop\cordis.patch.yml'
    $dest = Join-Path $HOME '.dsh\local-tool-limit\tool-limit.mjs'
    $src = (Resolve-Path '.\plugin\tool-limit.mjs').Path
    if (!(Test-Path -LiteralPath $cfg -PathType Leaf)) { throw '未找到桌面配置' }
    if ((Test-Path -LiteralPath $dest) -or (Select-String -LiteralPath $cfg -Pattern 'local-dsh-tool-limit|tool-limit\.mjs' -Quiet)) { throw '已有相关配置，需要先核对' }
    $backup = "$cfg.before-limit-$(Get-Date -Format yyyyMMdd-HHmmss).bak"
    [IO.File]::Copy($cfg, $backup, $false)
    [IO.Directory]::CreateDirectory((Split-Path $dest)) | Out-Null
    [IO.File]::Copy($src, $dest, $false)
    "备份文件 $backup"
    "配置文件 $cfg"
    '      - id: local-dsh-tool-limit'
    "        name: '" + $dest.Replace("'","''") + "'"
}
```

## 第三步，只追加两行

用本地文本编辑器打开上一步显示的配置文件。找到顶层 `- id: preset-standard`，在它的 `config` 下找到 `plugins`。确认是现有插件列表，找到同级插件（例如 `@deepseek-ai/dsh-agent-instructions`）的完整条目末尾。**仅粘贴命令输出的最后两行，保留开头 6 和 8 个空格。** 第二行已经带有本机绝对路径。

不要粘贴备份路径，不要新建第二个 plugins，不要覆盖已有插件、重排整个文件或移除 `!js` 标签。保持原编码。结构不一致时停止编辑。

## 第四步，确认生效

重启 DSH，选择标准预设，分别新建会话。

1. 用户发送「查看 DSH 当前模型配置，使用 read 读取全局 AGENTS.md 前 101 行，不展示正文。遇到限制说明原因并停止。」若确实请求了 `limit=101`，应看到每次最多 100 行的拒绝提示。若模型直接回答、未调用或主动改小范围，本次无法判定。测试不得使用真实凭证文件。
2. 用不含敏感信息的小样本重做熟悉的数据处理任务，检查步骤和结果。正常科研任务不应收到普通排查提示。不要为了凑次数要求模型分六次读取，这类明确的多步请求会被豁免。并行上限可用第一步的本地检查验证。

## 撤销

用户退出 DSH，只移除刚加的两行并保存，重启后检查原有预设和代表性任务。若编辑导致无法启动且确认之后没有其他修改，可用备份恢复原配置。已有后续改动时，用户需对照备份手动修正。确认没有其他预设引用后，可移除本次复制的 `tool-limit.mjs`。备份按个人安全策略保管。
