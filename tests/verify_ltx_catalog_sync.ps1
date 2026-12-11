$ErrorActionPreference = 'Stop'

$syncScript = Join-Path (Split-Path -Parent $PSScriptRoot) 'tools/sync_ltx_catalog.ps1'
$tempRoot = (Resolve-Path -LiteralPath (Join-Path ([IO.Path]::GetTempPath()) '.')).ProviderPath
$fixtureName = 'fanhao-ltx-sync-' + [guid]::NewGuid().ToString('N')
$fixtureRoot = Join-Path $tempRoot $fixtureName
$failures = [Collections.Generic.List[string]]::new()
$history = @(
    foreach ($number in 1..63) { @{ id = $number.ToString('x32') } }
    @{ id = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }
    @{ id = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'; added = 2 }
)
$baseline = ConvertTo-Json -Compress -Depth 5 -InputObject @{
    schema_version = 1
    fetched_at = '2026-01-01T00:00:00Z'
    items = @(
        @{ code = 'TST-001'; links = @('magnet:?xt=urn:btih:old') }
        @{ code = 'TST-002'; links = @('magnet:?xt=urn:btih:older') }
    )
    sync_receipts = $history
}
# The competing snapshot changes content without changing the byte count or fetched_at.
$intervening = $baseline.Replace('TST-001', 'TST-004').Replace(('a' * 32), ('d' * 32))
$baselineBytes = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($baseline))
$interveningBytes = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($intervening))
$fakeRequest = @{
    Calls = 0
    InterveningPath = $null
    Response = '{"updated_at":"2026-01-01T00:00:02Z","items":[{"code":"TST-003","links":["magnet:?xt=urn:btih:approved","magnet:?xt=urn:btih:pending"],"pending_links":["magnet:?xt=urn:btih:pending"]}],"sync_receipts":[{"id":"cccccccccccccccccccccccccccccccc"}]}'
}

function Assert-True {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { $failures.Add($Message) }
}

function Invoke-FixtureWebRequest {
    param([string]$Uri, [switch]$UseBasicParsing, [int]$TimeoutSec, [int]$OperationTimeoutSeconds)
    $fakeRequest.Calls++
    $path = $fakeRequest.InterveningPath
    if ($path) {
        $lastWrite = if ([IO.File]::Exists($path)) { [IO.File]::GetLastWriteTimeUtc($path) }
        [IO.File]::WriteAllText($path, $intervening)
        if ($lastWrite) { [IO.File]::SetLastWriteTimeUtc($path, $lastWrite) }
    }
    [pscustomobject]@{ RawContentStream = [IO.MemoryStream]::new([Text.Encoding]::UTF8.GetBytes($fakeRequest.Response)) }
}

