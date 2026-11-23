// Small, explicit interchange format; never silently treat a vendor workbook as
// our schema. CSV and tab-separated Excel clipboard data share this parser.
const fail = message => Object.assign(new Error(message), { status: 400 });
function text(value, label, max = 2000, required = false) {
  if (value == null && !required) return '';
  if (typeof value !== 'string' || value.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value) || (required && !value.trim())) throw fail(`${label}格式无效或超过 ${max} 字`);
  return value.trim();
}
function number(value, label, min, max, optional = false) {
  if (value === '' || value == null) { if (optional) return null; throw fail(`${label}不能为空`); }
  if (!['string', 'number'].includes(typeof value) || !Number.isFinite(Number(value)) || Number(value) < min || Number(value) > max) throw fail(`${label}必须在 ${min}～${max} 之间`);
  return Number(value);
}
function date(value) {
  const s = text(value, '日期', 10, true);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !Number.isFinite(Date.parse(s)) || new Date(s).toISOString().slice(0, 10) !== s) throw fail('日期无效');
  return s;
}
function parseDelimited(source) {
  text(source, '导入内容', 180000, true);
  source = source.replace(/^\uFEFF/, '');
  const separator = source.split(/\r?\n/)[0].includes('\t') ? '\t' : ',';
  const rows = []; let row = [], cell = '', quoted = false, closed = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c === '"') { if (source[i + 1] === '"') { cell += '"'; i++; } else { quoted = false; closed = true; } }
      else cell += c;
    } else if (c === '"') {
      if (cell || closed) throw fail('CSV 引号格式无效');
      quoted = true;
    } else if (c === separator || c === '\n' || c === '\r') {
      row.push(cell.trim()); cell = ''; closed = false;
      if (c !== separator) { if (row.some(Boolean)) rows.push(row); row = []; if (c === '\r' && source[i + 1] === '\n') i++; }
    } else { if (closed && c.trim()) throw fail('CSV 引号后只能是分隔符'); if (!closed) cell += c; }
  }
  if (quoted) throw fail('CSV 引号未闭合');
  row.push(cell.trim()); if (row.some(Boolean)) rows.push(row);
  if (rows.length < 2 || rows.length > 501) throw fail('请提供表头和 1～500 行数据');
  if (new Set(rows[0]).size !== rows[0].length) throw fail('表头不能重复');
  for (const r of rows.slice(1)) if (r.length !== rows[0].length) throw fail('数据列数与表头不一致，请使用模板');
  return rows;
}
function records(source, allowed, required) {
  const [headers, ...rows] = parseDelimited(source);
  for (const h of headers) if (!allowed.includes(h)) throw fail(`不支持列「${h}」。请整理为模板列；不要导入姓名、学号、手机号等身份信息`);
  for (const h of required) if (!headers.includes(h)) throw fail(`缺少「${h}」列`);
  return rows.map(r => Object.fromEntries(headers.map((h, i) => [h, r[i]])));
}
function rate(value, label) {
  // Both 45 and 45% mean 45 percent. Never guess whether 0.45 means 45%.
  return number(typeof value === 'string' ? value.replace(/%$/, '') : value, label, 0, 100, true);
}
function question(q) {
  const zeroCount = number(q.zeroCount, '零分人数', 0, 5000, true);
  const participants = number(q.participants, '有效人数', 1, 5000, true);
  if ((zeroCount != null && !Number.isInteger(zeroCount)) || (participants != null && !Number.isInteger(participants)) || (participants != null && zeroCount > participants)) throw fail('零分人数与有效人数不符');
  return { no: text(q.no, '题号', 30, true), maxScore: number(q.maxScore, '满分', 0.01, 1000),
    classRate: rate(q.classRate, '班级得分率'), gradeRate: rate(q.gradeRate, '年级得分率'), zeroCount, participants,
    stem: text(q.stem, '题干', 6000), answer: text(q.answer, '答案与评分标准', 4000),
    knowledge: text(q.knowledge, '知识点', 400), ability: text(q.ability, '能力要求', 400), misconception: text(q.misconception, '待验证的错因', 1000) };
}
function importQuestions(source) {
  const rows = records(source, ['题号', '满分', '班级得分率', '年级得分率', '零分人数', '有效人数', '题干', '答案与评分标准', '知识点', '能力要求', '待验证错因'], ['题号', '满分', '班级得分率']);
  if (rows.length > 100) throw fail('每个研究单元最多 100 道题');
  const questions = rows.map(r => question({ no: r['题号'], maxScore: r['满分'], classRate: r['班级得分率'], gradeRate: r['年级得分率'], zeroCount: r['零分人数'], participants: r['有效人数'], stem: r['题干'], answer: r['答案与评分标准'], knowledge: r['知识点'], ability: r['能力要求'], misconception: r['待验证错因'] }));
  if (new Set(questions.map(q => q.no)).size !== questions.length) throw fail('题号不能重复');
  return questions;
}
function importComparison(source) {
  const rows = records(source, ['研究编号', '前测', '后测', '延后测', '满分'], ['研究编号', '前测', '后测', '满分']);
  const clean = rows.map(r => {
    if (!/^R\d{3,6}$/.test(r['研究编号'])) throw fail('研究编号请使用 R001 等随机研究编号，不要填写学号');
    const max = number(r['满分'], '满分', 0.01, 1000);
    return { code: r['研究编号'], max, pre: number(r['前测'], '前测', 0, max, true), post: number(r['后测'], '后测', 0, max, true), delayed: number(r['延后测'], '延后测', 0, max, true) };
  });
  if (new Set(clean.map(r => r.code)).size !== clean.length) throw fail('研究编号不能重复');
  return clean;
}
function compare(rows) {
  function pair(key) {
    const valid = rows.filter(r => r.pre != null && r[key] != null);
    const mean = field => valid.length ? Number((valid.reduce((s, r) => s + r[field] / r.max * 100, 0) / valid.length).toFixed(2)) : null;
    const before = mean('pre'), after = mean(key);
    return { n: valid.length, excluded: rows.length - valid.length, before, after, change: valid.length ? Number((after - before).toFixed(2)) : null };
  }
  return { total: rows.length, post: pair('post'), delayed: pair('delayed') };
}
module.exports = { fail, text, number, date, question, parseDelimited, importQuestions, importComparison, compare };
