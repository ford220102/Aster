# Sequential after complete native source qualification. Unsigned QA artifacts only.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_OS -cne 'Windows' -or
    $env:GITHUB_REPOSITORY -cne 'ford220102/Aster' -or $env:GITHUB_REF -cne 'refs/heads/qa/windows-qual-a63cbb5-20261230' -or
    $env:GITHUB_EVENT_NAME -cne 'push' -or $env:GITHUB_WORKFLOW_REF -cne 'ford220102/Aster/.github/workflows/dot-elevated-security-qa.yml@refs/heads/qa/windows-qual-a63cbb5-20261230' -or
    $env:GITHUB_SHA -cnotmatch '^[a-f0-9]{40}$' -or $env:GITHUB_RUN_ID -notmatch '^\d+$' -or $env:GITHUB_RUN_ATTEMPT -notmatch '^\d+$' -or
    $env:SOURCE_QUALIFIED_SHA -cne $env:GITHUB_SHA -or $env:SOURCE_NODE_TESTS -cne '577' -or $env:SOURCE_RUST_PASSED -cne '2352' -or $env:SOURCE_RUST_IGNORED -cne '45' -or
    $env:SOURCE_AUDIT_RESULT -cne 'success' -or $env:SOURCE_CEMU_RESULT -cne 'success' -or $env:SOURCE_RUST_RESULT -cne 'success' -or $env:SOURCE_COMPILER_RESULT -cne 'success') { throw 'Missing actual same-commit source QA admission' }
