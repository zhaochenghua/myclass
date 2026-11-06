"""PPTX answer-padding compatibility; preserve fonts, content and animations."""
import hashlib
import os
import re
import sys
import copy
import shutil
from xml.etree import ElementTree as ET
from zipfile import ZipFile

KNOWN_SOURCE = 'b9a564ee4bff3bae001e1d0b89d300a90984d30fc85e74c2ba0bb49af8cc1dec'
A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
PART = re.compile(r'ppt/(slides/slide|slideLayouts/slideLayout|slideMasters/slideMaster)[0-9]+\.xml')
MAX_XML = 8 * 1024 * 1024
MAX_TOTAL_XML = 64 * 1024 * 1024
MAX_TOTAL = 1024 * 1024 * 1024


def normalize_answer_padding(data):
    """Trim only underlined paragraph-tail spaces following literal underscores.

    Office/WPS omit this redundant tail in the supplied reference. Impress
    gives it width, wraps it, and grows table rows. Keep standalone space-based
    blanks, leading/interior spaces, tabs, explicit breaks and field runs.
    Splice text payloads only: do not reserialize shapes or animation XML.
    """
    text = data.decode('utf-8')
    if re.search(r'<!DOCTYPE|<!ENTITY', text, re.I):
        raise ValueError('Unsupported XML declarations')
    ET.fromstring(text)
    namespaces = dict(re.findall(r'xmlns:([\w.-]+)=["\']([^"\']+)["\']', text))
    prefixes = [prefix for prefix, uri in namespaces.items() if uri == A]
    for prefix in prefixes:
        tag = re.escape(prefix)
        def paragraph(match):
            raw = match.group(0)
            declarations = ' '.join('xmlns:%s="%s"' % pair for pair in namespaces.items())
            p = ET.fromstring('<root ' + declarations + '>' + raw + '</root>')[0]
            if any(child.tag not in ['{' + A + '}' + name for name in ['pPr', 'r', 'endParaRPr']] for child in p):
                return raw
            runs = p.findall('{' + A + '}r')
            values = [(run.find('{' + A + '}t').text or '') if run.find('{' + A + '}t') is not None else '' for run in runs]
            if not re.search(r'_{3,}[ \u3000]+$', ''.join(values)):
                return raw
            spans = list(re.finditer(r'<' + tag + r':t(?:\s[^>]*)?>(.*?)</' + tag + r':t>', raw, re.S))
            if len(spans) != len(runs):
                return raw
            edits = []
            for index in range(len(runs) - 1, -1, -1):
                value = values[index]
                if not value:
                    continue
                trimmed = value.rstrip(' \u3000')
                if trimmed != value:
                    props = runs[index].find('{' + A + '}rPr')
                    if props is None or props.get('u', 'none') == 'none':
                        return raw
                    # Only underscores/space may occur in an edited text node;
                    # other visible text and its entity spelling stay untouched.
                    if trimmed and not re.fullmatch(r'_+', trimmed):
                        return raw
                    edits.append((spans[index].start(1), spans[index].end(1), trimmed))
                if trimmed:
                    break
            for start, end, value in edits:
                raw = raw[:start] + value + raw[end:]
            return raw
        text = re.sub(r'<' + tag + r':p(?:\s[^>]*)?>.*?</' + tag + r':p>', paragraph, text, flags=re.S)
    return text.encode('utf-8')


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
    file = str(file)
    with open(file, 'rb') as source:
        digest = hashlib.sha256()
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            digest.update(chunk)
        known = digest.hexdigest() == KNOWN_SOURCE
    temporary = file + '.compat.tmp'
    try:
        with ZipFile(file) as source:
            entries = source.infolist()
            names = [entry.filename for entry in entries]
            if len(entries) > 20000 or len(names) != len(set(names)) or sum(e.file_size for e in entries) > MAX_TOTAL:
                raise ValueError('PPTX package exceeds compatibility limits')
            changes = {}
            total_xml = 0
            for entry in entries:
                if not PART.fullmatch(entry.filename):
                    continue
                total_xml += entry.file_size
                if entry.file_size > MAX_XML or total_xml > MAX_TOTAL_XML:
                    raise ValueError('PPTX XML exceeds compatibility limits')
                data = source.read(entry)
                # Keep the previous reviewed repair gated by its exact hash.
                patched = patch_part(entry.filename, data) if known else data
                patched = normalize_answer_padding(patched)
                if patched != data:
                    changes[entry.filename] = patched
            if not changes:
                return False
            with ZipFile(temporary, 'w') as output:
                output.comment = source.comment
                for entry in entries:
                    if entry.filename in changes:
                        output.writestr(copy.copy(entry), changes[entry.filename])
                    else:
                        with source.open(entry) as src, output.open(copy.copy(entry), 'w') as dst:
                            shutil.copyfileobj(src, dst, 1024 * 1024)
        os.replace(temporary, file)
        return True
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


if __name__ == '__main__':
    print('changed' if prepare(sys.argv[1]) else 'unchanged')
