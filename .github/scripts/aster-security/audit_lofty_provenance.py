"""Verify native Lofty source patch, then preserve its registry identity for RustSec.

The actual build graph no longer contains paste. The audit mirror restores source
identity of the two exact local packages, never dependencies that are not built.
"""
import argparse
from pathlib import Path, PurePosixPath
import re
import stat
import tomllib
from audit_glib_provenance import plain, digest, verify_vendor as verify_glib, audit_lock as glib_lock, audit_output_path, REGISTRY

VERSION = '0.25.5'
CHECKSUM = '35d45c446382e04663705aa8e786157f64ef1fa85755d410121ffbf08f54b0db'
ORIGINAL = 'f8c0d893c3a6593367801e777065d0bf7a9baea88ec8fe2b1be8c5eb532616a1'
PATCHED = 'e88a374eb2f2f676db9eaf71350c8c1ffee47c52b9fc8bf7752f14f3640ed83e'
PATCH = '826149e3346fb832fafd39f3c7a55cec14af5394a87242849af20c444f04ff98'
PROVENANCE_NOTE = '95ac8707201e99a44b873b6afd6acec45cad3a846234692081e87ca351d1d5fc'
LICENSE = '0884e92e74c08412d08bb7cbd121e3c09cbf2ae357972440b06f81b3305b0176'
CHANGED = {'Cargo.toml', 'Cargo.toml.orig', 'src/ape/tag/mod.rs', 'src/id3/v1/tag.rs',
           'src/id3/v2/tag/tests.rs', 'src/id3/v2/tag.rs', 'src/id3/v2/util/synchsafe.rs',
           'src/iff/wav/tag/mod.rs', 'src/mp4/ilst/mod.rs', 'src/ogg/tag.rs',
           'src/tag/accessor.rs', 'src/tag/item.rs', 'src/tag/mod.rs'}
NOTES = {'ASTER-ORIGINAL-SHA256SUMS', 'ASTER-PATCHED-SHA256SUMS',
         'ASTER-NATIVE-IDENTIFIERS.patch', 'ASTER-PROVENANCE.md'}


def manifest(path, expected_digest):
    plain(path)
    if digest(path) != expected_digest:
        raise ValueError('Lofty manifest hash mismatch')
    checksums = {}
    for line in path.read_text('utf-8').splitlines():
        checksum, name = line.split('  ', 1)
        relative = PurePosixPath(name)
        if (relative.is_absolute() or '..' in relative.parts or name in checksums
                or '\\' in name or not re.fullmatch(r'[a-f0-9]{64}', checksum)):
            raise ValueError('invalid Lofty manifest entry')
        checksums[name] = checksum
    return checksums


def verify_lofty(vendor):
    if not stat.S_ISDIR(plain(vendor).st_mode):
        raise ValueError('Lofty vendor root not directory')
    before = manifest(vendor / 'ASTER-ORIGINAL-SHA256SUMS', ORIGINAL)
    after = manifest(vendor / 'ASTER-PATCHED-SHA256SUMS', PATCHED)
    if (len(before) != 185 or set(after) != set(before) | {'LICENSE-MIT'}
            or {n for n in before if before[n] != after[n]} != CHANGED
            or after['LICENSE-MIT'] != LICENSE):
        raise ValueError('unexpected Lofty source delta')
    files = set()
    for path in vendor.rglob('*'):
        meta = plain(path)
        if stat.S_ISDIR(meta.st_mode):
            continue
        if not stat.S_ISREG(meta.st_mode):
            raise ValueError('nonregular Lofty vendor entry')
        name = path.relative_to(vendor).as_posix()
        files.add(name)
        if name in after and digest(path) != after[name]:
            raise ValueError(f'Lofty source hash mismatch: {name}')
    if files != set(after) | NOTES:
        raise ValueError('unexpected or missing Lofty vendor file')
    if digest(vendor / 'ASTER-NATIVE-IDENTIFIERS.patch') != PATCH:
        raise ValueError('Lofty correction diff hash mismatch')
    if digest(vendor / 'ASTER-PROVENANCE.md') != PROVENANCE_NOTE:
        raise ValueError('Lofty provenance note hash mismatch')
    # The source-verified Cargo manifests must actually exclude paste.
    if 'paste' in tomllib.loads((vendor / 'Cargo.toml').read_text('utf-8'))['dependencies']:
        raise ValueError('paste still declared in Lofty')


def audit_lock(build_lock):
    mirror = glib_lock(build_lock)
    data = tomllib.loads(mirror)
    packages = data['package']
    lofty = [p for p in packages if p['name'] == 'lofty']
    if (len(lofty) != 1 or lofty[0]['version'] != VERSION or 'source' in lofty[0]
            or 'checksum' in lofty[0]):
        raise ValueError('expected exactly one local Lofty 0.25.5 in build lock')
    if any(p['name'] == 'paste' or any(dep.split()[0] == 'paste' for dep in p.get('dependencies', []))
           for p in packages):
        raise ValueError('paste still present in actual build graph')
    marker = f'[[package]]\nname = "lofty"\nversion = "{VERSION}"\n'
    if mirror.count(marker) != 1:
        raise ValueError('unexpected Lofty lock format')
    replacement = marker + f'source = "{REGISTRY}"\nchecksum = "{CHECKSUM}"\n'
    result = mirror.replace(marker, replacement, 1)
    lofty[0]['source'] = REGISTRY
    lofty[0]['checksum'] = CHECKSUM
    if tomllib.loads(result) != data:
        raise ValueError('audit-only mirror changed package graph')
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--glib-vendor', type=Path, required=True)
    parser.add_argument('--lofty-vendor', type=Path, required=True)
    parser.add_argument('--lock', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    output_path = audit_output_path(args.output, args.lock, (args.glib_vendor, args.lofty_vendor))
    verify_glib(args.glib_vendor)
    verify_lofty(args.lofty_vendor)
    before = args.lock.read_bytes()
    result = audit_lock(before.decode('utf-8'))
    with output_path.open('x', encoding='utf-8', newline='') as output:
        output.write(result)
    if args.lock.read_bytes() != before:
        raise RuntimeError('build lock modified unexpectedly')
    print('GLib and Lofty upstream identities verified; GLib advisory remains visible. '
          'Historical paste RUSTSEC-2024-0436 removed through native Rust identifier refactor; '
          'paste is absent from actual build graph, not ignored by the scanner.')


if __name__ == '__main__':
    main()
