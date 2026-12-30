import hashlib,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
import stage_ffmpeg as f

class FFmpegTests(unittest.TestCase):
    def setUp(self):self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name)
    def tearDown(self):self.tmp.cleanup()
    def test_exact_pins(self):
        self.assertEqual(f.FILE_ID,'PathFile_Ief55492076cf4e398b2abc87807362fb');self.assertEqual(len(f.POINTER),134);self.assertEqual(f.SIZE,110590976);self.assertEqual(f.SHA,'ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07');self.assertEqual(len(f.cemu.PINS),5)
    def test_pointer_is_not_payload(self):
        p=self.root/f.NAME;p.write_bytes(f.POINTER);self.assertRaisesRegex(ValueError,'pointer',f.verify_payload,p);self.assertRaises(ValueError,f.verified_bytes,f.POINTER)
    def test_recover_exact_member_only(self):
        p=self.root/'installer';p.write_bytes(b'synthetic')
        with patch.object(f.cemu,'extract_cab',return_value=b'synthetic-cab') as cab,patch.object(f.cemu,'extract_files',return_value={f.NAME:b'verified'}) as extract,patch.object(f,'SIZE',8),patch.object(f,'SHA',hashlib.sha256(b'verified').hexdigest()):
            self.assertEqual(f.recover(p),b'verified');cab.assert_called_once_with(p);extract.assert_called_once_with(b'synthetic-cab',f.PIN)
    def test_stage_restore_roundtrip(self):
        p=self.root/f.NAME;p.write_bytes(f.POINTER); installer=self.root/'installer';installer.write_bytes(b'x');payload=b'synthetic binary'
        with patch.object(f,'recover',return_value=payload),patch.object(f,'SIZE',len(payload)),patch.object(f,'SHA',hashlib.sha256(payload).hexdigest()):
            f.stage(installer,p);self.assertEqual(p.read_bytes(),payload);f.restore(p);self.assertEqual(p.read_bytes(),f.POINTER)
    def test_unexpected_original_or_tampered_restore_preserves(self):
        p=self.root/f.NAME;p.write_bytes(b'unexpected');installer=self.root/'installer';installer.write_bytes(b'x')
        with patch.object(f,'recover') as recover:
            self.assertRaises(ValueError,f.stage,installer,p);recover.assert_not_called()
        self.assertRaises(ValueError,f.restore,p);self.assertEqual(p.read_bytes(),b'unexpected')
    def test_failed_replace_preserves_pointer(self):
        p=self.root/f.NAME;p.write_bytes(f.POINTER)
        with patch.object(f.os,'replace',side_effect=OSError('synthetic rename failure')):self.assertRaises(OSError,f.replace_exact,p,b'new')
        self.assertEqual(p.read_bytes(),f.POINTER);self.assertEqual(list(self.root.iterdir()),[p])
    def test_wrong_roster_rejected(self):
        p=self.root/'installer';p.write_bytes(b'x')
        with patch.object(f.cemu,'extract_cab',return_value=b'cab'),patch.object(f.cemu,'extract_files',return_value={f.NAME:b'x','other':b'x'}):self.assertRaisesRegex(ValueError,'roster',f.recover,p)
if __name__=='__main__':unittest.main()
