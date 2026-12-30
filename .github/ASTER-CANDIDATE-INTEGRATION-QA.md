# ASTER fork — candidate integration and release qualification

**Scope:** `ford220102/Aster` only. No upstream submission, no changes to
PLASMA/Aurora, no production release, no main-branch merge without approval.
**Budget:** 0 PLN. **Concurrency:** at most one active Windows CI job.

## Provenance and current boundaries

- Dot's Windows CI #52772849153 targets exact commit
  `9beb8118a460329f9c262d943911dc386fac4ef0`; it does **not** test this
  independent QA branch.
- This branch introduces source-only hardening for Windows x86 helper builds,
  GLib provenance output protection, and regression tests.
- A static source check or passing Node suite is **not** evidence of a working
  Windows runtime or installer. All final gates must apply to the **same**
  integrated commit and exact Cargo.lock/package-lock.json.
- Never suppress RustSec findings, treat timeouts as PASS, modify the published
  GLib advisory, or remove failing test coverage.

## P0 — Preserve evidence / integrate safely

1. Preserve the old Windows CI failures and their full commit hashes.
2. Finish the current Windows CI before scheduling another Windows job.
3. Independently review and integrate changes into a *new* QA candidate, not
   the live Dot branch or `main`. Do not force-push or overwrite Dot's commits.
4. Confirm changes with a clean diff; resolve conflicts by code review rather
   than automatically choosing one side.
5. Freeze the resulting commit SHA; mark all earlier results stale where the
   tested files or dependencies changed.

## P1 — Dependency / RustSec qualification

- Audit the **real build** `src-tauri/Cargo.lock` with `cargo audit --file
  src-tauri/Cargo.lock --deny yanked`. Record all warnings, vulnerability
  findings, yanked results, timeouts and the complete advisory DB version.
- Fail closed on any inability to finish the registry/yanked check. Retrying
  bounded transient network failures is allowed; ignoring them is not.
- Independently hash-check the complete vendored GLib backport, verify its
  original package identity and patched source, and retain the historical
  `RUSTSEC-2024-0429` warning in the *separate* audit mirror.
- The GLib mirror represents the **original published** crate, NOT the patched
  source in the application. An absence of a cached sparse-index entry is an
  audit infrastructure error, not evidence of a newly vulnerable binary.
  The mirror's cargo-audit invocation must be permitted to fetch missing
  metadata, while still denying yanked and rejecting incomplete checks.
- No claim of independent live validation of all registry packages until the
  network verification has actually completed.

## P2 — Windows Loader and runtime

- Inspect the manifest embedded in every real generated Rust test EXE and the
  actual application image.
- Confirm the **loaded** Common Controls assembly and its export
  `TaskDialogIndirect`, not just the checked-in manifest's XML.
- Execute the real Windows Rust tests with the original exit codes intact.
  `0xc0000139` is FAIL; a successful import probe or synthetic test is not a
  successful native runtime test. Do not copy or replace system DLLs.
- Record any distinct compiler, linker, test, loader and application failures.

## P3 — x86 / packaging integrity

The files `src-tauri/build.rs` and `src-tauri/build-pe32-verify.rs` implement
the x86 helper release gate:

- Windows **release** builds and explicit `ASTER_REQUIRE_32BIT=1` require
  real outputs for both the 32-bit DLL and EXE.
- Each output must have a valid DOS header, PE signature, x86 machine type,
  PE32 format, coherent COFF/optional/section headers and the correct DLL flag.
- Absent compilers, empty placeholders, malformed images or compiler errors
  must not be reported as a successful release build.
- These checks are **necessary, not sufficient**. Independently execute
  runtime, anti-tamper, driver and installer tests before release.

## P4 — Test commands for the candidate

```powershell
# On an isolated Windows runner after checkout of the exact candidate SHA:
python -B -m unittest discover -s .github/scripts/aster-security -p 'test_*.py' -v
if ($LASTEXITCODE -ne 0) { throw 'Security policy QA failed' }
rustc --edition=2021 --test src-tauri/build-pe32-verify.rs -o "$env:RUNNER_TEMP/aster-pe32-qa.exe"
if ($LASTEXITCODE -ne 0) { throw 'PE32 QA compiler failed' }
& "$env:RUNNER_TEMP/aster-pe32-qa.exe"
if ($LASTEXITCODE -ne 0) { throw 'PE32 QA tests failed' }
```

These focused tests complement, but never replace, locked npm tests, actual
Cargo Audit, Cemu provenance/resource staging, full Windows Rust execution,
source builds, and subsequent installer tests.

## P5 — MSI/EXE qualification (no release without approval)

After all source/security gates PASS *on the same commit*, produce test-only
MSI and EXE on Windows with validated resource hashes, actual x86 tools,
installer paths, metadata, logs and expected components. Test install,
first launch, game-save retention, update, uninstall and rollback in an
isolated Windows environment. Mark Authenticode signing as NOT SIGNED if there
is no trusted signing certificate; do not claim a valid signature.

## P6 — Xbox/controller/media behavior

Qualify controller input (including concurrent controllers), overlays,
full-screen and 720p–4K layouts, Steam/Discord/Moonlight integrations,
library discovery, music playback, account boundaries and game-save security.
Source-level mock tests do not establish physical gamepad or GPU behavior.

## P7 — Honest release gate and handoff

The final report must show exact candidate SHA, Node test count, Windows Rust
test count, Cargo Audit outcome and all warnings, native loader status,
32-bit helper hashes, installer hashes and actual test evidence. Set
`deployment_ready=false` until **every mandatory gate** passes and the user
explicitly approves production publication. Upstream Aster PR #80 was closed
without merge: do not submit automated comments or PRs there.
