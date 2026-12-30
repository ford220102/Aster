# Hosted Windows QA runner only. No host setup, signing, release, or LFS.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_OS -cne 'Windows' -or
    $env:GITHUB_REPOSITORY -cne 'ford220102/Aster' -or $env:GITHUB_REF -cne 'refs/heads/qa/windows-qual-a63cbb5-20261230' -or
    $env:GITHUB_EVENT_NAME -cne 'push' -or $env:GITHUB_WORKFLOW_REF -cne 'ford220102/Aster/.github/workflows/dot-elevated-security-qa.yml@refs/heads/qa/windows-qual-a63cbb5-20261230' -or
    $env:GITHUB_SHA -cnotmatch '^[a-f0-9]{40}$' -or $env:GITHUB_RUN_ID -notmatch '^\d+$' -or $env:GITHUB_RUN_ATTEMPT -notmatch '^\d+$') { throw 'Unexpected QA runner' }
$work = Join-Path $env:RUNNER_TEMP ("aster-compiler-qa-" + $env:GITHUB_RUN_ID + "-" + $env:GITHUB_RUN_ATTEMPT)
$targetRoot = Join-Path $env:GITHUB_WORKSPACE 'src-tauri/target'
$target = Join-Path $targetRoot ("aster-source-target-" + $env:GITHUB_RUN_ID + "-" + $env:GITHUB_RUN_ATTEMPT)
# The unchanged checked_target() in loader_runner.py requires this exact Cargo tree.
foreach ($parent in @($env:GITHUB_WORKSPACE,(Join-Path $env:GITHUB_WORKSPACE 'src-tauri'),$targetRoot)) {
    if (Test-Path -LiteralPath $parent) {
        $item = Get-Item -LiteralPath $parent -Force
        if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected Cargo target ancestor' }
    }
}
if (!(Test-Path -LiteralPath $targetRoot)) { $null = New-Item -ItemType Directory -Path $targetRoot }
$relativeTarget = 'src-tauri/target/' + [IO.Path]::GetFileName($target)
if ((git ls-files -- $relativeTarget) -or $LASTEXITCODE -ne 0) { throw 'Tracked files in disposable source target' }
if ((Test-Path -LiteralPath $work) -or (Test-Path -LiteralPath $target)) { throw 'Unexpected existing QA compiler/target paths' }
$null = New-Item -ItemType Directory -Path $work,$target
$env:GITHUB_SHA | Set-Content -LiteralPath (Join-Path $target '.aster-qa-target') -Encoding ascii -NoNewline
$zip = Join-Path $work 'llvm-mingw-20261020-ucrt-x86_64.zip'
$sha = 'fd5462b7f5d93b2ff981fcd3f9c7e427e47f3203c64ea91c27bcc444eebd74cd'
Invoke-WebRequest -Uri 'https://github.com/mstorsjo/llvm-mingw/releases/download/20261020/llvm-mingw-20261020-ucrt-x86_64.zip' -OutFile $zip -TimeoutSec 300
if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ine $sha) { throw 'LLVM MinGW archive SHA mismatch' }
Expand-Archive -LiteralPath $zip -DestinationPath $work
$compiler = Join-Path $work 'llvm-mingw-20261020-ucrt-x86_64/bin/i686-w64-mingw32-clang.exe'
if (!(Test-Path -LiteralPath $compiler -PathType Leaf)) { throw 'Pinned x86 compiler missing' }
& $compiler --version
if ($LASTEXITCODE -ne 0) { throw 'Compiler cannot execute' }
$triple = & $compiler -dumpmachine
if ($LASTEXITCODE -ne 0 -or $triple -notmatch '^i[3-6]86.*(?:windows|mingw)') { throw "Not an actual i686 Windows target: $triple" }
# The actual source test build must now create both structurally valid PE32 helpers; debug fallback is forbidden too.
@("ASTER_CC_32=$compiler",'ASTER_REQUIRE_32BIT=1',"ASTER_LLVM_ARCHIVE=$zip","ASTER_LLVM_SHA=$sha","CARGO_TARGET_DIR=$target","ASTER_SOURCE_TARGET_DIR=$target",'CARGO_INCREMENTAL=0','CARGO_PROFILE_TEST_DEBUG=0') |
    Add-Content -LiteralPath $env:GITHUB_ENV -Encoding utf8
