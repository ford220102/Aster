import os
from pathlib import Path
import struct
import tempfile
import unittest
from verify_msi import FFMPEG_NAME, FFMPEG_PIN, PE32, PE64, directory_path, embedded_payloads, media_for, pe_identity, target_rows


def fixture(machine, dll, payload=b""):
    """Tiny synthetic structurally valid PE section; never executable."""
    optsize = 224 if machine == PE32 else 240
    payload = payload or b"\xc3"
    total = max(512, 512 + len(payload))
    data = bytearray(total)
    data[:2] = b"MZ"
    struct.pack_into("<I", data, 0x3C, 64)
    data[64:68] = b"PE\0\0"
    struct.pack_into("<HHIIIHH", data, 68, machine, 1, 0, 0, 0, optsize, 2 | (0x2000 if dll else 0))
    opt = 88
    struct.pack_into("<H", data, opt, 0x10B if machine == PE32 else 0x20B)
    struct.pack_into("<I", data, opt+56, 4096 + total)
    struct.pack_into("<II", data, opt+optsize+16, len(payload), 512)
    struct.pack_into("<I", data, opt+optsize+36, 0x60000020)
    data[512:] = payload
    return bytes(data)


class Evidence(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def file(self, name, data):
        path = self.root/name
        path.write_bytes(data)
        return path

    def test_exact_x86_exe_and_dll_not_placeholder_or_64bit(self):
        dll = self.file("x.dll",fixture(PE32,True))
        exe = self.file("x.exe",fixture(PE32,False))
        self.assertEqual(pe_identity(dll,PE32,True)["machine"],"0x014c")
        self.assertEqual(pe_identity(exe,PE32,False)["kind"],"EXE")
        for path, machine, kind in [(dll,PE64,True),(dll,PE32,False),(exe,PE32,True),
                                    (self.file("zero.exe",b""),PE32,False),
                                    (self.file("broken.exe",fixture(PE32,False)[:100]),PE32,False)]:
            with self.assertRaises(ValueError):
                pe_identity(path,machine,kind)

    def test_packaged_aster_must_include_exact_both_build_outputs(self):
        dll = self.file("dll",fixture(PE32,True,b"dll-data"))
        exe = self.file("exe",fixture(PE32,False,b"exe-data"))
        good = self.file("aster.exe",fixture(PE64,False,dll.read_bytes()+exe.read_bytes()))
        self.assertEqual(len(embedded_payloads(good,dll,exe)),3)
        bad = self.file("bad.exe",fixture(PE64,False,dll.read_bytes()))
        with self.assertRaises(ValueError):
            embedded_payloads(bad,dll,exe)

    def test_reject_out_of_bounds_pe_raw_sections(self):
        data = bytearray(fixture(PE32,False,b"x"))
        struct.pack_into("<I",data,88+224+16,9999)
        with self.assertRaises(ValueError):
            pe_identity(self.file("bad",data),PE32,False)

    def test_msi_directories_and_target_file_table(self):
        directories = {"ROOT":("","SourceDir"),"INSTALLDIR":("ROOT","ASTER|Aster"),"CEMU":("INSTALLDIR","CEMU|CemuReady")}
        components = {"app":"INSTALLDIR","cemu":"CEMU"}
        pins = {"file":(3,"digest")}
        files = [("Path","app","ASTER.EXE|aster.exe",4,1),("Pinned","cemu","file",3,2),("FFmpeg","app",FFMPEG_NAME,FFMPEG_PIN[0],3)]
        self.assertEqual(directory_path(directories,"CEMU")[-1],"CemuReady")
        self.assertEqual(target_rows(files,components,directories,pins),{"Aster.exe":("Path",4,1),"file":("Pinned",3,2),FFMPEG_NAME:("FFmpeg",FFMPEG_PIN[0],3)})
        for bad in [files[:1],files+[("Dup","cemu","file",3,3)],files+[("Other","cemu","unexpected",1,3)],
                    [files[0],("Pinned","cemu","file",9,2),files[2]],[files[0],("..","cemu","file",3,2),files[2]],files[:2]+[("FFmpeg","app",FFMPEG_NAME,134,3)],files[:2]+[("FFmpeg","cemu",FFMPEG_NAME,FFMPEG_PIN[0],3)]]:
            with self.assertRaises(ValueError):
                target_rows(bad,components,directories,pins)
        with self.assertRaises(ValueError):
            directory_path({"X":("X","loop")},"X")

    def test_no_empty_or_nonexecuting_raw_section(self):
        for offset in (88+224+16,88+224+36):
            data=bytearray(fixture(PE32,False));struct.pack_into("<I",data,offset,0)
            with self.assertRaisesRegex(ValueError,"executable section"):
                pe_identity(self.file("bad.exe",data),PE32,False)
    def test_lfs_pointer_cannot_be_pe64(self):
        marker=("version https://git-lfs.github.com/spec/v1\noid sha256:"+FFMPEG_PIN[1]+"\nsize "+str(FFMPEG_PIN[0])+"\n").encode()
        with self.assertRaises(ValueError):pe_identity(self.file(FFMPEG_NAME,marker),PE64,False)

    def test_only_embedded_cabinets_and_sequence(self):
        self.assertEqual(media_for(1,[(2,"#cab1.cab"),(5,"#cab2.cab")]),"cab1.cab")
        self.assertEqual(media_for(5,[(2,"#cab1.cab"),(5,"#cab2.cab")]),"cab2.cab")
        for media in [[(3,"external.cab")],[(3,"#../evil")],[(0,"#bad")],[(1,"#ok"),(1,"#dup")]]:
            with self.assertRaises(ValueError):
                media_for(2,media)

    @unittest.skipUnless(os.environ.get("ASTER_REAL_PE"), "No external fixture; real PE checked separately")
    def test_existing_real_pe_read_only(self):
        info = pe_identity(Path(os.environ["ASTER_REAL_PE"]), PE64, True)
        self.assertGreater(info["size"], 128)


if __name__ == "__main__":
    unittest.main()