$sourceRoot = (Get-Location).Path
if ($sourceRoot -cne $env:GITHUB_WORKSPACE -or (git rev-parse HEAD) -cne $env:GITHUB_SHA -or $LASTEXITCODE -ne 0) { throw 'Unexpected qualified source checkout' }
$metadataReceipt = Join-Path $env:RUNNER_TEMP ("aster-source-metadata-" + $env:GITHUB_RUN_ID + "-" + $env:GITHUB_RUN_ATTEMPT + ".json")
if (!(Test-Path -LiteralPath $metadataReceipt -PathType Leaf)) { throw 'Missing actual source QA metadata receipt' }
$receiptItem = Get-Item -LiteralPath $metadataReceipt -Force
if ($receiptItem.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected source receipt link' }
$sourceMetadata = Get-Content -LiteralPath $metadataReceipt -Raw | ConvertFrom-Json
if ($sourceMetadata.commit -cne $env:GITHUB_SHA -or $sourceMetadata.tree -cne (git rev-parse 'HEAD^{tree}') -or $LASTEXITCODE -ne 0) { throw 'Source receipt identity mismatch' }
$sourceReceiptHash = (Get-FileHash -LiteralPath $metadataReceipt -Algorithm SHA256).Hash
foreach ($name in @('TAURI_SIGNING_PRIVATE_KEY','TAURI_SIGNING_PRIVATE_KEY_PATH','TAURI_SIGNING_PRIVATE_KEY_PASSWORD')) {
    if ([Environment]::GetEnvironmentVariable($name)) { throw 'Signing credentials forbidden in unsigned QA' }
}
$llvmSha = 'fd5462b7f5d93b2ff981fcd3f9c7e427e47f3203c64ea91c27bcc444eebd74cd'
if ($env:ASTER_REQUIRE_32BIT -cne '1' -or $env:ASTER_LLVM_SHA -cne $llvmSha -or !(Test-Path -LiteralPath $env:ASTER_CC_32 -PathType Leaf) -or (Get-FileHash -LiteralPath $env:ASTER_LLVM_ARCHIVE -Algorithm SHA256).Hash -ine $llvmSha) { throw 'Confirmed same real compiler missing' }
$sourceTargetRoot = Join-Path $env:GITHUB_WORKSPACE 'src-tauri/target'
$sourceTarget = Join-Path $sourceTargetRoot ("aster-source-target-" + $env:GITHUB_RUN_ID + "-" + $env:GITHUB_RUN_ATTEMPT)
foreach ($parent in @($env:GITHUB_WORKSPACE,(Join-Path $env:GITHUB_WORKSPACE 'src-tauri'),$sourceTargetRoot,$sourceTarget)) {
    $item = Get-Item -LiteralPath $parent -Force
    if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected source target ancestor' }
}
$relativeSourceTarget = 'src-tauri/target/' + [IO.Path]::GetFileName($sourceTarget)
if ((git ls-files -- $relativeSourceTarget) -or $LASTEXITCODE -ne 0) { throw 'Tracked files in disposable source target' }
$sourceMarker = Get-Item -LiteralPath (Join-Path $sourceTarget '.aster-qa-target') -Force
if ($sourceMarker.PSIsContainer -or ($sourceMarker.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    (Get-Content -LiteralPath $sourceMarker.FullName -Raw) -cne $env:GITHUB_SHA) { throw 'Source target ownership marker invalid' }
if ($env:CARGO_TARGET_DIR -cne $sourceTarget -or $env:ASTER_SOURCE_TARGET_DIR -cne $sourceTarget -or !(Test-Path -LiteralPath $sourceTarget -PathType Container)) { throw 'Unexpected source target directory' }
$work = Join-Path $env:RUNNER_TEMP ("aster-installer-qa-" + $env:GITHUB_RUN_ID + "-" + $env:GITHUB_RUN_ATTEMPT)
if (Test-Path -LiteralPath $work) { throw 'Unexpected prior packaging workspace' }
$null = New-Item -ItemType Directory -Path $work
$artifacts = Join-Path $work 'artifacts'; $logs = Join-Path $work 'logs'
$null = New-Item -ItemType Directory -Path $artifacts,$logs
$drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($work))
$sourceScratchCleaned = $false
if ($drive.AvailableFreeSpace -lt 10GB) {
    # Only the disposable target created by this exact runner invocation; source test logs/receipts survive.
    $sourceItem = Get-Item -LiteralPath $sourceTarget
    if (($sourceItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        (Resolve-Path -LiteralPath $sourceTarget).Path -cne [IO.Path]::GetFullPath($sourceTarget) -or
        !( [IO.Path]::GetFullPath($sourceTarget).StartsWith([IO.Path]::GetFullPath($sourceTargetRoot) + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) -or
        @(Get-ChildItem -LiteralPath $sourceTarget -Recurse -Force -Attributes ReparsePoint).Count -ne 0) { throw 'Unexpected source scratch path; refusing cleanup' }
    & cargo clean --manifest-path src-tauri/Cargo.toml --target-dir $sourceTarget
    if ($LASTEXITCODE -ne 0) { throw 'Disposable source target cleanup failed' }
    $sourceScratchCleaned = $true
    $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($work))
}
if ($drive.AvailableFreeSpace -lt 10GB) { throw ('Insufficient isolated runner disk: ' + $drive.AvailableFreeSpace) }
$env:CARGO_TARGET_DIR = Join-Path $work 'target'
function Run-Logged([string]$program, [string[]]$arguments, [string]$logName) {
    & $program @arguments 2>&1 | Tee-Object -FilePath (Join-Path $logs $logName) | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "$program failed ($LASTEXITCODE), see $logName" }
}
# Never build from the possibly mutated source-test checkout; use committed bytes.
if ($env:GIT_LFS_SKIP_SMUDGE -cne '1') { throw 'LFS download disabled gate required' }
$checkout = Join-Path $work 'checkout'
if (Test-Path -LiteralPath $checkout) { throw 'Unexpected existing packaging checkout' }
Run-Logged 'git' @('-c','core.longpaths=true','worktree','add','--detach',$checkout,$env:GITHUB_SHA) 'fresh-checkout.log'
Set-Location -LiteralPath $checkout
$root = (Get-Location).Path
if ((Get-Item -LiteralPath $root -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected packaging checkout link' }
Run-Logged 'python' @('-B','.github/scripts/aster-installer/verify_checkout.py','clean','--root',$root,'--sha',$env:GITHUB_SHA) 'fresh-clean.log'
$cfgPath = Join-Path $root 'src-tauri/tauri.conf.json'
$cfg = Get-Content -LiteralPath $cfgPath -Raw | ConvertFrom-Json -AsHashtable
if (!$cfg.bundle.active -or @($cfg.bundle.targets).Count -ne 1 -or $cfg.bundle.targets[0] -cne 'msi' -or $cfg.bundle.createUpdaterArtifacts -ne $false -or !$cfg.bundle.resources.Contains('../../work/package-resources/CemuReady-2.6') -or !$cfg.bundle.resources.Contains('resources/aster-ffmpeg.exe')) { throw 'Unexpected full MSI packaging configuration' }

$rustc = (rustc --version)
if ($LASTEXITCODE -ne 0 -or $rustc -cne $env:SOURCE_RUSTC) { throw 'Rust differs from qualified source' }
$version = (Get-Content -LiteralPath 'package.json' -Raw | ConvertFrom-Json).version
if ($version -cne '1.3.6') { throw 'Unexpected exact QA package version' }
$lockBefore = @{
    cargo = (Get-FileHash -LiteralPath 'src-tauri/Cargo.lock' -Algorithm SHA256).Hash
    npm = (Get-FileHash -LiteralPath 'package-lock.json' -Algorithm SHA256).Hash
    tauri = (Get-FileHash -LiteralPath $cfgPath -Algorithm SHA256).Hash
}
# Reinstall the exact locked frontend in the fresh checkout, never copy source-test outputs.
Run-Logged 'npm.cmd' @('ci','--ignore-scripts','--no-audit','--no-fund') 'fresh-npm-ci.log'
Run-Logged 'python' @('-B','.github/scripts/aster-installer/verify_checkout.py','clean','--root',$root,'--sha',$env:GITHUB_SHA) 'fresh-npm-clean.log'
$drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($work))
if ($drive.AvailableFreeSpace -lt 10GB) { throw ('Insufficient isolated runner disk after fresh checkout/npm: ' + $drive.AvailableFreeSpace) }
# Existing source job verified the exact official installer; stage fresh private Cemu resources.
$installer = Join-Path $env:RUNNER_TEMP 'aster-1.3.6-pinned-setup.exe'
$cemuDest = [IO.Path]::GetFullPath((Join-Path $root 'src-tauri/../../work/package-resources/CemuReady-2.6'))
Run-Logged 'python' @('-B','.github/scripts/cemu-resource/stage_cemu.py','--installer',$installer,'--destination',$cemuDest,'--manifest','src-tauri/cemu-ready-resource.json','--notice','src-tauri/resources/CemuReady-NOTICE.txt') 'cemu-recheck.json'
$cemu = Get-Content -LiteralPath (Join-Path $logs 'cemu-recheck.json') -Raw | ConvertFrom-Json
if ($cemu.status -cne 'PASS_EXACT_RESOURCES' -or @($cemu.files).Count -ne 5 -or $cemu.installer_executed) { throw 'Cemu exact roster unqualified' }
$pins = Get-Content -LiteralPath 'src-tauri/external-binaries.json' -Raw | ConvertFrom-Json -AsHashtable
foreach ($item in @(
    @{path='src-tauri/resources/aster-yt-dlp.exe'; sha=$pins['yt-dlp-bundled'].sha256},
    @{path='src-tauri/lib/libmpv-wrapper.dll'; sha=$pins['libmpv-wrapper'].payload_sha256},
    @{path='src-tauri/lib/libmpv-2.dll'; sha=$pins['libmpv'].payload_sha256}
)) {
    if ($item.sha -cnotmatch '^[a-f0-9]{64}$' -or (Get-FileHash -LiteralPath $item.path -Algorithm SHA256).Hash -ine $item.sha) { throw "Bundled external payload mismatch: $($item.path)" }
}
$env:ASTER_REAL_PE = Join-Path $root 'src-tauri/resources/SDL3.dll'
Run-Logged 'python' @('-B','-m','unittest','discover','-s','.github/scripts/aster-installer','-p','test_*.py','-v') 'msi-validator-selftests.log'
Run-Logged 'python' @('-B','-m','unittest','discover','-s','.github/scripts/cemu-resource','-p','test_stage_ffmpeg.py','-v') 'ffmpeg-selftests.log'
$ffmpeg = Join-Path $root 'src-tauri/resources/aster-ffmpeg.exe'
try {
    # No LFS download: recover the exact committed object's SHA from the already pinned upstream CAB.
    Run-Logged 'python' @('-B','.github/scripts/cemu-resource/stage_ffmpeg.py','--installer',$installer,'--destination',$ffmpeg) 'ffmpeg-stage.json'
    $proof = Get-Content -LiteralPath (Join-Path $logs 'ffmpeg-stage.json') -Raw | ConvertFrom-Json
    if ($proof.status -cne 'PASS_EXACT_FFMPEG_OBJECT' -or $proof.size -ne 110590976 -or $proof.sha256 -cne 'ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07' -or $proof.lfs_fetched -or $proof.installer_executed -or $proof.ffmpeg_executed) { throw 'FFmpeg real object not qualified' }
    $missing = @($cfg.bundle.resources.Keys | Where-Object { !(Test-Path -LiteralPath (Join-Path 'src-tauri' $_)) })
    if ($missing.Count) { throw ('Missing installer resources: ' + ($missing -join ', ')) }
    # Existing immutable bundle targets and release profile; no updater config or signing key changes.
    Run-Logged 'npm.cmd' @('run','tauri','--','build','--target','x86_64-pc-windows-msvc','--bundles','msi','--ci','--no-sign','--','--locked') 'tauri-msi.log'
    $release = Join-Path $env:CARGO_TARGET_DIR 'x86_64-pc-windows-msvc/release'
    $msis = @(Get-ChildItem -LiteralPath (Join-Path $release 'bundle/msi') -Filter '*.msi' -File)
    if ($msis.Count -ne 1) { throw 'Expected exactly one actual release-profile MSI' }
    $dll32 = @(Get-ChildItem -Path (Join-Path $release 'build/aster-*/out/aster_in_game_32.dll') -File)
    $exe32 = @(Get-ChildItem -Path (Join-Path $release 'build/aster-*/out/aster_in_game_32.exe') -File)
    if ($dll32.Count -ne 1 -or $exe32.Count -ne 1 -or $dll32[0].DirectoryName -cne $exe32[0].DirectoryName) { throw 'No unique actual release x86 build pair' }
    $msi = Join-Path $artifacts ("Aster-$version-x64-WRAPPER-PAYLOAD-QA-UNSIGNED.msi")
    Copy-Item -LiteralPath $msis[0].FullName -Destination $msi
    $inspection = Join-Path $artifacts 'msi-cabinet-evidence.json'
    Run-Logged 'python' @('-B','.github/scripts/aster-installer/verify_msi.py','--msi',$msi,'--dll32',$dll32[0].FullName,'--exe32',$exe32[0].FullName,'--source',$root,'--out',$inspection) 'msi-readonly.log'
    $verified = Get-Content -LiteralPath $inspection -Raw | ConvertFrom-Json
    if ($verified.status -cne 'PASS_MSI_CABINET_READONLY' -or @($verified.cemu).Count -ne 5 -or @($verified.pe).Count -ne 4 -or !$verified.packaged_common_controls_manifest -or $verified.ffmpeg.sha256 -cne $proof.sha256 -or $verified.ffmpeg.size -ne $proof.size) { throw 'MSI payload qualification incomplete' }
    $setup = Join-Path $artifacts ("Aster-Setup-$version-x64-QA-UNSIGNED.exe")
    Run-Logged 'powershell.exe' @('-NoProfile','-STA','-File','src-tauri/setup/Test-ExternalBinaries.ps1','-Msi',$msi) 'external-pin-test.log'
    Run-Logged 'powershell.exe' @('-NoProfile','-STA','-File','src-tauri/setup/Build.ps1','-Msi',$msi,'-Output',$setup) 'setup-wrapper.log'
    Run-Logged 'powershell.exe' @('-NoProfile','-STA','-File','src-tauri/setup/Verify.ps1','-Executable',$setup,'-Msi',$msi,'-Preview',(Join-Path $artifacts 'setup-layout-qa.png')) 'setup-verification.log'
    foreach ($file in @($msi,$setup)) {
        if ((Get-AuthenticodeSignature -LiteralPath $file).Status -ne 'NotSigned') { throw 'Expected unsigned QA artifact; unexpected signature status' }
    }
} finally {
    Run-Logged 'python' @('-B','.github/scripts/cemu-resource/stage_ffmpeg.py','--restore','--destination',$ffmpeg) 'ffmpeg-restore.log'
}
# Only source-QA-identical generated docs/schema and exact semantically unchanged ACL TOMLs may be restored,
# and only in the fresh worktree, after the actual release build and LFS restoration.
if ((Get-FileHash -LiteralPath $metadataReceipt -Algorithm SHA256).Hash -cne $sourceReceiptHash) { throw 'Source metadata receipt changed during packaging' }
Run-Logged 'python' @('-B','.github/scripts/aster-installer/verify_checkout.py','compare-restore','--root',$root,'--sha',$env:GITHUB_SHA,'--receipt',$metadataReceipt) 'fresh-final-checkout.log'
if ((Get-FileHash -LiteralPath 'src-tauri/Cargo.lock' -Algorithm SHA256).Hash -cne $lockBefore.cargo -or
    (Get-FileHash -LiteralPath 'package-lock.json' -Algorithm SHA256).Hash -cne $lockBefore.npm -or
    (Get-FileHash -LiteralPath $cfgPath -Algorithm SHA256).Hash -cne $lockBefore.tauri -or
    (git status --porcelain --untracked-files=no)) { throw 'Tracked files or lock/config changed during QA' }
$report = @{
    status='QA_PACKAGING_VERIFIED_UNSIGNED'; source_version=$version; source_commit=$env:GITHUB_SHA; tree=(git rev-parse 'HEAD^{tree}'); run_id=$env:GITHUB_RUN_ID; run_attempt=$env:GITHUB_RUN_ATTEMPT; runner_image=$env:ImageVersion; rustc=$rustc; lockfiles=$lockBefore; llvm_mingw_sha256=$llvmSha;
    node_passed=[int]$env:SOURCE_NODE_TESTS; rust_passed=[int]$env:SOURCE_RUST_PASSED; rust_ignored=[int]$env:SOURCE_RUST_IGNORED; authenticode='NotSigned (QA only)'; raw_msi_for_wrapper_transform_only=$true; cemu_msi_files=5; x86_libraries_embedded=$true; ffmpeg_sha256=$proof.sha256; lfs_fetched=$false; source_build_scratch_cleaned=$sourceScratchCleaned;
    fresh_exact_commit_worktree=$true; source_metadata_receipt_sha256=$sourceReceiptHash; package_tracked_clean=$true;
    installation_tested=$false; upgrade_tested=$false; uninstall_tested=$false; rollback_tested=$false; native_gui_tested=$false; deployment_ready=$false
}
$report | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath (Join-Path $artifacts 'qualification.json') -Encoding utf8NoBOM
@'
QA ARTIFACTS ONLY — UNSIGNED, NOT A RELEASE.
The raw MSI is the exact payload embedded in Setup.exe; do not install it standalone.
Setup's verified transform pins the WebView2 prerequisite and feature/uninstall behavior.
Read-only cabinet inspection, exact FFmpeg/Cemu/x86 PE checks and WPF transform tests
are not actual installation, upgrade, rollback, live GUI/controllers or Authenticode.
deployment_ready=false.
'@ | Set-Content -LiteralPath (Join-Path $artifacts 'READ-ME-QA-ONLY.txt') -Encoding utf8NoBOM
Copy-Item -LiteralPath (Join-Path $logs 'ffmpeg-stage.json') -Destination (Join-Path $artifacts 'ffmpeg-source-evidence.json')
Copy-Item -LiteralPath $metadataReceipt -Destination (Join-Path $artifacts 'source-metadata-receipt.json')
Copy-Item -LiteralPath (Join-Path $logs 'fresh-final-checkout.log') -Destination (Join-Path $artifacts 'package-checkout-evidence.log')
Get-ChildItem -LiteralPath $artifacts -File | Sort-Object Name | ForEach-Object {
    ((Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant() + '  ' + $_.Name)
} | Set-Content -LiteralPath (Join-Path $artifacts 'SHA256SUMS') -Encoding ascii
"artifact_dir=$artifacts" | Add-Content -LiteralPath $env:GITHUB_OUTPUT -Encoding utf8
Write-Host 'Unsigned MSI/EXE packaging only; native installation/upgrade/uninstall/rollback/gui not tested. deployment_ready=false.'
