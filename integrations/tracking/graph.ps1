$ErrorActionPreference = 'Stop'
$WarningPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
try {
    $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
    Import-Module Microsoft.Graph.Authentication
    $ctx = Get-MgContext
    if (-not $ctx) { exit 1 }
    $context = [ordered]@{
        account = $ctx.Account
        authType = [string]$ctx.AuthType
        environment = $ctx.Environment
        scopes = @($ctx.Scopes | Sort-Object)
    } | ConvertTo-Json -Compress
    if (-not $request.uri) {
        [Console]::Out.Write($context)
        exit 0
    }
    # A fresh pwsh process must see exactly the context the caller checked.
    if ($request.context -cne $context -or
        $request.uri -cnotmatch '^https://graph\.microsoft\.com/v1\.0/me/(mailFolders/(inbox|sentitems)/messages|calendarView)\?[^#\s]+$') {
        exit 1
    }
    $headers = @{ Prefer = 'IdType="ImmutableId", outlook.timezone="UTC"' }
    $json = Invoke-MgGraphRequest -Method GET -Uri $request.uri -Headers $headers -OutputType Json
    [Console]::Out.Write($json)
} catch {
    exit 1
}