Set-Alias -Name Invoke-WebRequest -Value Invoke-FixtureWebRequest -Scope Local
$null = New-Item -ItemType Directory -Path $fixtureRoot
try {
    $stablePath = Join-Path $fixtureRoot 'stable.json'
    [IO.File]::WriteAllText($stablePath, $baseline)
    $unpagedResponse = $fakeRequest.Response
    $completeResponse = '{"offset":0,"hasMore":false,"total":1,' + $unpagedResponse.Substring(1)
    $fakeRequest.Response = $completeResponse
    $null = & $syncScript -Refresh -CachePath $stablePath
    $fakeRequest.Response = $unpagedResponse
    $stable = [IO.File]::ReadAllText($stablePath) | ConvertFrom-Json
    $receipts = @($stable.sync_receipts)
    Assert-True ($stable.items.Count -eq 1 -and $stable.items[0].code -ceq 'TST-003') 'Refresh must publish a complete catalog even when pagination metadata is present.'
    Assert-True (($stable.items[0].links -join ',') -ceq 'magnet:?xt=urn:btih:approved') 'Refresh must preserve the published-link filter.'
    Assert-True (($receipts.id -join ',') -ceq ($history[1..64].id -join ',')) 'Refresh must retain only the newest 64 local receipts in order.'
    Assert-True ($receipts.Count -eq 64 -and $null -eq $receipts[-2].PSObject.Properties['added']) 'Refresh must keep a full-sync receipt without an added count.'
    Assert-True ($receipts.Count -eq 64 -and $receipts[-1].added -eq 2) 'Refresh must retain the added count for an incremental receipt.'

    $catalogShapes = @(
        @{ Name = 'wrapped'; Json = '{"offset":0,"total":1,"updated_at":"2020-01-01T00:00:00Z","data":' + $completeResponse + '}' }
        @{ Name = 'null data'; Json = '{"data":null,' + $unpagedResponse.Substring(1) }
    )
    $wrappedPath = Join-Path $fixtureRoot 'wrapped.json'
    foreach ($shape in $catalogShapes) {
        [IO.File]::WriteAllText($wrappedPath, $baseline)
        $fakeRequest.Response = $shape.Json
        $failure = $null
        try {
            $null = & $syncScript -Refresh -CachePath $wrappedPath
        } catch {
            $failure = $_.Exception.Message
        }
        $wrapped = [IO.File]::ReadAllText($wrappedPath) | ConvertFrom-Json
        Assert-True ($null -eq $failure) "Refresh must accept the $($shape.Name) catalog."
        Assert-True ($wrapped.items[0].code -ceq 'TST-003' -and $wrapped.updated_at -eq $stable.updated_at) "Refresh must save items and metadata from the $($shape.Name) catalog."
    }
    $fakeRequest.Response = $unpagedResponse

    $validEd2k = 'ed2k://|file|TST-005.mp4|1024|00112233445566778899aabbccddeeff|/'
    $unusableEd2k = '"ed2k://|file|truncated.mp4","ed2k://|file|empty.mp4|0|00112233445566778899aabbccddeeff|/","ed2k://|file|overflow.mp4|9007199254740992|00112233445566778899aabbccddeeff|/"'
    $ed2kPath = Join-Path $fixtureRoot 'ed2k.json'
    $fakeRequest.Response = '{"items":[{"code":"TST-005","links":[' + $unusableEd2k + ',"' + $validEd2k + '"]}]}'
    $null = & $syncScript -Refresh -CachePath $ed2kPath
    $ed2k = [IO.File]::ReadAllText($ed2kPath) | ConvertFrom-Json
    Assert-True (($ed2k.items[0].links -join ',') -ceq $validEd2k) 'Refresh must retain only eD2k links that FanHao can display.'
    $fakeRequest.Response = $unpagedResponse

    foreach ($caseName in @('changed', 'created-during-fetch')) {
        $racePath = Join-Path $fixtureRoot ($caseName + '.json')
        if ($caseName -eq 'changed') { [IO.File]::WriteAllText($racePath, $baseline) }
        $fakeRequest.InterveningPath = $racePath
        $conflict = $null
        try {
            $null = & $syncScript -Refresh -CachePath $racePath
        } catch {
            $conflict = $_.Exception.Message
        } finally {
            $fakeRequest.InterveningPath = $null
        }
        $actualBytes = [Convert]::ToBase64String([IO.File]::ReadAllBytes($racePath))
        Assert-True ($conflict -like '*snapshot changed during refresh*') "Refresh must report a conflict when the target is ${caseName}."
        Assert-True ($actualBytes -ceq $interveningBytes) "Refresh must keep the bytes written during fetch when the target is ${caseName}."
    }

    foreach ($caseName in @('missing', 'corrupt')) {
        $recoveryPath = Join-Path $fixtureRoot ($caseName + '.json')
        if ($caseName -eq 'corrupt') { [IO.File]::WriteAllText($recoveryPath, '{broken') }
        $null = & $syncScript -Refresh -CachePath $recoveryPath
        $recovered = [IO.File]::ReadAllText($recoveryPath) | ConvertFrom-Json
        Assert-True ($recovered.items[0].code -ceq 'TST-003') "Refresh must publish a valid snapshot when the target is ${caseName}."
        Assert-True ($null -eq $recovered.PSObject.Properties['sync_receipts']) "Refresh must omit upstream receipts when the target is ${caseName}."
    }

    $incompleteMarkers = @('"offset":1', '"hasMore":true', '"total":2', '"offset":"0"', '"hasMore":"false"', '"total":"1"')
    $rejectedCatalogs = @(
        foreach ($marker in $incompleteMarkers) {
            @{ Name = $marker; Json = '{' + $marker + ',' + $unpagedResponse.Substring(1); Error = '*incomplete catalog page*' }
        }
        @{
            Name = 'pagination on the response envelope'
            Json = '{"hasMore":true,"data":' + $completeResponse + '}'
            Error = '*incomplete catalog page*'
        }
        @{
            Name = 'pagination inside the response envelope'
            Json = '{"offset":0,"data":{"offset":1,' + $unpagedResponse.Substring(1) + '}'
            Error = '*incomplete catalog page*'
        }
        @{
            Name = 'non-catalog data with fallback items'
            Json = '{"data":false,' + $unpagedResponse.Substring(1)
            Error = '*no catalog items*'
        }
        @{
            Name = 'duplicate work code'
            Json = '{"offset":0,"hasMore":false,"total":2,"items":[{"code":"TST-003","links":["magnet:?xt=urn:btih:one"]},{"code":" tst-003 ","links":["magnet:?xt=urn:btih:two"]}]}'
            Error = '*duplicate work codes*'
        }
        @{
            Name = 'multiline download link'
            Json = '{"items":[{"code":"TST-003","links":["magnet:?xt=urn:btih:one\r\nmagnet:?xt=urn:btih:two"]}]}'
            Error = '*Unexpected LTX link format*'
        }
        @{
            Name = 'only malformed or pending links'
            Json = '{"items":[{"code":"TST-003","links":[' + $unusableEd2k + ',"magnet:?xt=urn:btih:pending"],"pending_links":["magnet:?xt=urn:btih:pending"]}]}'
            Error = '*no published links*'
        }
    )
    $rejectedPath = Join-Path $fixtureRoot 'rejected.json'
    foreach ($case in $rejectedCatalogs) {
        [IO.File]::WriteAllText($rejectedPath, $baseline)
        $fakeRequest.Response = $case.Json
        $failure = $null
        try {
            $null = & $syncScript -Refresh -CachePath $rejectedPath
        } catch {
            $failure = $_.Exception.Message
        }
        $actualBytes = [Convert]::ToBase64String([IO.File]::ReadAllBytes($rejectedPath))
        Assert-True ($failure -like $case.Error) "Refresh must reject $($case.Name)."
        Assert-True ($actualBytes -ceq $baselineBytes) "Refresh must preserve the snapshot when $($case.Name) is rejected."
    }
    Assert-True ($fakeRequest.Calls -eq (6 + $catalogShapes.Count + $rejectedCatalogs.Count)) 'Every refresh must use the fake web request.'
    Assert-True (@(Get-ChildItem -LiteralPath $fixtureRoot -Filter '*.tmp' -Force).Count -eq 0) 'Refresh must remove its temporary snapshots.'
    if ($failures.Count) { throw ($failures -join [Environment]::NewLine) }
    Write-Output "LTX catalog sync fixture passed on PowerShell $($PSVersionTable.PSVersion)."
} finally {
    $resolvedFixture = (Resolve-Path -LiteralPath $fixtureRoot).ProviderPath
    if ([IO.Path]::GetDirectoryName($resolvedFixture) -cne $tempRoot -or [IO.Path]::GetFileName($resolvedFixture) -cne $fixtureName) {
        throw "Unexpected LTX fixture directory: $resolvedFixture"
    }
    Remove-Item -LiteralPath $resolvedFixture -Recurse -Force
}
