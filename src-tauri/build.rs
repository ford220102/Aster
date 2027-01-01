fn main() {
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
    let windows = tauri_build::WindowsAttributes::new().app_manifest(include_str!("aster.exe.manifest"));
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
    let configured = std::env::var("ASTER_CC_32").ok();
    let require_32 = configured.is_some() || std::env::var("ASTER_REQUIRE_32BIT").is_ok_and(|value| value == "1" || value.eq_ignore_ascii_case("true"));
    let compiler = configured.unwrap_or_else(|| "i686-w64-mingw32-clang".into());
    let build = |to: &std::path::Path, what: &[&str]| {
        let done = std::process::Command::new(&compiler)
            .args(["-std=c11", "-O2", "-DUNICODE", "-D_UNICODE", "-static", "-s", "-Wl,--kill-at", "-Wl,--no-insert-timestamp"])
            .args(what).arg("-o").arg(to).args(["-luser32", "-lkernel32"]).status();
        match done {
            Ok(status) => {
                assert!(status.success(), "{} failed to build", to.display());
                assert_eq!(pe_machine(to).expect("32-bit PE header"), 0x014c, "{} is not x86", to.display());
                true
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound && !require_32 => false,
            Err(error) => panic!("{} could not be built with {compiler}: {error}", to.display()),
        }
    };
    if !build(&dll, &["-shared", "in-game/shared.c", "in-game/direct3d11.c", "in-game/direct3d9.c", "in-game/direct3d8.c", "in-game/screen.c"])
        || !build(&exe, &["-municode", "-mwindows", "in-game/enter_32.c"]) {
        println!("cargo:warning={compiler} is not here: Aster is built without its library for 32-bit games");
        for file in [&dll, &exe] { std::fs::write(file, []).expect("game library placeholder"); }
    }
}

// Reject mislabeled x64/ARM or empty files even when the compiler returned success.
fn pe_machine(path: &std::path::Path) -> std::io::Result<u16> {
    use std::io::{Read, Seek, SeekFrom};
    let invalid = || std::io::Error::new(std::io::ErrorKind::InvalidData, "invalid PE header");
    let mut file = std::fs::File::open(path)?;
    let mut dos = [0u8; 64];
    file.read_exact(&mut dos)?;
    if &dos[..2] != b"MZ" { return Err(invalid()); }
    let offset = u32::from_le_bytes(dos[60..64].try_into().unwrap());
    file.seek(SeekFrom::Start(u64::from(offset)))?;
    let mut pe = [0u8; 6];
    file.read_exact(&mut pe)?;
    if &pe[..4] != b"PE\0\0" { return Err(invalid()); }
    Ok(u16::from_le_bytes([pe[4], pe[5]]))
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