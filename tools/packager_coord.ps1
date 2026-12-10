<#
.SYNOPSIS
    Single-Packager Coordination Lock & Status Utility for Pulex.
    Standard: HelloKittyXamKinLung Indie Release Pipeline

.DESCRIPTION
    Coordinates multi-thread, multi-agent, and multi-machine builds so that only
    one designated packager runs full release packaging (`tools/package_pulex.ps1`)
    while worker threads defer packaging and perform lightweight verification only.
#>

param (
    [ValidateSet("status", "claim", "heartbeat", "check", "complete", "release")]
    [string]$Action = "status",

    [string]$Owner = $(if ($env:ANTIGRAVITY_CONVERSATION_ID) { $env:ANTIGRAVITY_CONVERSATION_ID } else { "$env:COMPUTERNAME-$PID" }),

    [ValidateSet("waiting_for_workers", "packaging", "completed", "failed")]
    [string]$Status = "waiting_for_workers",

    [string]$Notes = "",

    [int]$TtlMinutes = 120,

    [switch]$Force = $false,

    [string]$LockFile = ""
)

$ErrorActionPreference = "Stop"

$projectRoot = Split-Path $PSScriptRoot -Parent
$effectiveLockFile = if ([string]::IsNullOrWhiteSpace($LockFile)) {
    Join-Path $projectRoot ".cache\packager.lock.json"
} else {
    $LockFile
}

$lockDir = Split-Path $effectiveLockFile -Parent
if (-not [string]::IsNullOrWhiteSpace($lockDir) -and -not (Test-Path $lockDir)) {
    New-Item -ItemType Directory -Path $lockDir -Force | Out-Null
}

function Read-LockRecord {
    param([string]$Path)
    if (-not (Test-Path $Path)) {
        return $null
    }
    $raw = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
    if ([string]::IsNullOrWhiteSpace($raw)) {
        return $null
    }
    return ($raw | ConvertFrom-Json)
}

function Test-LockActive {
    param($Record)
    if ($null -eq $Record) {
        return $false
    }
    if ($Record.status -notin @("waiting_for_workers", "packaging")) {
        return $false
    }
    if ([string]::IsNullOrWhiteSpace($Record.expiresAt)) {
        return $false
    }
    try {
        $expires = [DateTimeOffset]::Parse($Record.expiresAt, [System.Globalization.CultureInfo]::InvariantCulture)
        return ($expires -gt [DateTimeOffset]::UtcNow)
    } catch {
        return $false
    }
}

function Write-LockRecordAtomic {
    param(
        [string]$Path,
        [System.Collections.IDictionary]$Data
    )
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $json = ($Data | ConvertTo-Json -Depth 5)
    $tmpPath = "$Path.tmp.$PID.$([Guid]::NewGuid().ToString('N'))"
    try {
        [System.IO.File]::WriteAllText($tmpPath, ($json -replace "`r`n", "`n") + "`n", $utf8NoBom)
        [System.IO.File]::Copy($tmpPath, $Path, $true)
    } finally {
        if (Test-Path $tmpPath) {
            Remove-Item -Path $tmpPath -Force -ErrorAction SilentlyContinue
        }
    }
}

function Invoke-WithMutex {
    param(
        [string]$MutexPath,
        [scriptblock]$Body
    )
    $stream = $null
    $acquired = $false
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        try {
            $stream = [System.IO.File]::Open(
                $MutexPath,
                [System.IO.FileMode]::OpenOrCreate,
                [System.IO.FileAccess]::ReadWrite,
                [System.IO.FileShare]::None
            )
            $acquired = $true
            break
        } catch [System.IO.IOException] {
            Start-Sleep -Milliseconds 100
        }
    }
    if (-not $acquired) {
        throw "Timed out waiting for coordination mutex: $MutexPath"
    }

    try {
        & $Body
    } finally {
        if ($null -ne $stream) {
            $stream.Dispose()
        }
        Remove-Item -Path $MutexPath -Force -ErrorAction SilentlyContinue
    }
}

$mutexPath = "$effectiveLockFile.mutex"
$nowUtc = [DateTimeOffset]::UtcNow
$nowIso = $nowUtc.ToString("o")
$script:coordExitCode = 0

