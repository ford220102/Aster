# ASTER fork: Windows CI #52772849153 failure triage
Date: 2026-12-30. This is diagnostic evidence, not release approval.

## Verified CI evidence

- GitHub Actions run: https://github.com/ford220102/Aster/actions/runs/52772849153
- Exact tested commit: `9beb8118a460329f9c262d943911dc386fac4ef0`.
- Outcome: **completed / failure**, updated 2026-12-30T15:02:54Z.
- Frontend/Node stage: **PASS**; pinned CemuReady stage: **PASS**.
- Cargo Audit stage: **FAIL**. The build-lock audit completed, and the GLib
  mirror's historical provenance check ran 5/5 tests, but the **mirror**
  cargo-audit run attempted `--no-fetch --deny yanked` on a fresh Windows
  runner, lacked its cached `glib` crates.io record, and twice printed
  `No such crate in crates.io index: glib`. It correctly failed closed.
- The independent branch changes the mirror invocation to allow registry
  fetches and retains `--deny yanked` and refusal to accept incomplete results.
  **That fix is not yet Windows CI verified.**
- Windows Rust test executable loaded, its embedded Common Controls 6 manifest
  gate passed, and the test harness executed. The prior startup loader failure
  `0xc0000139` **was not encountered for this test executable**.
  This does not certify the packaged application or every dependent executable.
- Final native Rust summary: **2295 passed, 13 failed, 45 ignored**.
  Cargo exited 101. Direct import probes were diagnostic only.
- MSI, EXE, 32-bit game components, physical controllers, GPU UI and
  installer/driver behavior: **NOT TESTED**. `deployment_ready=false`.

## Full list of 13 failing Rust tests

| Area | Exact failing test suffix | Observed symptom / next investigation |
|---|---|---|
| BIOS | `mgba_firmware_is_optional_and_scoped_to_the_platform` | Windows temp-folder canonical long path vs `RUNNER~1` 8.3 alias; verify secure canonical path comparison without weakening directory confinement. |
| BIOS | `sky_engine_data_is_confined_to_an_unmodified_managed_system_directory` | Returned None for managed `system` directory; investigate canonicalization/ownership/INI validation. |
| Azahar | `the_pad_takes_the_keyboard_buttons_but_never_a_players_own_mapping` | SDL 3 D-pad expected `hat:0`; distinguish fixture, identifier and mapping logic, preserve player mapping. |
| CCI | `titles_are_read_from_a_cci_image` | CCI title ID None instead of `4D530004.1`; check reader, index and fixture layout. |
| Emulator settings | `every_emulator_but_melonds_has_settings_per_game` | Unwrap None for a missing definition; identify which emulator/key before changing coverage. |
| ROM discovery | `missing_roms_are_pruned_only_while_the_folder_is_available` | Empty list instead of one removable `emu-e20`; check file/short-path identity and no false removals. |
| Diagnostics | `codes_are_unique_lowercase_and_dotted` | Test rejected valid public code `rpcs3.ps_button_cleared` because digit 3 was not allowed. Source-only test correction on independent branch; no renaming of published code. |
| Gaming mode | `borderless_fills_the_monitor_and_restores_only_the_owned_fixture` | Windows test assertion returned zero instead of success for desktop transition; isolate Windows desktop/window ownership. |
| In-game settings | `the_own_screen_of_a_game_is_remembered_until_it_goes_wrong` | Test searched string `own` and matched existing JSON key `known`. Corrected to inspect the exact `own` field on independent branch. |
| Launch curtain | `private_desktop_keeps_controls_reachable_behind_live_host` | Actual host RECT [0,0,800,638] vs [0,0,800,600]; investigate DPI/frame adjustment without disabling visibility assertions. |
| Linked folders | `a_chosen_executable_keeps_the_game_across_syncs` | Canonical linked executable rejected on Windows; inspect 8.3/long path and containment checks. |
| Linked folders | `directory_and_file_exceptions_reconcile_by_path_segments` | Uppercase exclusion failed to match file; verify canonical path segments and case-insensitive Windows behavior. |
| Linked folders | `steam_folders_use_the_installed_title_and_skip_launch_helpers_and_transfers` | Managed Steam install was added again; verify canonical install-folder matching and skip policy. |

