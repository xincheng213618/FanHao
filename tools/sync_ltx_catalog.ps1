<#
.SYNOPSIS
    Save the LTX catalog and its published download links for offline browsing and matching.
.EXAMPLE
    .\tools\sync_ltx_catalog.ps1 -Refresh
.EXAMPLE
    .\tools\sync_ltx_catalog.ps1
#>
[CmdletBinding()]
param(
    [switch]$Refresh,
    [string]$CachePath = (Join-Path $PSScriptRoot '..\data\ltx-catalog.json')
)

$ErrorActionPreference = 'Stop'
$source = 'https://ltxlib.dpdns.org/api/items'
$cachePath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($CachePath)

function Test-LtxJsonNumber([object]$Value, [int]$Expected) {
    $isNumber = $Value -is [int] -or $Value -is [long] -or $Value -is [decimal] -or $Value -is [double]
    return $isNumber -and $Value -eq $Expected
}

function Test-LtxIncompleteCatalog([object]$Catalog, [int]$ItemCount) {
    $fields = $Catalog.PSObject.Properties.Name
    $invalidOffset = $fields -ccontains 'offset' -and $null -ne $Catalog.offset -and
        -not (Test-LtxJsonNumber $Catalog.offset 0)
    $morePages = $fields -ccontains 'hasMore' -and $null -ne $Catalog.hasMore -and
        ($Catalog.hasMore -isnot [bool] -or $Catalog.hasMore)
    $invalidTotal = $fields -ccontains 'total' -and $null -ne $Catalog.total -and
        -not (Test-LtxJsonNumber $Catalog.total $ItemCount)
    return $invalidOffset -or $morePages -or $invalidTotal
}

function Test-LtxBrowsableLink([string]$Link) {
    if ($Link -match '^magnet:\?') { return $true }
    if ($Link -notmatch '^ed2k://\|file\|[^|]+\|([0-9]+)\|[a-f0-9]{32}\|') { return $false }
    [long]$size = 0
    # The browser and server require the size to be a positive JavaScript safe integer.
    return [long]::TryParse($Matches[1], [ref]$size) -and $size -gt 0 -and $size -le 9007199254740991
}

function Read-LtxSnapshotState([string]$Path, [switch]$WithContents) {
    try {
        $stream = [IO.File]::Open($Path, 'Open', 'Read', 'Read, Delete')
    } catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] {
        return @{ Hash = $null; Contents = $null }
    }

    try {
        $hasher = [Security.Cryptography.SHA256]::Create()
        try { $hash = [Convert]::ToBase64String($hasher.ComputeHash($stream)) }
        finally { $hasher.Dispose() }
        $state = @{ Hash = $hash; Contents = $null }
        if ($WithContents) {
            # The hash and contents must come from the same file even if its path was replaced.
            $stream.Position = 0
            $reader = [IO.StreamReader]::new($stream)
            try { $state.Contents = $reader.ReadToEnd() }
            finally { $reader.Dispose() }
        }
        return $state
    } finally {
        $stream.Dispose()
    }
}

function Read-LtxReceiptHistory([string]$Contents) {
    if (-not $Contents.TrimStart().StartsWith('{')) { return }
    try {
        $previous = ConvertFrom-Json -InputObject $Contents
    } catch {
        # A damaged local snapshot can still be refreshed.
        return
    }
    $fields = $previous.PSObject.Properties.Name
    if ($fields -cnotcontains 'schema_version' -or $fields -cnotcontains 'items' -or $fields -cnotcontains 'sync_receipts') { return }
    if (-not (Test-LtxJsonNumber $previous.schema_version 1) -or
        $previous.items -isnot [array] -or $previous.sync_receipts -isnot [array]) { return }

    # The server reads the final 64 entries and validates each receipt on lookup.
    $receiptCount = $previous.sync_receipts.Count
    if ($receiptCount -gt 0) {
        $firstReceipt = [Math]::Max(0, $receiptCount - 64)
        return ,($previous.sync_receipts[$firstReceipt..($receiptCount - 1)])
    }
}

