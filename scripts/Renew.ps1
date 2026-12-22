<#
.SYNOPSIS
    Renew the current public IP address for a Knocknock automation key.
.DESCRIPTION
    Run without switches to renew once using the saved Windows credential.
    Before installation, replace knock.example.com in the local script with
    your own trusted HTTPS endpoint. Run as the Windows user who will renew.
.PARAMETER Install
    Prompt for the port and key, register a per-user task and renew immediately.
    The task runs at logon and every six hours in an interactive user session.
.PARAMETER Check
    Show scheduler status and the last local renewal message.
.PARAMETER Remove
    Unregister the task and remove local client files. Revoke the key separately
    in Knocknock if it should no longer authorize requests.
.EXAMPLE
    .\Renew.ps1 -Install
.EXAMPLE
    .\Renew.ps1 -Check
.EXAMPLE
    .\Renew.ps1 -Remove
.NOTES
    SPDX-License-Identifier: MIT
    Choose only one switch. Keep the credential file private and never paste
    the key into a command line or a support request.
#>
[CmdletBinding()]
param([switch]$Install,[switch]$Remove,[switch]$Check)
$ErrorActionPreference = 'Stop'
# Reuse the existing task and credentials when upgrading an older client.
$clientName = 'knocknock'
if (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'KnockKnock\credential.xml')) {
    $clientName = 'KnockKnock'
}
$root = Join-Path $env:LOCALAPPDATA $clientName
$secret = Join-Path $root 'credential.xml'
$scriptPath = Join-Path $root 'Renew.ps1'
$config = Join-Path $root 'endpoint.txt'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$name = $clientName + '-' + $identity.User.Value
if ($Check) {
    Get-ScheduledTaskInfo -TaskName $name | Select-Object LastRunTime,LastTaskResult,NextRunTime
    Get-Content (Join-Path $root 'last-run.txt')
    return
}
if ($Remove) {
    if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $name -Confirm:$false
    }
    foreach ($item in @($secret,$config,$scriptPath,(Join-Path $root 'last-run.txt'))) {
        if (Test-Path -LiteralPath $item) { Remove-Item -LiteralPath $item -Force }
    }
    return
}
if ($Install) {
    $port = Read-Host 'HTTPS port for knock.example.com (443 external or 8442 internal)'
    if ($port -notin '443','8442') { throw 'Choose 443 or 8442.' }
    $key = Read-Host 'Paste the 64-character household key' -AsSecureString
    if ($key.Length -ne 64) { throw 'Invalid key length' }
    New-Item -ItemType Directory -Path $root -Force | Out-Null
    if ($PSCommandPath -ne $scriptPath) { Copy-Item -LiteralPath $PSCommandPath -Destination $scriptPath -Force }
    [pscredential]::new('knock',$key) | Export-Clixml -LiteralPath $secret
    Set-Content -LiteralPath $config -Value $port
    # Run the installed copy under the account that saved the credential.
    $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument ('-NoProfile -NonInteractive -File "' + $scriptPath + '"')
    $repeat = New-ScheduledTaskTrigger -Once -At (Get-Date).AddHours(6) -RepetitionInterval (New-TimeSpan -Hours 6)
    $logon = New-ScheduledTaskTrigger -AtLogOn -User $identity.Name
    $principal = New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 15) -ExecutionTimeLimit (New-TimeSpan -Minutes 3) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $name -Trigger @($repeat,$logon) -Action $action -Principal $principal -Settings $settings -Force | Out-Null
    Write-Host 'Task registered. Testing first renewal now.'
}
try {
    $port = (Get-Content -LiteralPath $config -Raw).Trim()
    if ($port -notin '443','8442') { throw 'Invalid port' }
    $token = (Import-Clixml -LiteralPath $secret).GetNetworkCredential().Password
    if ($token -cnotmatch '^[0-9a-f]{64}$') { throw 'Invalid key' }
    $uri = "https://knock.example.com:$port/api/v1/knock"
    # Do not follow redirects with a household bearer credential.
    $result = Invoke-RestMethod -Method Post -Uri $uri -Headers @{ Authorization = "Bearer $token" } -MaximumRedirection 0 -TimeoutSec 30
    if (!$result.expires) { throw 'No expiry' }
    $message = "$(Get-Date -Format o) Renewed until $($result.expires)"
    Set-Content -LiteralPath (Join-Path $root 'last-run.txt') -Value $message
    Write-Host $message
} catch {
    $status = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 'local, network or TLS error' }
    $message = "$(Get-Date -Format o) Renewal failed ($status). Check key, DNS, trusted certificate and route."
    Set-Content -LiteralPath (Join-Path $root 'last-run.txt') -Value $message
    Write-Warning $message
    exit 1
}