## Candidate fixes prepared but NOT YET TESTED

- `failure.rs`: permit numeric characters in published dotted diagnostic
  codes (including `rpcs3`); retain uniqueness and stable identifiers.
- `in_game.rs`: assert omission of the exact JSON `own` key, not absence
  of the substring from another field such as `known`.
- `emulator_bios.rs`: construct and clean up fixture paths consistently
  using the same actual Windows temp-directory identity, avoiding
  `RUNNER~1` vs `runneradmin` alias mismatches. This is test-only.
- `linked_folders.rs`: standardize the test fixture's initial Windows
  temp path, preserving production containment/security checks.
- `azahar_video.rs`: compare actual parsed Qt INI controls rather than
  exact whitespace around `=`, retaining original SDL2/SDL3 values.

The changes above address *possible* causes of 8 of the 13 failing
cases, but **zero of those 8 is independently marked PASS** until
the full real Windows run confirms them. The 5 still requiring
targeted investigation are CCI title detection, native emulator
settings, missing-ROM pruning, Windows desktop/game mode, and
DWM launch-curtain geometry. Never hide remaining failures via
`#[ignore]`, test filters, unconditional returns, forced success
or weakened security.

## Upstream review, not an instruction to submit

As of 2026-12-30: LoZazaMastro/Aster upstream has 16 open Issues
(including maintainer policy #81) and two open PRs (#70 OpenSense,
#74 Steam Controller). Upstream PR #80 is **closed, not merged**;
the maintainer requires human understanding, local testing and review,
and rejects recurring AI/bot reports. No upstream auto-comments or PRs.

- Functional issue areas: #48 overlay/Home, #50 dead zones,
  #51 trophies, #53 music, #62 achievements, #69 Xbox Store/News,
  #71 Moonlight, #72 HLTB/time tracking, #73 per-game controller,
  #75 Discord voice, #76 wishlist, #77 volume, #78 DualShock pair,
  #79 game status. #31 is a donation announcement, not a bug.
- Upstream Actions checked: recent successful **GitHub Pages** jobs;
  these are NOT evidence of a passing Windows Rust build.
- Latest published upstream release checked: **v1.3.6**,
  published 2026-12-29T09:12:52Z. The author's announced future
  security fixes must not be presumed released.
- Upstream Projects and Pulse content could not be retrieved
  through the available GitHub connector/browser paths; do not
  pretend to have audited inaccessible boards or graphs.

## Honest next candidate gate

1. Preserve this failed run and its diagnostic logs.
2. Keep the Dot candidate and independent QA branch separate until
   code reviewed and reconciled with any newer Dot work.
3. Run focused local/source tests for the two corrected assertions,
   Rust PE32 verifier, and GLib security policy tests. Mark new
   tests NOT TESTED until actual execution.
4. Debug all remaining Windows tests by root cause. Prioritize
   path alias/containment, emulator settings and desktop/UI behavior.
5. Freeze one combined commit (with exact Cargo.lock and npm lock),
   then trigger at most one Windows CI after the prior job completes.
6. Require complete Node, build-lock Cargo Audit, historical GLib
   provenance, real Rust and installer resource tests to PASS on the
   **same** tested commit. Preserve all warnings and 45 baseline
   ignored cases for explicit review.
7. Only then create isolated test-only Windows MSI/EXE and test
   installation, launch, controllers, UI at 720p–4K, rollback and
   removal. If unsigned, label unsigned; never claim signing PASS.
8. No production publication or merge into `main` without a
   human's review of the test evidence and the user's explicit
   approval. Budget: 0 PLN.

ASTER remains completely separate from PLASMA and Aurora.
