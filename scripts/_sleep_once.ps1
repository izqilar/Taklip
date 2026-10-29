# 一次性「让计算机进入睡眠」的执行体：由计划任务 WB_SleepOnce 触发。
# 本机仅支持 S0 低电量待机（powercfg /a：休眠 / 混合睡眠均不可用），
# 因此主路径走 System.Windows.Forms.Application.SetSuspendState 的 Suspend 分支，
# 失败时回退 powrprof 的 SetSuspendState 导出函数。
$ErrorActionPreference = 'Continue'

Start-Sleep -Seconds 3

$suspended = $false
try {
  Add-Type -AssemblyName 'System.Windows.Forms'
  [System.Windows.Forms.Application]::SetSuspendState('Suspend', $true, $false)
  $suspended = $true
} catch {
  "primary failed: $($_.Exception.Message)"
}

if (-not $suspended) {
  try {
    & "$env:SystemRoot\System32\rundll32.exe" powrprof.dll,SetSuspendState 0,1,0
    $suspended = $true
  } catch {
    "fallback failed: $($_.Exception.Message)"
  }
}

# 唤醒后清理自身计划任务（SetSuspendState 在恢复供电后返回）
Start-Sleep -Seconds 10
& "$env:SystemRoot\System32\schtasks.exe" /delete /tn 'WB_SleepOnce' /f | Out-Null
