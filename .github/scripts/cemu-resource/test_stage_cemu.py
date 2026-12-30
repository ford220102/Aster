import json,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
import stage_cemu as s

class StageTests(unittest.TestCase):
 def test_pin_roster(self):
  self.assertEqual(len(s.PINS),5);self.assertEqual(len({x[0] for x in s.PINS.values()}),5)
 def test_wrong_installer_size(self):
  with tempfile.TemporaryDirectory() as d:
   p=Path(d)/'fake.exe';p.write_bytes(b'wrong');self.assertRaisesRegex(ValueError,'size/type',s.verify_installer,p)
 def test_wrong_installer_hash(self):
  with tempfile.TemporaryDirectory() as d:
   p=Path(d)/'wrong.exe';p.write_bytes(b'x')
   with patch.object(s,'INSTALLER_SIZE',1):self.assertRaisesRegex(ValueError,'SHA-256',s.verify_installer,p)
 def test_wrong_cab(self): self.assertRaisesRegex(ValueError,'wrong cabinet',s.extract_files,b'MSCF')
 def test_wrong_manifest_version(self): self.assertRaisesRegex(ValueError,'version',s.validate_manifest,{'version':'other'},{},b'')
 def test_reject_extra_resource(self):
  with tempfile.TemporaryDirectory() as d:
   p=Path(d);(p/'unknown').write_bytes(b'x');self.assertRaisesRegex(ValueError,'roster',s.verify_directory,p)
 def test_reject_tampered_resource(self):
  with tempfile.TemporaryDirectory() as d:
   p=Path(d)
   for name,_,_ in s.PINS.values():(p/name).write_bytes(b'x')
   self.assertRaisesRegex(ValueError,'wrong staged resource',s.verify_directory,p)
 def test_unknown_resource_directory(self):
  with tempfile.TemporaryDirectory() as d:self.assertRaisesRegex(ValueError,'missing',s.verify_directory,Path(d)/'missing')
if __name__=='__main__':unittest.main()
