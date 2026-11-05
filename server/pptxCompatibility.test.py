import hashlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile
import pptxCompatibility as compatibility


class CompatibilityTests(unittest.TestCase):
    def source(self):
        return ('<p:sp><p:cNvPr id="3" name="questions"/>'
                '<a:ext cx="11069320"/><a:pPr algn="just"/>'
                '<a:ea typeface="方正书宋_GBK"/>'
                '<a:t>哪些限制：</a:t></a:r><a:t>' + '\u3000' * 11 + '</a:t>'
                '<a:t>_________________________</a:t><a:t>' + '\u3000' * 12 + '</a:t>'
                '<a:t>' + '\u3000' * 4 + '</a:t></p:sp>'
                '<p:sp><p:cNvPr id="5"/><a:t>答案</a:t></p:sp>'
                '<p:timing>unchanged animation targets</p:timing>').encode()

    def test_preserves_fonts_answers_animations_and_longer_blank(self):
        result = compatibility.patch_part('ppt/slides/slide7.xml', self.source()).decode()
        self.assertIn('<a:ea typeface="方正书宋_GBK"/>', result)
        self.assertIn('<a:t>' + '\u3000' * 12 + '</a:t>', result)
        self.assertIn('<a:t>' + '\u3000' * 3 + '</a:t>', result)
        self.assertIn('<p:timing>unchanged animation targets</p:timing>', result)
        self.assertIn('<p:sp><p:cNvPr id="5"/><a:t>答案</a:t></p:sp>', result)
        self.assertIn('<a:br/>', result)
        self.assertNotIn('cx="11069320"', result)

    def test_other_parts_are_byte_identical(self):
        data = self.source()
        self.assertEqual(compatibility.patch_part('ppt/slides/slide8.xml', data), data)

    def test_structure_drift_fails_closed(self):
        with self.assertRaises(ValueError):
            compatibility.patch_part('ppt/slides/slide7.xml', self.source().replace(b'11069320', b'10000000'))

    def test_hash_guard_and_package_preservation(self):
        with tempfile.TemporaryDirectory() as root:
            file = Path(root) / 'input.pptx'
            with ZipFile(file, 'w') as archive:
                archive.writestr('ppt/slides/slide7.xml', self.source())
                archive.writestr('ppt/slideLayouts/slideLayout1.xml', b'<a:ext cx="1102360"/>')
                archive.writestr('ppt/media/image.png', b'unchanged image bytes')
            original = file.read_bytes()
            with self.assertRaises(ValueError):
                compatibility.prepare(file)
            self.assertEqual(file.read_bytes(), original)
            with patch.object(compatibility, 'KNOWN_SOURCE', hashlib.sha256(original).hexdigest()):
                compatibility.prepare(str(file))
            with ZipFile(file) as archive:
                self.assertEqual(archive.read('ppt/media/image.png'), b'unchanged image bytes')
                self.assertIn(b'1500000', archive.read('ppt/slideLayouts/slideLayout1.xml'))
            self.assertFalse(Path(str(file) + '.compat.tmp').exists())


if __name__ == '__main__':
    unittest.main()
