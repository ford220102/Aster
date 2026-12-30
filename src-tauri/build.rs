#[path = "build-pe32-verify.rs"]
mod pe32verify;

fn main() {
    println!("cargo:rerun-if-changed=build-pe32-verify.rs");
    let dir = "vendor/kodi-bitstream";
    println!("cargo:rerun-if-changed={dir}");
    cc::Build::new()
        .cpp(true)
        .file(format!("{dir}/BitstreamReader.cpp"))
        .file(format!("{dir}/codec.cpp"))
        .compile("kodi_bitstream");
    game_library("aster_display_lock.dll", &["display-lock/display_lock.c"], &[]);
    game_library("aster_in_game.dll", &["in-game/shared.c", "in-game/direct3d11.c", "in-game/direct3d9.c", "in-game/screen.c", "in-game/vulkan_layer.c"], &["in-game/in_game.h", "in-game/vulkan_layer.h"]);
    game_library_32();
    // Tauri's own manifest plus Windows 10 and 11: without that line Windows tells every library in this process
    // that it runs on Windows 8, and Lossless Scaling then captures nothing (black screen, 27 Dec).
    println!("cargo:rerun-if-changed=aster.exe.manifest");
    println!("cargo:rerun-if-changed=aster-manifest.rc");
    // Tauri 2.7.4 uses embed-resource::compile(), which links resources to
    // Cargo binary targets only. Unit-test EXEs consequently load Common
    // Controls v5 and fail to import TaskDialogIndirect before the harness.
    // Compile the identical manifest once for every linkable target. Leave
    // Tauri responsible for icon/version resources, without a second manifest.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        embed_resource::compile_for_everything("aster-manifest.rc", embed_resource::NONE)
            .manifest_required()
            .expect("Aster Common Controls v6 manifest is required");
    }
    let windows = tauri_build::WindowsAttributes::new_without_app_manifest();
    if let Err(error) = tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows)) {
        println!("{error:#}");
        std::process::exit(1);
    }
}

/// The same library for 32-bit games, and the small 32-bit program that has Windows bring it in. Aster itself is 64-bit:
/// a compiler of its own makes them. Without one Aster is built all the same, and leaves 32-bit games as they are.
fn game_library_32() {
    println!("cargo:rerun-if-changed=in-game/enter_32.c");
    println!("cargo:rerun-if-changed=in-game/direct3d8.c");
    println!("cargo:rerun-if-env-changed=ASTER_CC_32");
    println!("cargo:rerun-if-env-changed=ASTER_REQUIRE_32BIT");
    let out = std::path::PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"));
    let (dll, exe) = (out.join("aster_in_game_32.dll"), out.join("aster_in_game_32.exe"));
    let compiler = std::env::var("ASTER_CC_32").unwrap_or_else(|_| "i686-w64-mingw32-clang".into());
    let windows_target = std::env::var("TARGET").unwrap_or_default().contains("-windows-");
    // A Windows release must never embed empty 32-bit game helpers as though
    // they were genuine executables. Non-release source QA retains the old
    // placeholder fallback so Windows x64 Rust unit tests remain possible.
    // Fail closed on Windows release builds, or under the explicit QA gate.
    // A non-release test can still run without the cross-compiler, but release
    // artifacts must include real, non-empty 32-bit game helpers.
    let required = (windows_target && std::env::var("PROFILE").as_deref() == Ok("release"))
        || std::env::var("ASTER_REQUIRE_32BIT").as_deref() == Ok("1");
    let build = |to: &std::path::Path, what: &[&str]| -> bool {
        let status = std::process::Command::new(&compiler)
            .args(["-std=c11", "-O2", "-DUNICODE", "-D_UNICODE", "-static", "-s", "-Wl,--kill-at", "-Wl,--no-insert-timestamp"])
            .args(what).arg("-o").arg(to).args(["-luser32", "-lkernel32"]).status();
        match status {
            Ok(status) if status.success() => {}
            Ok(status) => panic!("{} failed to build with exit status {}", to.display(), status),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound && !required => return false,
            Err(error) => panic!("required 32-bit compiler {compiler} could not build {}: {error}", to.display()),
        }
        pe32verify::verify_x86_pe32(to, to == dll.as_path());
        true
    };
    // Independently check both outputs, even if the first helper was missing.
    // Avoid short-circuit evaluation concealing a failing second helper build.
    let dll_ok = build(&dll, &["-shared", "in-game/shared.c", "in-game/direct3d11.c", "in-game/direct3d9.c", "in-game/direct3d8.c", "in-game/screen.c"]);
    let exe_ok = build(&exe, &["-municode", "-mwindows", "in-game/enter_32.c"]);
    if !dll_ok || !exe_ok {
        println!("cargo:warning=32-bit compiler {compiler} unavailable: non-release source QA will contain EMPTY 32-bit helper placeholders; not qualified for MSI/EXE");
        for file in [&dll, &exe] { std::fs::write(file, []).expect("game library placeholder"); }
    }
}


/// A library loaded into games (display-lock, in-game), built as its own DLL and embedded in aster.exe,
/// which writes it out next to its data when a game needs it.
fn game_library(name: &str, sources: &[&str], headers: &[&str]) {
    for file in sources.iter().chain(headers) { println!("cargo:rerun-if-changed={file}"); }
    let out = std::path::PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"));
    let dll = out.join(name);
    let target = std::env::var("TARGET").unwrap_or_default();
    if !target.contains("windows") || !target.starts_with("x86_64") {
        std::fs::write(&dll, []).expect("game library placeholder");
        return;
    }
    let compiler = cc::Build::new().get_compiler();
    let mut command = compiler.to_command();
    command.args(["/nologo", "/std:c11", "/O2", "/LD", "/MT"]).args(sources);
    command.arg(format!("/Fe{}", dll.display()));
    command.arg(format!("/Fo{}\\", out.display()));
    if compiler.is_like_clang_cl() { command.arg("-fuse-ld=lld"); }
    // The same source gives the same file: an unchanged library is not a new one to Windows' protections.
    command.args(["/link", "/Brepro", "user32.lib", "kernel32.lib"]);
    let status = command.status().expect("game library compiler");
    assert!(status.success(), "{name} failed to build");
}