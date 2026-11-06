import hashlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile
import pptxCompatibility as compatibility


class CompatibilityTests(unittest.TestCase):
    def source(self):
        return ('<p:sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="' + compatibility.A + '"><p:cNvPr id="3" name="questions"/>'
                '<a:ext cx="11069320"/><a:pPr algn="just"/>'
                '<a:ea typeface="方正书宋_GBK"/>'
                '<a:r><a:t>哪些限制：</a:t></a:r><a:t>' + '\u3000' * 11 + '</a:t>'
                '<a:t>_________________________</a:t><a:t>' + '\u3000' * 12 + '</a:t>'
                '<a:t>' + '\u3000' * 4 + '</a:t></p:sp>'
                '<p:sp><p:cNvPr id="5"/><a:t>答案</a:t></p:sp>'
                '<p:timing xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">unchanged animation targets</p:timing>').encode()

    def test_preserves_fonts_answers_animations_and_longer_blank(self):
        result = compatibility.patch_part('ppt/slides/slide7.xml', self.source()).decode()
        self.assertIn('<a:ea typeface="方正书宋_GBK"/>', result)
        self.assertIn('<a:t>' + '\u3000' * 12 + '</a:t>', result)
        self.assertIn('<a:t>' + '\u3000' * 3 + '</a:t>', result)
        self.assertIn('unchanged animation targets</p:timing>', result)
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
                archive.writestr('ppt/slides/slide7.xml', ('<root xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="' + compatibility.A + '">').encode() + self.source() + b'</root>')
                archive.writestr('ppt/slideLayouts/slideLayout1.xml', ('<a:ext xmlns:a="' + compatibility.A + '" cx="1102360"/>').encode())
                archive.writestr('ppt/media/image.png', b'unchanged image bytes')
            original = file.read_bytes()
            self.assertFalse(compatibility.prepare(file))
            self.assertEqual(file.read_bytes(), original)
            with patch.object(compatibility, 'KNOWN_SOURCE', hashlib.sha256(original).hexdigest()):
                compatibility.prepare(str(file))
            with ZipFile(file) as archive:
                self.assertEqual(archive.read('ppt/media/image.png'), b'unchanged image bytes')
                self.assertIn(b'1500000', archive.read('ppt/slideLayouts/slideLayout1.xml'))
            self.assertFalse(Path(str(file) + '.compat.tmp').exists())


class PaddingTests(unittest.TestCase):
    def xml(self, runs, tail='', prefix='a'):
        return ('<root xmlns:' + prefix + '="' + compatibility.A + '"><' + prefix + ':p>' +
                ''.join('<a:r><a:rPr u="%s"/><a:t>%s</a:t></a:r>' % (underline, value) for value, underline in runs).replace('a:', prefix + ':') +
                tail.replace('a:', prefix + ':') + '</' + prefix + ':p></root>').encode()

    def test_number_and_line_remain_tail_is_removed(self):
        source = self.xml([('（1）', 'none'), ('________', 'sng'), ('\u3000' * 6, 'sng')])
        result = compatibility.normalize_answer_padding(source)
        self.assertEqual(result, source.replace(('\u3000' * 6).encode(), b''))
        self.assertEqual(compatibility.normalize_answer_padding(result), result)

    def test_split_tail_entities_and_alternate_namespace(self):
        source = self.xml([('______&#x3000;', 'dbl'), ('&#32;&#12288;', 'sng')], prefix='draw')
        self.assertEqual(compatibility.normalize_answer_padding(source), source.replace(b'&#x3000;', b'').replace(b'&#32;&#12288;', b''))

    def test_preserves_intentional_spacing_and_breaks(self):
        cases = [
            [('  缩进  内容', 'none')], [('题目', 'none'), ('\u3000' * 6, 'sng')],
            [('\u3000' * 6, 'sng')], [('____', 'sng'), ('  ', 'none')],
            [('____', 'sng'), ('  ', 'sng'), ('后面的内容', 'none')],
            [('____\t  ', 'sng')], [('____\u00a0  ', 'sng')],
        ]
        for runs in cases:
            source = self.xml(runs)
            self.assertEqual(compatibility.normalize_answer_padding(source), source)
        for tail in ['<a:br/>', '<a:fld id="1"><a:t>字段</a:t></a:fld>']:
            source = self.xml([('____  ', 'sng')], tail)
            self.assertEqual(compatibility.normalize_answer_padding(source), source)

    def test_rejects_entities_and_preserves_package_on_error(self):
        with tempfile.TemporaryDirectory() as root:
            file = Path(root) / 'input.pptx'
            with ZipFile(file, 'w') as archive:
                archive.writestr('ppt/slides/slide1.xml', b'<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x/>')
            original = file.read_bytes()
            with self.assertRaises(ValueError):
                compatibility.prepare(file)
            self.assertEqual(file.read_bytes(), original)

    def test_generic_package_preserves_notes_media_and_noop_bytes(self):
        with tempfile.TemporaryDirectory() as root:
            file = Path(root) / 'different-name.pptx'
            source = self.xml([('____', 'sng'), ('\u3000' * 4, 'sng')])
            with ZipFile(file, 'w') as archive:
                archive.comment = b'preserve comment'
                for name in ['ppt/slides/slide2.xml', 'ppt/slideLayouts/slideLayout3.xml', 'ppt/slideMasters/slideMaster1.xml', 'ppt/notesSlides/notesSlide2.xml']:
                    archive.writestr(name, source)
                archive.writestr('ppt/media/image.png', b'image bytes')
            self.assertTrue(compatibility.prepare(file))
            with ZipFile(file) as archive:
                self.assertEqual(archive.comment, b'preserve comment')
                self.assertEqual(archive.read('ppt/notesSlides/notesSlide2.xml'), source)
                self.assertEqual(archive.read('ppt/media/image.png'), b'image bytes')
                self.assertNotEqual(archive.read('ppt/slides/slide2.xml'), source)
            original = file.read_bytes()
            self.assertFalse(compatibility.prepare(file))
            self.assertEqual(file.read_bytes(), original)


if __name__ == '__main__':
    unittest.main()