if ($Refresh) {
    $baseline = Read-LtxSnapshotState $cachePath -WithContents
    $receipts = Read-LtxReceiptHistory $baseline.Contents
    $baseline.Contents = $null

    $request = @{ Uri = $source; UseBasicParsing = $true; TimeoutSec = 15 }
    if ($PSVersionTable.PSVersion -ge [version]'7.4') {
        $request.OperationTimeoutSeconds = 25
    }
    try {
        $response = Invoke-WebRequest @request
    } catch {
        if ($null -ne $_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 428) {
            throw 'The LTX site requires a browser security session. Open Update Catalog in FanHao. The local snapshot was kept.'
        }
        throw
    }
    $payload = [Text.Encoding]::UTF8.GetString($response.RawContentStream.ToArray()) | ConvertFrom-Json
    $wrapped = $payload.PSObject.Properties.Name -ccontains 'data' -and $null -ne $payload.data
    $catalog = $payload
    if ($wrapped) { $catalog = $payload.data }
    if ($catalog.PSObject.Properties.Name -cnotcontains 'items' -or
        $catalog.items -isnot [array] -or $catalog.items.Count -eq 0) {
        throw 'LTX returned no catalog items. The local snapshot was kept.'
    }

    if ((Test-LtxIncompleteCatalog $catalog $catalog.items.Count) -or
        ($wrapped -and (Test-LtxIncompleteCatalog $payload $catalog.items.Count))) {
        throw 'LTX returned an incomplete catalog page. The local snapshot was kept.'
    }

    $codes = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $items = @(foreach ($item in $catalog.items) {
        if ($item.code -isnot [string] -or [string]::IsNullOrWhiteSpace($item.code) -or $item.links -isnot [array]) {
            throw 'Unexpected LTX item format. The local snapshot was kept.'
        }
        if (-not $codes.Add($item.code.Trim())) {
            throw 'LTX returned duplicate work codes. The local snapshot was kept.'
        }
        if ($null -ne $item.pending_links -and $item.pending_links -isnot [array]) {
            throw 'Unexpected LTX pending link format. The local snapshot was kept.'
        }
        $approvedLinks = @(foreach ($link in $item.links) {
            if ($link -isnot [string] -or $link -match '[\r\n]' -or $link -notmatch '^(ed2k://\|file\||magnet:\?)') {
                throw 'Unexpected LTX link format. The local snapshot was kept.'
            }
            if ($link -cnotin $item.pending_links -and (Test-LtxBrowsableLink $link)) { $link }
        })
        [ordered]@{
            code = $item.code
            title = $item.title
            title_zh = $item.title_zh
            actors = $item.actors
            maker = $item.maker
            cover = $item.cover
            url = $item.url
            subtitle = $item.subtitle
            added_at = $item.added_at
            date = $item.date
            score = $item.score
            votes = $item.votes
            genres = $item.genres
            pending = ($item.pending -eq $true)
            waiting = ($item.waiting -eq $true)
            missing = ($item.missing -eq $true)
            links = $approvedLinks
        }
    })
    if (-not ($items | Where-Object { $_.links.Count -gt 0 } | Select-Object -First 1)) {
        throw 'LTX returned no published links. The local snapshot was kept.'
    }

    $snapshot = [ordered]@{
        schema_version = 1
        source = $source
        fetched_at = [DateTimeOffset]::UtcNow.ToString('o')
        updated_at = $catalog.updated_at
        avatars = $catalog.avatars
        genres = $catalog.genres
        items = $items
    }
    if ($null -ne $receipts) {
        $snapshot.sync_receipts = $receipts
    }

    $directory = [IO.Path]::GetDirectoryName($cachePath)
    $null = [IO.Directory]::CreateDirectory($directory)
    $temporaryPath = Join-Path $directory ('.ltx-' + [guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::WriteAllText($temporaryPath, (ConvertTo-Json -InputObject $snapshot -Depth 6), [Text.UTF8Encoding]::new($false))
        $current = Read-LtxSnapshotState $cachePath
        if ($current.Hash -cne $baseline.Hash) {
            throw 'The local LTX snapshot changed during refresh. Run with -Refresh again.'
        }
        if ($null -ne $current.Hash) {
            [IO.File]::Replace($temporaryPath, $cachePath, [NullString]::Value)
        } else {
            [IO.File]::Move($temporaryPath, $cachePath)
        }
    } finally {
        Remove-Item -LiteralPath $temporaryPath -ErrorAction SilentlyContinue
    }
} else {
    if (-not [IO.File]::Exists($cachePath)) {
        throw "Local LTX snapshot missing at $cachePath. Run with -Refresh to create it."
    }
    $snapshot = Get-Content -LiteralPath $cachePath -Raw -Encoding UTF8 | ConvertFrom-Json
}

$links = @($snapshot.items | ForEach-Object { $_.links })
$ed2kCount = @($links -like 'ed2k:*').Count
$magnetCount = @($links -like 'magnet:*').Count
Write-Output "LTX snapshot: $cachePath"
Write-Output "Fetched at: $(([DateTimeOffset]$snapshot.fetched_at).ToUniversalTime().ToString('o'))"
$withLinks = @($snapshot.items | Where-Object { $_.links.Count -gt 0 }).Count
Write-Output "Works: $($snapshot.items.Count); works with published links: $withLinks; eD2k: $ed2kCount; magnet: $magnetCount"
