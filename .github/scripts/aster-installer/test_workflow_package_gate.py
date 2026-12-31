"""Static workflow policy regressions; no PowerShell or CI execution."""
from pathlib import Path
import unittest
import re
import importlib.util
import tempfile
ROOT=Path(__file__).resolve().parents[3]
WORKFLOW=(ROOT/'.github/workflows/dot-elevated-security-qa.yml').read_text(encoding='utf-8')
PREP=(ROOT/'.github/scripts/aster-installer/Prepare-Compiler.ps1').read_text(encoding='utf-8')
BUILD=(ROOT/'.github/scripts/aster-installer/Build-QA.ps1').read_text(encoding='utf-8')

class WorkflowPolicy(unittest.TestCase):
    def cut(self,start,end):return WORKFLOW[WORKFLOW.index(start):WORKFLOW.index(end)]
    def test_existing_branch_and_single_job(self):
        self.assertIn('qa/windows-qual-a63cbb5-20261230',WORKFLOW);self.assertIn('group: aster-windows-qual-a63cbb5-20261230',WORKFLOW);self.assertIn('cancel-in-progress: false',WORKFLOW);self.assertEqual(WORKFLOW.count('runs-on:'),1);self.assertNotIn('workflow_dispatch:',WORKFLOW)
    def test_exact_source_gates_before_packaging(self):
        self.assertLess(WORKFLOW.index('id: compiler'),WORKFLOW.index('id: rust'));self.assertLess(WORKFLOW.index('id: rust'),WORKFLOW.index('id: package'))
        package=self.cut('id: package','- name: Retain verified unsigned QA artifacts');self.assertIn('success()',package)
        for step in ('frontend','audit','cemu','compiler','rust'):self.assertIn(f"steps.{step}.conclusion == 'success'",package)
        self.assertIn('SOURCE_QUALIFIED_SHA: ${{ steps.rust.outputs.qualified_sha }}',package)
    def test_no_lfs_download_or_pointer_msi(self):
        self.assertIn("GIT_LFS_SKIP_SMUDGE: '1'",WORKFLOW);self.assertIn('lfs: false',WORKFLOW);self.assertNotIn('git lfs pull',WORKFLOW+PREP+BUILD)
        self.assertLess(BUILD.index("'--installer',$installer,'--destination',$ffmpeg"),BUILD.index("'--bundles','msi'"))
        self.assertIn("'--restore','--destination',$ffmpeg",BUILD);self.assertIn('} finally {',BUILD);self.assertIn('$verified.ffmpeg.sha256 -cne $proof.sha256',BUILD)
    def test_real_compiler_required_for_debug_and_release(self):
        self.assertIn('fd5462b7f5d93b2ff981fcd3f9c7e427e47f3203c64ea91c27bcc444eebd74cd',PREP);self.assertIn("'ASTER_REQUIRE_32BIT=1'",PREP);self.assertIn('i686-w64-mingw32-clang.exe',PREP);self.assertIn('-dumpmachine',PREP)
        self.assertIn("$env:ASTER_REQUIRE_32BIT -cne '1'",WORKFLOW);self.assertIn("$env:ASTER_REQUIRE_32BIT -cne '1'",BUILD)
    def test_counts_and_existing_audit_not_weakened(self):
        for text in ('# tests 577','# pass 577','# fail 0','# skipped 0','$passed -ne 2352','$ignored -ne 45','cargo test --locked'):self.assertIn(text,WORKFLOW)
        self.assertEqual(WORKFLOW.count('--deny yanked'),2);self.assertIn('audit_lofty_provenance.py',WORKFLOW);self.assertNotIn('continue-on-error: true',WORKFLOW)
    def test_exact_integrated_source_blob_gate(self):
        expected = {'src-tauri/src/discord_api.js': 'f7e7dd2da518da7c2a82894005ededd401f7632d', 'src-tauri/src/guide.rs': '0e334abd5129a4e29cff9644546aee876004dfe8', 'src-tauri/src/lossless_scaling.rs': 'b89841b2430fe71ab692bfcc3565c2912503edfe', 'src-tauri/src/xbox_store.rs': '512b31277624416843faa9c40843a65f74e34fd0', 'src/asterApi.ts': '327536bf3714f4125a3ddd1b47ce22c33bb49530', 'src/components/ControlCenterWidgets.tsx': '19fcc0e9096149b209ba4bfc4124dc7535aa1a45', 'src/components/controlCenterNews.ts': '7542f3441369fb8a65b993e6d9906099666c250a', 'src/components/newsIssue69Selection.test.mjs': 'a49180ca3d595e3fbaa3f920a7a0bfb47db2b9fb', 'src/controlCenterHandover.test.mjs': 'fc238de3db75626f5524ea31ca5f5f1dcf317cec', 'src/controlCenterWindow.ts': '756fb8af4b0d4f92de0e1bc21510c9d41dda0c19', 'src/discordGuildVoiceFollow.test.mjs': '5c958988491e14bd9fabf559b92cf1de9a9dcd70'}
        section=self.cut('$expectedPayload = @{','Unexpected exact QA source version')
        found=dict(re.findall(r"^\s*'([^']+)' = '([0-9a-f]{40})'\s*$",section,re.M))
        self.assertEqual(found,expected); self.assertIn('HEAD:',section); self.assertEqual(len(found),11)
    def test_new_named_regressions_and_tap_gate(self):
        expected = ['Settings handoff keeps the detached popup and game hold until main focus is requested', 'viewing a server subscribes it and fills the actual channel roster', 'active voice follows the guild, throttles, and follows again after idle interval', 'failed dispatch is retryable, and a different signed-in account does not inherit throttle', 'audible members from this exact connected room fill missing roster; duplicates are removed', 'a connecting or mismatched RTC room never contributes participants', "missing user names request only scoped unseen guild members and don't repeat", 'a malformed requested guild does not trigger a subscription', "Uruguay's general papers remain when Politics is off and no selected topic exists", 'matched sports articles do not silently include disabled general politics', 'a configured selected-topic feed must not be bypassed whilst empty or loading', 'unresolved custom feed discovery must not force a fallback', 'fallback does not show explicitly disabled technology or ordinary political feed', 'all topics disabled or no selected feeds stay empty', 'no topic restriction retains all selected headlines and board category stays strict', 'feed discovery truth comes from actual hook and existing FeedEntry fields']
        section=self.cut('$requiredNode = @(','if ($requiredNode.Count')
        actual=[x.strip()[1:-1].replace("''", "'") for x in section.splitlines()[1:] if x.strip().startswith("'")]
        self.assertEqual(actual,expected); self.assertEqual(len(actual),16)
        self.assertIn('[regex]::Matches($nodeText,$pattern).Count -ne 1',WORKFLOW)
        self.assertIn('lossless_scaling::tests::a_set_aside_host_may_resume_only_if_its_picture_is_gone',WORKFLOW)
        self.assertIn('xbox_store::tests::list_language_fallback_keeps_the_market',WORKFLOW)
        self.assertIn('[regex]::Matches($nativeText,$pattern).Count -ne 1',WORKFLOW)
        self.assertIn("SOURCE_NODE_TESTS -cne '577'",BUILD); self.assertIn("SOURCE_RUST_PASSED -cne '2352'",BUILD)
        self.assertIn("$version -cne '1.3.6'",BUILD); self.assertIn('source_version=$version',BUILD)
    def test_actual_loader_accepts_source_target_policy(self):
        # Obtain the actual source target root and suffix from the preparation script,
        # not a second handwritten model of checked_target().
        root_match=re.search(r"^\$targetRoot = Join-Path \$env:GITHUB_WORKSPACE '([^']+)'$",PREP,re.M)
        target_match=re.search(r'^\$target = Join-Path \$targetRoot \("([^"]+)" \+ \$env:GITHUB_RUN_ID \+ "-" \+ \$env:GITHUB_RUN_ATTEMPT\)$',PREP,re.M)
        self.assertIsNotNone(root_match);self.assertIsNotNone(target_match)
        source = ROOT/'.github/scripts/aster-loader/loader_runner.py'
        spec=importlib.util.spec_from_file_location('actual_aster_loader',source)
        loader=importlib.util.module_from_spec(spec);spec.loader.exec_module(loader)
        with tempfile.TemporaryDirectory() as td:
            workspace=Path(td)/'workspace';run_temp=Path(td)/'runner-temp'
            child=target_match[1]+'123-1'
            actual=workspace/root_match[1]/child/'debug/deps/aster_lib-0123456789abcdef.exe'
            old=run_temp/child/'debug/deps/aster_lib-0123456789abcdef.exe'
            sibling=workspace/'src-tauri/target-other'/child/'aster_lib-0123456789abcdef.exe'
            for exe in (actual,old,sibling):
                exe.parent.mkdir(parents=True,exist_ok=True);exe.touch()
            env={'GITHUB_ACTIONS':'true','RUNNER_OS':'Windows','GITHUB_REPOSITORY':'ford220102/Aster','GITHUB_REF':'refs/heads/qa/windows-qual-a63cbb5-20261230','GITHUB_WORKSPACE':str(workspace)}
            self.assertEqual(loader.checked_target([str(actual),'--show-output'],env,platform='win32'),actual.resolve())
            for exe in (old,sibling):
                with self.assertRaisesRegex(ValueError,'outside the exact Cargo target tree'):
                    loader.checked_target([str(exe)],env,platform='win32')
        self.assertIn('CARGO_TARGET_DIR=$target',PREP)
        self.assertIn("$sourceTargetRoot = Join-Path $env:GITHUB_WORKSPACE '"+root_match[1]+"'",BUILD)
        self.assertIn('$sourceTarget = Join-Path $sourceTargetRoot ("'+target_match[1]+'"',BUILD)
        self.assertIn("$env:CARGO_TARGET_DIR = Join-Path $work 'target'",BUILD)
        self.assertIn("$release = Join-Path $env:CARGO_TARGET_DIR 'x86_64-pc-windows-msvc/release'",BUILD)

    def test_source_target_cleanup_proof(self):
        self.assertIn("Test-Path -LiteralPath $target",PREP)
        self.assertIn('git ls-files -- $relativeTarget',PREP)
        self.assertIn("Join-Path $target '.aster-qa-target'",PREP)
        self.assertIn("Join-Path $sourceTarget '.aster-qa-target'",BUILD)
        self.assertIn('git ls-files -- $relativeSourceTarget',BUILD)
        self.assertIn('Get-Content -LiteralPath $sourceMarker.FullName -Raw',BUILD)
        self.assertIn('[IO.Path]::GetFullPath($sourceTargetRoot)',BUILD)
        self.assertIn('Get-ChildItem -LiteralPath $sourceTarget -Recurse -Force -Attributes ReparsePoint',BUILD)
        self.assertEqual(BUILD.count('cargo clean --manifest-path src-tauri/Cargo.toml --target-dir $sourceTarget'),1)
        self.assertLess(BUILD.index('Source target ownership marker invalid'),BUILD.index('cargo clean --manifest-path'))
        self.assertIn('Unexpected existing QA compiler/target paths',PREP)
    def test_fresh_package_checkout_admission(self):
        self.assertIn('verify_checkout.py clean --root "$env:GITHUB_WORKSPACE"',WORKFLOW)
        self.assertIn('verify_checkout.py capture --root "$env:GITHUB_WORKSPACE"',WORKFLOW)
        self.assertLess(WORKFLOW.index('Installer config not restored'),WORKFLOW.index('verify_checkout.py capture'))
        self.assertIn("worktree','add','--detach',$checkout,$env:GITHUB_SHA",BUILD)
        self.assertIn("Set-Location -LiteralPath $checkout",BUILD)
        self.assertLess(BUILD.index("worktree','add"),BUILD.index("'fresh-clean.log'"))
        self.assertLess(BUILD.index("'fresh-clean.log'"),BUILD.index("'fresh-npm-ci.log'"))
        self.assertLess(BUILD.index("'fresh-npm-ci.log'"),BUILD.index("'fresh-npm-clean.log'"))
        self.assertLess(BUILD.index("'ffmpeg-restore.log'"),BUILD.index("'compare-restore'"))
        self.assertIn("source_metadata_receipt_sha256=$sourceReceiptHash",BUILD)
        self.assertIn("package_tracked_clean=$true",BUILD)
        self.assertNotIn("git restore",BUILD.lower())
    def test_release_x86_selection_uses_exact_fresh_target(self):
        self.assertIn("Unexpected pre-existing release target",BUILD)
        self.assertLess(BUILD.index("Unexpected pre-existing release target"),BUILD.index("'--bundles','msi'"))
        self.assertIn("'--msi',$msi,'--release',$release,'--source',$root",BUILD)
        self.assertNotIn("build/aster-*/out/aster_in_game_32",BUILD)
        self.assertIn("PASS_RELEASE_EMBEDDED_X86_PAIR",BUILD)
    def test_unsigned_not_release_and_success_only_artifact(self):
        self.assertIn('contents: read',WORKFLOW);self.assertNotIn('contents: write',WORKFLOW);self.assertNotIn('gh release',WORKFLOW+BUILD);self.assertIn("'--no-sign'",BUILD);self.assertIn('bundle.createUpdaterArtifacts -ne $false',BUILD);self.assertIn('Get-AuthenticodeSignature',BUILD)
        upload=self.cut('- name: Retain verified unsigned QA artifacts','- name: Report installer limitations');self.assertIn("steps.package.conclusion == 'success'",upload);self.assertIn('retention-days: 1',upload);self.assertIn('if-no-files-found: error',upload)
    def test_msi_wrapper_readonly_no_install_claim(self):
        for name in ('verify_msi.py','Test-ExternalBinaries.ps1','setup/Build.ps1','setup/Verify.ps1','packaged_common_controls_manifest','setup-layout-qa.png'):self.assertIn(name,BUILD)
        self.assertNotIn('msiexec',BUILD.lower());self.assertIn('deployment_ready=$false',BUILD);self.assertIn('installation_tested=$false',BUILD)
if __name__=='__main__':unittest.main()
