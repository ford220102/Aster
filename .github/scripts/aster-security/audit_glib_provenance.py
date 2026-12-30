"""Preserve upstream RustSec visibility for Aster's exact GLib 0.18.5 source backport.

Cargo audit intentionally skips path packages such as the local GLib patch.
Verify the complete original-file manifest, exact approved correction, and lock
identity; then make a separate audit-only lock with original registry metadata.
Never alter the build lock or relax any advisory/yanked policy.
"""
import argparse
import hashlib
from pathlib import Path, PurePosixPath
import re
import stat
import tomllib

VERSION = "0.18.5"
REGISTRY = "registry+https://github.com/rust-lang/crates.io-index"
CHECKSUM = "233daaf6e83ae6a12a52055f568f9d7cf4671dabb78ff9560ab6da230ce00ee5"
ORIGINAL_MANIFEST = "c977877cf8a028d8e42fc2ce60cd85ae193c8959147d5560ed1958b9bfba6875"
PATCH_SHA = "430e067626717bf08d3e0af470824dbe0a59b232e924be8409c55b2faab80ffc"
PATCHED_SOURCE_SHA = "a0f5ee8acb8faa089bcdfbc9a57372609fce7654026ccef7d9a224d05a654ccc"
ORIGINAL_SOURCE_SHA = "1fd02859333761c45321b32f28b24233446b97d0022a90d3a937ed162585b90e"
SOURCE = "src/variant_iter.rs"
NOTES = {"ASTER-BACKPORT.md", "ASTER-BACKPORT.patch", "ASTER-ORIGINAL-SHA256SUMS"}
REPARSE_POINT = 0x400


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def plain(path):
    meta = path.lstat()
    if stat.S_ISLNK(meta.st_mode) or getattr(meta, "st_file_attributes", 0) & REPARSE_POINT:
        raise ValueError(f"linked vendor path: {path.name}")
    return meta


def audit_output_path(output, build_lock, vendors):
    """Refuse writes into verified source trees, locks, or redirected parents."""
    output = Path(output).absolute()
    if '..' in output.parts:
        raise ValueError("unsafe output path traversal")
    # Check every existing ancestor before canonicalizing: resolve() alone
    # would silently follow a symlink/junction into the verified vendor trees.
    for parent in reversed(output.parents):
        if not stat.S_ISDIR(plain(parent).st_mode):
            raise ValueError("non-directory output ancestor")
    canonical = output.parent.resolve(strict=True) / output.name
    lock = Path(build_lock).resolve(strict=True)
    protected = tuple(Path(vendor).resolve(strict=True) for vendor in vendors)
    if canonical == lock or any(canonical == root or canonical.is_relative_to(root) for root in protected):
        raise ValueError("audit output cannot replace build lock or vendor files")
    try:
        plain(output)
    except FileNotFoundError:
        pass
    else:
        raise ValueError("audit output already exists")
    return canonical


def verify_vendor(vendor):
    plain(vendor)
    if not vendor.is_dir():
        raise ValueError("GLib vendor root is not a directory")
    manifest = vendor / "ASTER-ORIGINAL-SHA256SUMS"
    plain(manifest)
    if digest(manifest) != ORIGINAL_MANIFEST:
        raise ValueError("original-package manifest hash mismatch")
    expected = {}
    for line in manifest.read_text("utf-8").splitlines():
        checksum, name = line.split("  ", 1)
        relative = PurePosixPath(name)
        if (relative.is_absolute() or ".." in relative.parts or name in expected
                or "\\" in name or not re.fullmatch(r"[a-f0-9]{64}", checksum)):
            raise ValueError("invalid original-package manifest")
        expected[name] = checksum
    if len(expected) != 121 or expected.get(SOURCE) != ORIGINAL_SOURCE_SHA:
        raise ValueError("unexpected published crate file list")
    files = set()
    for path in vendor.rglob("*"):
        meta = plain(path)
        if stat.S_ISDIR(meta.st_mode):
            continue
        if not stat.S_ISREG(meta.st_mode):
            raise ValueError("non-regular vendor entry")
        name = path.relative_to(vendor).as_posix()
        files.add(name)
        if name in expected:
            wanted = PATCHED_SOURCE_SHA if name == SOURCE else expected[name]
            if digest(path) != wanted:
                raise ValueError(f"backport file hash mismatch: {name}")
    if files != set(expected) | NOTES:
        raise ValueError("unexpected or missing vendor files")
    if digest(vendor / "ASTER-BACKPORT.patch") != PATCH_SHA:
        raise ValueError("official backport diff hash mismatch")


def audit_lock(build_lock):
    # Windows checkout can use CRLF. Normalize only the audit-only copy;
    # the production build lock is never rewritten.
    build_lock = build_lock.replace("\r\n", "\n")
    if "\r" in build_lock:
        raise ValueError("unexpected Cargo.lock line endings")
    original = tomllib.loads(build_lock)
    packages = original["package"]
    glib = [p for p in packages if p["name"] == "glib"]
    if len(glib) != 1 or glib[0]["version"] != VERSION or "source" in glib[0] or "checksum" in glib[0]:
        raise ValueError("expected exactly one local GLib 0.18.5 in build lock")
    marker = f'[[package]]\nname = "glib"\nversion = "{VERSION}"\n'
    if build_lock.count(marker) != 1:
        raise ValueError("unexpected Cargo.lock format")
    replacement = marker + f'source = "{REGISTRY}"\nchecksum = "{CHECKSUM}"\n'
    mirror = build_lock.replace(marker, replacement, 1)
    # Check that only the provenance fields of this exact package changed.
    glib[0]["source"] = REGISTRY
    glib[0]["checksum"] = CHECKSUM
    if tomllib.loads(mirror) != original:
        raise ValueError("audit-only lock changed another package")
    return mirror


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--vendor", type=Path, required=True)
    parser.add_argument("--lock", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    output_path = audit_output_path(args.output, args.lock, (args.vendor,))
    verify_vendor(args.vendor)
    before = args.lock.read_bytes()
    mirror = audit_lock(before.decode("utf-8"))
    # Exclusive creation: never overwrite build lock or any other existing file.
    with output_path.open("x", encoding="utf-8", newline="") as output:
        output.write(mirror)
    if args.lock.read_bytes() != before:
        raise RuntimeError("build lock changed unexpectedly")
    print("GLib upstream provenance verified. RUSTSEC-2024-0429 remains visible in audit-only lock; "
          "exact two-line upstream backport is independently tested, not a released fixed version.")


if __name__ == "__main__":
    main()
