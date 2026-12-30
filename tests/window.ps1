param([Parameter(Mandatory=$true)][string]$BrowserProfile,[ValidateRange(1024,65535)][int]$Port=47381,[switch]$Close)
$ErrorActionPreference = 'Stop'
if ($BrowserProfile -notmatch '\\vox-test-[a-zA-Z0-9_-]+\\dedicated$') { throw 'Expected a disposable browser profile' }
function Get-VoxworksTestBrowser {
    Get-CimInstance -ClassName Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'" |
        Where-Object { $_.CommandLine -and $_.CommandLine.Contains("--user-data-dir=$BrowserProfile") -and $_.CommandLine.Contains("--app=http://127.0.0.1:$Port/") -and -not $_.CommandLine.Contains('--type=') }
}
if ($Close) {
    foreach ($candidate in Get-VoxworksTestBrowser) {
        $appWindow = Get-Process -Id $candidate.ProcessId -ErrorAction SilentlyContinue
        if ($appWindow) {
            $null = $appWindow.CloseMainWindow()
            if (-not $appWindow.WaitForExit(6000)) {
                if ((Get-VoxworksTestBrowser).ProcessId -contains $appWindow.Id) {
                    Stop-Process -Id $appWindow.Id
                    $null = $appWindow.WaitForExit(4000)
                }
            }
        }
    }
    return
}
$until = [DateTime]::UtcNow.AddSeconds(35)
do {
    foreach ($candidate in Get-VoxworksTestBrowser) {
        $appWindow = Get-Process -Id $candidate.ProcessId -ErrorAction SilentlyContinue
        if ($appWindow -and $appWindow.MainWindowHandle -ne 0 -and $appWindow.MainWindowTitle -like '*Voxworks*') {
            [PSCustomObject]@{ Browser = $candidate.Name; Title = $appWindow.MainWindowTitle; ApplicationMode = $true; DedicatedProfile = $true } | ConvertTo-Json -Compress
            return
        }
    }
    Start-Sleep -Milliseconds 250
} while ([DateTime]::UtcNow -lt $until)
throw 'No Voxworks application window found in the test profile.'
