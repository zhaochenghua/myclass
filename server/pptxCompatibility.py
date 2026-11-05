"""Layout-only workaround for one reviewed PPTX; original fonts stay intact."""
import hashlib
import os
import re
import sys
from zipfile import ZipFile

KNOWN_SOURCE = 'b9a564ee4bff3bae001e1d0b89d300a90984d30fc85e74c2ba0bb49af8cc1dec'


def replace_once(text, before, after):
    if text.count(before) != 1:
        raise ValueError('Compatibility source structure changed')
    return text.replace(before, after, 1)


def patch_part(name, data):
    if name == 'ppt/slides/slide7.xml':
        def patch_shape(match):
            shape = match.group(0)
            if not re.search(r'<p:cNvPr[^>]* id="3"', shape):
                return shape
            shape = shape.replace('algn="just"', 'algn="l"')
            shape = replace_once(shape, 'cx="11069320"', 'cx="11450000"')
            # This blank run occupies an extra line in Impress, unlike the
            # supplied Office reference, pushing answers and options down.
            shape = replace_once(shape, '<a:t>' + '\u3000' * 11 + '</a:t>', '<a:t></a:t>')
            shape = replace_once(shape, '哪些限制：</a:t></a:r>', '哪些限制：</a:t></a:r><a:br/>')
            # Exact run match: substring replacement corrupts longer blanks.
            shape = replace_once(shape, '<a:t>' + '\u3000' * 4 + '</a:t>', '<a:t>' + '\u3000' * 3 + '</a:t>')
            return shape
        return re.sub(r'<p:sp(?:\s[^>]*)?>.*?</p:sp>', patch_shape, data.decode('utf-8'), flags=re.S).encode('utf-8')
    if name == 'ppt/slideLayouts/slideLayout1.xml':
        # This existing header has wrap=none, but Impress wraps its last glyph.
        return replace_once(data, b'cx="1102360"', b'cx="1500000"')
    return data


def prepare(file):
    with open(file, 'rb') as source:
        digest = hashlib.sha256()
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            digest.update(chunk)
        if digest.hexdigest() != KNOWN_SOURCE:
            raise ValueError('Compatibility patch requires the reviewed source hash')
    temporary = file + '.compat.tmp'
    try:
        with ZipFile(file) as source, ZipFile(temporary, 'w') as output:
            for entry in source.infolist():
                output.writestr(entry, patch_part(entry.filename, source.read(entry.filename)))
        os.replace(temporary, file)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


if __name__ == '__main__':
    prepare(sys.argv[1])
