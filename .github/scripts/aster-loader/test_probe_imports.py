import unittest
from probe_imports import parse_imports,probe
DUMP='''Microsoft (R) COFF/PE Dumper
  Section contains the following imports:

    KERNEL32.dll
             1450AA048 Import Address Table
             146499FB8 Import Name Table
                     0 time date stamp
                     0 Index of first forwarder reference
                         0 CreateFileW
                         A GetProcAddress
                         C GetProcAddress

    api-ms-win-core-synch-l1-2-0.dll
                         2 WaitOnAddress

  Summary
'''
class Tests(unittest.TestCase):
 def test_valid(self): self.assertEqual(parse_imports(DUMP),{'kernel32.dll':['CreateFileW','GetProcAddress'],'api-ms-win-core-synch-l1-2-0.dll':['WaitOnAddress']})
 def test_missing(self): self.assertRaises(ValueError,parse_imports,'garbage')
 def test_malformed(self): self.assertRaises(ValueError,parse_imports,DUMP.replace('0 CreateFileW','unknown'))
 def test_bad_path(self): self.assertRaises(ValueError,parse_imports,DUMP.replace('KERNEL32.dll','../KERNEL32.dll'))
 def test_ordinal(self): self.assertEqual(parse_imports(DUMP.replace('0 CreateFileW','Ordinal 12'))['kernel32.dll'][0],12)
 def test_empty(self): self.assertRaises(ValueError,parse_imports,DUMP.replace('2 WaitOnAddress',''))
 def test_success(self): self.assertEqual(probe(parse_imports(DUMP),lambda x:x,lambda x,y:True)['symbols_checked'],3)
 def test_missing_export(self):
  r=probe(parse_imports(DUMP),lambda x:x,lambda x,y:y!='CreateFileW');self.assertEqual(r['errors'],[{'dll':'kernel32.dll','symbol':'CreateFileW','error':'GetProcAddress returned NULL'}]);self.assertEqual(r['status'],'FAIL')
 def test_missing_dll(self):
  def load(name):
   if name.startswith('api-'): raise OSError('not found')
   return name
  r=probe(parse_imports(DUMP),load,lambda x,y:True);self.assertEqual(r['errors'][0]['dll'],'api-ms-win-core-synch-l1-2-0.dll');self.assertEqual(r['status'],'FAIL')
if __name__=='__main__': unittest.main()
