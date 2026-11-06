"""Enable the preview experiment in an existing ios-test installation only.

Run after deploying web/ios-test/js/{documentPreview,slideAdjustment}.mjs.
Existing test app/index are deliberately not replaced with production copies.
"""
import datetime
import pathlib
import re
import shutil
import sys

repo = pathlib.Path(sys.argv[1]).resolve()
root = repo / 'web' / 'ios-test'
assert root.is_dir(), 'Existing iOS test installation required'
for name in ['documentPreview.mjs', 'slideAdjustment.mjs']:
    assert (root / 'js' / name).is_file(), name
version = '20261106-preview-adjust1'
edits = {}
for name, pattern, replacement in [
    ('js/app.js', r"(\./documentPreview\.mjs\?v=)[^'\"]+", r'\g<1>' + version),
    ('index.html', r'(\./js/app\.js\?v=)[^"\s]+', r'\g<1>' + version),
]:
    file = root / name
    source = file.read_text(encoding='utf-8')
    result, count = re.subn(pattern, replacement, source)
    assert count == 1, f'Unexpected entry structure: {name}'
    edits[file] = result
backup = pathlib.Path.home() / 'backups' / ('myclass-ios-preview-' + datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f'))
for file in edits:
    target = backup / file.relative_to(root)
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(file, target)
try:
    for file, result in edits.items():
        temporary = file.with_suffix(file.suffix + '.preview.tmp')
        temporary.write_text(result, encoding='utf-8')
        temporary.replace(file)
except Exception:
    for file in edits:
        shutil.copy2(backup / file.relative_to(root), file)
    raise
print('Enabled test preview adjustment; entry backup:', backup)
