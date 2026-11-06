const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');
const { promisify } = require('node:util');
const exec = promisify(require('node:child_process').execFile);
const { expandAnimations, runOffice } = require('./expandAnimations');
const { createFixture } = require('./testFixtures/animationFixture');

test('CJK advance correction preserves text, glyph scale, line spacing and protected layouts', {
  skip: process.env.RUN_LIBREOFFICE_TESTS !== '1', timeout: 90000
}, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'myclass-punctuation-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const executable = process.env.LIBREOFFICE_PATH || 'libreoffice';
  const texts = ['（1）（2），中文。', 'English (1), 123.', '题目<text:tab/>（1）',
    '题目<text:s text:c="4"/>（1）', '题目（　　）', '两端对齐（1），中文。', '原字距（1），中文。', '（）（）（）'];
  const frames = texts.map((text, i) => `<draw:frame draw:style-name="box" svg:x="2cm" svg:y="${1 + i * 2}cm" svg:width="22cm" svg:height="2cm"><draw:text-box><text:p text:style-name="${i === 5 ? 'justified' : i === 6 ? 'tracked' : 'normal'}">${text}</text:p></draw:text-box></draw:frame>`).join('');
  const styles = `<style:style style:name="normal" style:family="paragraph"><style:paragraph-properties fo:line-height="150%"/><style:text-properties fo:font-size="24pt" style:font-size-asian="24pt"/></style:style>
    <style:style style:name="justified" style:family="paragraph" style:parent-style-name="normal"><style:paragraph-properties fo:text-align="justify"/></style:style>
    <style:style style:name="tracked" style:family="paragraph" style:parent-style-name="normal"><style:text-properties fo:letter-spacing="0.05cm"/></style:style>`;
  const fodp = createFixture().replace('<office:automatic-styles>', '<office:automatic-styles>' + styles)
    .replace(/<office:presentation>[\s\S]*?<\/office:presentation>/,
      `<office:presentation><draw:page draw:name="Test" draw:master-page-name="Default">${frames}</draw:page></office:presentation>`);
  await fs.writeFile(path.join(root, 'fixture.fodp'), fodp);
  await runOffice(executable, [`-env:UserInstallation=${pathToFileURL(path.join(root, 'prepare')).href}`,
    '--headless', '--convert-to', 'pptx', '--outdir', root, path.join(root, 'fixture.fodp')], { timeoutMs: 30000, env: process.env });
  const input = path.join(root, 'fixture.pptx');
  const original = await fs.readFile(input);
  for (const staticOnly of [true, false]) {
    const saved = path.join(root, `normalized-${staticOnly}.fodp`);
    await expandAnimations(input, '.pptx', path.join(root, `result-${staticOnly}.pdf`), {
      executable, staticOnly,
      runner: async (exe, args, opts) => {
        if (opts.env.MYCLASS_ANIMATION_RESULT) {
          const profile = fileURLToPath(args[0].split('UserInstallation=')[1]);
          const macro = path.join(profile, 'user/basic/Standard/MyClass.xba');
          const source = await fs.readFile(macro, 'utf8');
          const save = `doc.storeToURL(&quot;${pathToFileURL(saved).href}&quot;, Array(ExpandAnimations.makePropertyValue(&quot;FilterName&quot;, &quot;OpenDocument Presentation Flat XML&quot;)))\n    `;
          await fs.writeFile(macro, source.replace('If Environ(&quot;MYCLASS_PRESENTATION_STATIC&quot;)', save + 'If Environ(&quot;MYCLASS_PRESENTATION_STATIC&quot;)'));
        }
        return runOffice(exe, args, opts);
      }
    });
    const { stdout } = await exec('python3', ['-c', `
import sys,json,xml.etree.ElementTree as E
n={'s':'urn:oasis:names:tc:opendocument:xmlns:style:1.0','t':'urn:oasis:names:tc:opendocument:xmlns:text:1.0','d':'urn:oasis:names:tc:opendocument:xmlns:drawing:1.0','f':'urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0'}
r=E.parse(sys.argv[1]).getroot()
styles={e.get('{'+n['s']+'}name'):e for e in r.findall('.//s:style',n)}
out=[]
for p in r.findall('.//d:page//t:p',n):
 props=[]
 for e in p.iter():
  st=styles.get(e.get('{'+n['t']+'}style-name'))
  if st is not None:
   for c in st:props.append(c.attrib)
 out.append({'text':''.join(p.itertext()),'props':props})
print(json.dumps(out,ensure_ascii=False))`, saved]);
    const rows = JSON.parse(stdout);
    assert.equal(rows.length, texts.length);
    const spacings = row => row.props.flatMap(p => Object.entries(p).filter(([k]) => k.endsWith('}letter-spacing')).map(([, v]) => v));
    assert(spacings(rows[0]).some(v => v.startsWith('-')), 'eligible CJK punctuation gets an advance correction');
    for (const row of rows.slice(1)) assert(!spacings(row).some(v => v.startsWith('-')), 'ASCII and protected alignment must not be compacted');
    assert(spacings(rows[6]).includes('0.05cm'), 'preserve explicit tracking');
    assert.equal(rows[0].text, texts[0]);
    assert.equal(rows[1].text, texts[1]);
    assert.equal(rows[4].text, texts[4]);
    assert(rows[0].props.some(p => Object.entries(p).some(([k, v]) => k.endsWith('}line-height') && v === '150%')));
    assert(!rows.flatMap(r => r.props).some(p => Object.entries(p).some(([k, v]) => k.endsWith('}text-scale') && v !== '100%')));
    assert.deepEqual(await fs.readFile(input), original);
  }
});