switch ($Action) {
    "status" {
        $rec = Read-LockRecord -Path $effectiveLockFile
        if ($null -eq $rec) {
            Write-Output "NO_PACKAGER_LOCK"
            exit 0
        }
        Write-Output ($rec | ConvertTo-Json -Depth 5)
        exit 0
    }

    "check" {
        $rec = Read-LockRecord -Path $effectiveLockFile
        if (-not (Test-LockActive -Record $rec)) {
            Write-Output "PACKAGING_ALLOWED reason=no_active_lock"
            exit 0
        }
        if ($rec.ownerConversationId -eq $Owner) {
            Write-Output "PACKAGING_ALLOWED owner=$Owner status=$($rec.status)"
            exit 0
        }
        Write-Output "DEFER_PACKAGING_TO=$($rec.ownerConversationId) STATUS=$($rec.status) HOST=$($rec.ownerHost) EXPIRES=$($rec.expiresAt)"
        exit 2
    }

    "claim" {
        $hasNotesParam = $PSBoundParameters.ContainsKey("Notes")
        Invoke-WithMutex -MutexPath $mutexPath -Body {
            $rec = Read-LockRecord -Path $effectiveLockFile
            $isActive = Test-LockActive -Record $rec
            if ($isActive -and ($rec.ownerConversationId -ne $Owner) -and (-not $Force)) {
                Write-Output "PACKAGER_LOCKED_BY=$($rec.ownerConversationId) STATUS=$($rec.status) HOST=$($rec.ownerHost)"
                $script:coordExitCode = 2
                return
            }

            $claimedAtIso = if ($isActive -and ($rec.ownerConversationId -eq $Owner) -and (-not [string]::IsNullOrWhiteSpace($rec.claimedAt))) {
                $rec.claimedAt
            } else {
                $nowIso
            }
            $expiresIso = $nowUtc.AddMinutes($TtlMinutes).ToString("o")
            $effectiveNotes = if ($hasNotesParam -or (-not [string]::IsNullOrWhiteSpace($Notes))) {
                $Notes
            } elseif ($isActive -and ($rec.ownerConversationId -eq $Owner) -and $rec.notes) {
                $rec.notes
            } else {
                ""
            }

            $payload = [ordered]@{
                schemaVersion       = 1
                ownerConversationId = $Owner
                ownerHost           = $env:COMPUTERNAME
                claimedByPid        = $PID
                status              = $Status
                claimedAt           = $claimedAtIso
                updatedAt           = $nowIso
                expiresAt           = $expiresIso
                completedAt         = $null
                notes               = $effectiveNotes
            }
            Write-LockRecordAtomic -Path $effectiveLockFile -Data $payload
            Write-Output "PACKAGER_CLAIMED_BY=$Owner STATUS=$Status"
            $script:coordExitCode = 0
            return
        }
        exit $script:coordExitCode
    }

    "heartbeat" {
        $hasStatusParam = $PSBoundParameters.ContainsKey("Status")
        $hasNotesParam = $PSBoundParameters.ContainsKey("Notes")
        Invoke-WithMutex -MutexPath $mutexPath -Body {
            $rec = Read-LockRecord -Path $effectiveLockFile
            if ($null -eq $rec) {
                Write-Output "NO_PACKAGER_LOCK"
                $script:coordExitCode = 1
                return
            }
            if (($rec.ownerConversationId -ne $Owner) -and (-not $Force)) {
                Write-Output "PACKAGER_LOCKED_BY=$($rec.ownerConversationId)"
                $script:coordExitCode = 2
                return
            }

            $nextStatus = if ($hasStatusParam) { $Status } else { $rec.status }
            $nextNotes = if ($hasNotesParam) { $Notes } else { $rec.notes }
            $expiresIso = $nowUtc.AddMinutes($TtlMinutes).ToString("o")
            $completedAtVal = if ($nextStatus -eq "completed") {
                if ($rec.completedAt) { $rec.completedAt } else { $nowIso }
            } else {
                $null
            }

            $payload = [ordered]@{
                schemaVersion       = 1
                ownerConversationId = $rec.ownerConversationId
                ownerHost           = $env:COMPUTERNAME
                claimedByPid        = $PID
                status              = $nextStatus
                claimedAt           = $rec.claimedAt
                updatedAt           = $nowIso
                expiresAt           = $expiresIso
                completedAt         = $completedAtVal
                notes               = $nextNotes
            }
            Write-LockRecordAtomic -Path $effectiveLockFile -Data $payload
            Write-Output "PACKAGER_HEARTBEAT_OK owner=$($rec.ownerConversationId) status=$nextStatus"
            $script:coordExitCode = 0
            return
        }
        exit $script:coordExitCode
    }

    "complete" {
        $hasNotesParam = $PSBoundParameters.ContainsKey("Notes")
        Invoke-WithMutex -MutexPath $mutexPath -Body {
            $rec = Read-LockRecord -Path $effectiveLockFile
            if ($null -eq $rec) {
                Write-Output "NO_PACKAGER_LOCK"
                $script:coordExitCode = 1
                return
            }
            if (($rec.ownerConversationId -ne $Owner) -and (-not $Force)) {
                Write-Output "PACKAGER_LOCKED_BY=$($rec.ownerConversationId)"
                $script:coordExitCode = 2
                return
            }

            $nextNotes = if ($hasNotesParam) { $Notes } else { $rec.notes }
            $payload = [ordered]@{
                schemaVersion       = 1
                ownerConversationId = $rec.ownerConversationId
                ownerHost           = $env:COMPUTERNAME
                claimedByPid        = $PID
                status              = "completed"
                claimedAt           = $rec.claimedAt
                updatedAt           = $nowIso
                expiresAt           = $rec.expiresAt
                completedAt         = $nowIso
                notes               = $nextNotes
            }
            Write-LockRecordAtomic -Path $effectiveLockFile -Data $payload
            Write-Output "PACKAGER_COMPLETED owner=$($rec.ownerConversationId)"
            $script:coordExitCode = 0
            return
        }
        exit $script:coordExitCode
    }

    "release" {
        Invoke-WithMutex -MutexPath $mutexPath -Body {
            $rec = Read-LockRecord -Path $effectiveLockFile
            $isActive = Test-LockActive -Record $rec
            if ($isActive -and ($rec.ownerConversationId -ne $Owner) -and (-not $Force)) {
                Write-Output "PACKAGER_LOCKED_BY=$($rec.ownerConversationId)"
                $script:coordExitCode = 2
                return
            }
            if (Test-Path $effectiveLockFile) {
                Remove-Item -Path $effectiveLockFile -Force -ErrorAction SilentlyContinue
            }
            Write-Output "PACKAGER_LOCK_RELEASED"
            $script:coordExitCode = 0
            return
        }
        exit $script:coordExitCode
    }
}
