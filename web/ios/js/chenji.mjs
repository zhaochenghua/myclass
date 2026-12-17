// 晨计数据抓取（在手机/平板浏览器端执行）。
// 登录由后端用服务器保存的晨计账号换取短期 X-TOKEN；考试、班级、试题与
// 作答分布由前端直接请求 teacher.chenji100.com（该站允许跨域），最后把
// 精简后的数据交给后端渲染 PDF 课件。

export const CHENJI_ORIGIN = 'https://teacher.chenji100.com';
const CHENJI_APP_ID = '5';

function abortError() {
  const error = new Error('已取消');
  error.name = 'AbortError';
  return error;
}

function linkedSignal(parent, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const forward = () => controller.abort();
  if (parent) {
    if (parent.aborted) controller.abort();
    else parent.addEventListener('abort', forward, { once: true });
  }
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup() {
      clearTimeout(timer);
      parent?.removeEventListener('abort', forward);
    }
  };
}

async function requestJson(url, options, { parent, timeoutMs = 30000, timeoutMessage, networkMessage } = {}) {
  const guard = linkedSignal(parent, timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: guard.signal, cache: 'no-store' });
    let payload = null;
    try { payload = await response.json(); } catch { payload = null; }
    if (!response.ok) {
      const error = new Error(payload?.error || payload?.message || `请求失败：HTTP ${response.status}`);
      error.status = response.status;
      error.code = payload?.code || '';
      error.needsCredentials = payload?.needsCredentials === true;
      error.account = payload?.account || '';
      throw error;
    }
    return payload;
  } catch (error) {
    if (parent?.aborted) throw abortError();
    if (guard.timedOut()) throw new Error(timeoutMessage || '请求超时，请稍后重试');
    if (error?.status) throw error;
    if (error?.name === 'AbortError') throw abortError();
    if (networkMessage) {
      if (error instanceof TypeError || /fetch|network|load failed/i.test(error?.message || '')) {
        throw new Error(networkMessage);
      }
      throw error;
    }
    throw error;
  } finally {
    guard.cleanup();
  }
}

async function chenjiPost(session, pathname, body, { signal, timeoutMs = 30000 } = {}) {
  const url = new URL(CHENJI_ORIGIN + pathname);
  url.searchParams.set('tenant_id', session.tenantId);
  const payload = await requestJson(url.href, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-APP-ID': CHENJI_APP_ID,
      'X-TOKEN': session.token
    },
    body: JSON.stringify(body)
  }, {
    parent: signal,
    timeoutMs,
    timeoutMessage: '连接晨计平台超时，请检查手机/平板的网络后重试',
    networkMessage: '无法连接晨计平台，请确认设备能访问 teacher.chenji100.com'
  });
  const code = Number(payload?.code);
  if (code !== 200 && code !== 0) {
    if (code === 401) throw new Error('晨计登录已过期，请关闭后重新打开重试');
    throw new Error(payload?.message || `晨计接口返回异常（${payload?.code ?? '未知'}）`);
  }
  return payload?.data ?? payload;
}

export async function requestChenjiSession({ apiBase, token, signal, account, password }) {
  const body = account !== undefined || password !== undefined
    ? { account: String(account ?? ''), password: String(password ?? '') }
    : {};
  const payload = await requestJson(`${apiBase}/chenji/session`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }, {
    parent: signal,
    timeoutMs: 25000,
    timeoutMessage: '获取晨计登录状态超时，请稍后重试'
  });
  if (!payload?.token || !payload?.tenantId || !payload?.schoolId) throw new Error('晨计登录状态无效，请稍后重试');
  return payload;
}

function normalizeSubject(subject) {
  return {
    id: String(subject.id),
    name: String(subject.name || '').trim(),
    fullScore: String(subject.full_score || '').trim(),
    published: subject.is_published !== false
  };
}

export async function loadChenjiExams({ apiBase, token, signal, account, password }) {
  const session = await requestChenjiSession({ apiBase, token, signal, account, password });
  const filter = await chenjiPost(session, '/api/edu/halo/get_user_reports_filter', {
    school_id: session.schoolId,
    campus_id: session.campusId
  }, { signal, timeoutMs: 20000 }).catch(error => {
    if (error?.name === 'AbortError') throw error;
    // 过滤器只用于确定当前学年，失败时退回按今年查询。
    return null;
  });
  const schoolYear = Number(filter?.school_years?.[0]?.value) || new Date().getFullYear();
  const reports = [];
  for (let page = 1; page <= 5; page++) {
    const data = await chenjiPost(session, '/api/edu/halo/search_reports', {
      school_year: schoolYear,
      grade_id: '0',
      report_types: [1],
      page_no: page,
      limit: 100
    }, { signal, timeoutMs: 30000 });
    const list = Array.isArray(data?.reports) ? data.reports : [];
    reports.push(...list);
    const total = Number(data?.total) || 0;
    if (list.length < 100 || (total > 0 && reports.length >= total)) break;
  }
  const taught = (Array.isArray(session.subjectNames) ? session.subjectNames : [])
    .map(name => String(name).trim()).filter(Boolean);
  const taughtSet = new Set(taught);
  const exams = [];
  for (const report of reports) {
    if (!report || report.id == null) continue;
    const subjects = (Array.isArray(report.subjects) ? report.subjects : [])
      .filter(subject => subject && subject.id != null && subject.is_published !== false)
      .map(normalizeSubject)
      .filter(subject => subject.name && (!taughtSet.size || taughtSet.has(subject.name)));
    if (!subjects.length) continue;
    const groups = Array.isArray(report.config_groups) ? report.config_groups : [];
    const group = groups.find(item => item?.is_default) || groups[0];
    exams.push({
      id: String(report.id),
      name: String(report.name || '').trim() || `考试 ${report.id}`,
      gradeName: String(report.grade_name || report.base_grade_name || '').trim(),
      examTypeName: String(report.exam_type_name || '').trim(),
      updatedAt: Number(report.updated_at) || 0,
      configGroupId: String(group?.id || report.id),
      subjects
    });
  }
  return { session, schoolYear, exams };
}

function normalizeClass(item) {
  return {
    id: String(item.class_id || item.id || ''),
    name: String(item.class_name || item.name || '').trim(),
    uploaded: Number(item.upload_student_count) || 0,
    total: Number(item.should_student_count) || 0,
    // 行政班按班级维度（class_dim=1）取逐题，教学班（如“通选1/通学…”）按学科教学班维度（class_dim=2）取逐题。
    classDim: item.is_admin ? 1 : 2
  };
}

function classesFromMeta(meta, exam) {
  const byId = new Map();
  for (const label of Array.isArray(meta?.subject_labels) ? meta.subject_labels : []) {
    for (const subject of Array.isArray(label?.subjects) ? label.subjects : []) {
      const id = String(subject?.subject_id ?? '');
      if (id && !byId.has(id)) byId.set(id, subject);
    }
  }
  const subjects = exam.subjects.map(examSubject => {
    const metaSubject = byId.get(String(examSubject.id))
      || [...byId.values()].find(item => String(item?.subject_id) !== '0' && String(item?.subject_name || '').trim() === examSubject.name);
    // 必须使用本学科自己的班级名单和本学科人数；不能回退到“全部学科”的行政班名单，
    // 否则会漏掉“通选1/通学…”等教学班，并把全科人数误当成本场考试本学科人数。
    const own = Array.isArray(metaSubject?.class_list) ? metaSubject.class_list : [];
    const uploaded = own.filter(item => Number(item.upload_student_count) > 0);
    const visible = own.filter(item => item.is_visible);
    const picked = uploaded.length ? uploaded : (visible.length ? visible : own);
    const seen = new Set();
    const classes = picked.map(normalizeClass)
      .filter(item => item.id && item.name && !seen.has(item.id) && seen.add(item.id));
    return { id: examSubject.id, name: examSubject.name, fullScore: examSubject.fullScore, classes };
  }).filter(subject => subject.classes.length);
  return subjects;
}

export async function loadChenjiClasses({ session, exam, signal }) {
  const data = await chenjiPost(session, '/api/edu/halo/get_report_meta', {
    report_id: exam.id,
    config_group_id: exam.configGroupId,
    school_id: session.schoolId,
    campus_id: session.campusId,
    report_level: 1
  }, { signal, timeoutMs: 30000 });
  const meta = data?.meta;
  if (!meta) throw new Error('未读取到该考试的班级信息');
  const subjects = classesFromMeta(meta, exam);
  if (!subjects.length) throw new Error('该考试暂无已上传成绩的班级');
  return { version: String(meta.version || ''), subjects };
}

function collectQuestionNodes(tree) {
  const nodes = [];
  const seen = new Set();
  function walk(items, inheritedSection = '') {
    for (const node of Array.isArray(items) ? items : []) {
      if (node?.paper_question) {
        const key = String(node.question_id || node.paper_question.id || '');
        if (key && !seen.has(key)) {
          seen.add(key);
          nodes.push({ node, section: inheritedSection });
        }
        continue;
      }
      const section = String(node?.question_title || inheritedSection || '').trim();
      if (Array.isArray(node?.children)) walk(node.children, section);
    }
  }
  walk(tree);
  return nodes;
}

function studentNamesForEntry(entry) {
  if (!entry) return [];
  const names = [];
  for (const answer of Array.isArray(entry.student_answers) ? entry.student_answers : []) {
    const name = String(answer?.student?.student_name || answer?.student?.name || answer?.student_name || '').trim();
    if (name && !names.includes(name)) names.push(name);
    if (names.length >= 100) break;
  }
  return names;
}

function unansweredStudentNames(list) {
  const entry = (Array.isArray(list) ? list : []).find(item => String(item?.name ?? '').trim() === '未作答');
  return studentNamesForEntry(entry);
}

function zeroScoreStudentNames(list) {
  const entry = (Array.isArray(list) ? list : []).find(item => String(item?.name ?? '').trim() === '0分');
  if (!entry) return [];
  const count = Array.isArray(entry.student_answers) ? entry.student_answers.length : 0;
  if (count < 1 || count > 3) return [];
  return studentNamesForEntry(entry);
}

function normalizeDistributes(list) {
  return (Array.isArray(list) ? list : []).map(item => {
    const seq = Number(item?.seq);
    const count = Array.isArray(item?.student_answers) ? item.student_answers.length : 0;
    const rate = String(item?.rate ?? '').trim().replace(/%$/, '');
    return {
      label: String(item?.name ?? '').trim(),
      rate,
      count,
      correct: item?.right_or_full === true,
      seq: Number.isFinite(seq) ? seq : 0
    };
  }).filter(item => item.label && (item.seq >= 0 || item.count > 0 || Number.parseFloat(item.rate) > 0 || item.correct))
    .map(({ label, rate, count, correct }) => ({ label, rate, count, correct }));
}

async function mapWithLimit(items, limit, worker) {
  const list = Array.isArray(items) ? items : [];
  const results = new Array(list.length);
  let next = 0;
  async function run() {
    while (next < list.length) {
      const index = next++;
      results[index] = await worker(list[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, run));
  return results;
}

function aggregateGradeDistributes(items) {
  const byLabel = new Map();
  for (const item of items) {
    for (const raw of Array.isArray(item?.distributes) ? item.distributes : []) {
      const label = String(raw?.name ?? '').trim();
      if (!label) continue;
      const count = Array.isArray(raw?.student_answers) ? raw.student_answers.length : 0;
      const seq = Number(raw?.seq);
      const keep = count > 0 || raw?.right_or_full === true || (Number.isFinite(seq) && seq >= 0);
      if (!keep) continue;
      if (!byLabel.has(label)) {
        byLabel.set(label, { label, count: 0, correct: false, seq: Number.isFinite(seq) ? seq : 0 });
      }
      const entry = byLabel.get(label);
      entry.count += count;
      if (raw?.right_or_full === true) entry.correct = true;
    }
  }
  const total = [...byLabel.values()].reduce((sum, item) => sum + item.count, 0);
  // 保持与班级作答统计一致的晨计原始顺序（解答题“满分”在最后，而不是按 seq 排序到最前）。
  return [...byLabel.values()].map(item => ({
    label: item.label,
    rate: total > 0 ? String(Number(((item.count / total) * 100).toFixed(2))) : '0',
    count: item.count,
    correct: item.correct
  }));
}

export async function buildChenjiCourseware({ apiBase, token, session, exam, examInfo, subject, classInfo, signal }) {
  const reportBody = {
    report_id: exam.id,
    choice_label_code: '0',
    exam_subject: Number(subject.id) || subject.id,
    config_group_id: exam.configGroupId,
    version: examInfo.version || '',
    with_assign_score: false,
    with_weight_score: false,
    with_convert_score: false,
    with_visit_student: true,
    with_art_student: true,
    with_sport_student: true,
    campus_ids: [session.campusId],
    class_ids: [classInfo.id],
    class_dim: classInfo.classDim === 2 ? 2 : 1,
    school_id: session.schoolId,
    report_level: 1
  };
  const [sheet, statsSheet] = await Promise.all([
    chenjiPost(session, '/api/edu/halo/get_report_sheet', { ...reportBody, sheet_types: [22] }, { signal, timeoutMs: 45000 }),
    chenjiPost(session, '/api/edu/halo/get_report_sheet', { ...reportBody, sheet_types: [1, 7, 15] }, { signal, timeoutMs: 45000 })
  ]);
  const tree = sheet?.question_answer_detail?.questions;
  const collected = collectQuestionNodes(tree);
  if (!collected.length) throw new Error('该班级暂无逐题分析数据，请换一个班级或等待晨计发布学情');
  const questions = collected.map(({ node, section }, index) => {
    const paperQuestion = node.paper_question || {};
    const question = paperQuestion.question || {};
    const options = [];
    for (const group of Array.isArray(question.option_groups) ? question.option_groups : []) {
      for (const option of Array.isArray(group?.options) ? group.options : []) {
        options.push({
          title: String(option?.title ?? '').trim() || String(options.length + 1),
          html: String(option?.content ?? '')
        });
      }
    }
    const answer = (Array.isArray(question.answers) ? question.answers : [])
      .map(item => String(item?.content ?? '').trim())
      .filter(Boolean)
      .join(' / ');
    const analysisHtml = (Array.isArray(question.analyses) ? question.analyses : [])
      .map(item => String(item?.content ?? '').trim())
      .filter(Boolean)
      .join('<br>');
    return {
      questionId: String(node.question_id || paperQuestion.id || question.id || ''),
      payload: {
        no: String(node.question_title || paperQuestion.name || index + 1).trim(),
        section,
        stemHtml: String(question.stem?.content ?? ''),
        options,
        answer,
        analysisHtml,
        score: String(node.full_score ?? paperQuestion.score ?? '').trim(),
        classRate: String(node.class_score_rate ?? '').trim(),
        campusRate: String(node.campus_score_rate ?? '').trim(),
        stats: []
      }
    };
  });
  const questionIds = questions.map(item => item.questionId).filter(Boolean);
  const distributeBase = {
    question_ids: questionIds,
    report_id: exam.id,
    exam_subject: Number(subject.id) || subject.id,
    version: examInfo.version || '',
    config_group_id: exam.configGroupId,
    choice_label_code: '0'
  };
  const distribute = await chenjiPost(session, '/api/edu/halo/get_question_student_answer_distribute', {
    ...distributeBase,
    class_ids: [classInfo.id]
  }, { signal, timeoutMs: 45000 });
  const map = distribute?.question_distribute_map || {};
  // 年级作答统计：汇总本学科全部已上传成绩班级的各选项人数，再计算年级比例。
  const otherClasses = (Array.isArray(subject.classes) ? subject.classes : [])
    .filter(item => item?.id && String(item.id) !== String(classInfo.id));
  const otherMaps = await mapWithLimit(otherClasses, 4, async item => {
    const data = await chenjiPost(session, '/api/edu/halo/get_question_student_answer_distribute', {
      ...distributeBase,
      class_ids: [item.id]
    }, { signal, timeoutMs: 45000 });
    return data?.question_distribute_map || {};
  });
  const gradeMaps = [map, ...otherMaps];
  for (const item of questions) {
    item.payload.stats = normalizeDistributes(map[item.questionId]?.distributes);
    item.payload.gradeStats = aggregateGradeDistributes(
      gradeMaps.map(classMap => classMap?.[item.questionId])
    );
    item.payload.unanswered = unansweredStudentNames(map[item.questionId]?.distributes);
    item.payload.zeroScoreStudents = zeroScoreStudentNames(map[item.questionId]?.distributes);
  }
  const clean = value => value === undefined || value === null ? '' : String(value).trim();
  const pickRow = (report, subjectId) => {
    const rows = Array.isArray(report?.subject_data_list) ? report.subject_data_list : [];
    return rows.find(row => Number(row.subject_id) === Number(subjectId)) || rows[0] || null;
  };
  const ratioRate = (row, name) => clean((row?.ratio_list || []).find(item => item.name === name)?.rate);
  const compare = statsSheet?.subject_score_compare || {};
  const classReport = (compare.org_reports || []).find(item => String(item.org_id) === String(classInfo.id)) || (compare.org_reports || [])[0] || null;
  const classRow = pickRow(classReport, subject.id);
  const gradeRow = pickRow(compare.campus_report, subject.id);
  const rankCompare = statsSheet?.rank_compare || {};
  const rankReport = (rankCompare.org_reports || []).find(item => String(item.org_id) === String(classInfo.id)) || (rankCompare.org_reports || [])[0] || null;
  const summary = {
    avgClass: clean(classRow?.avg_score),
    avgGrade: clean(gradeRow?.avg_score),
    maxClass: clean(classRow?.max_score),
    maxGrade: clean(gradeRow?.max_score),
    excellentClass: ratioRate(classRow, '优秀'),
    excellentGrade: ratioRate(gradeRow, '优秀'),
    passClass: ratioRate(classRow, '及格'),
    passGrade: ratioRate(gradeRow, '及格'),
    rank: clean(rankReport?.org_rank),
    fullScore: clean(classRow?.full_score || gradeRow?.full_score || subject.fullScore),
    should: Number(classRow?.should_student_count) || 0,
    indeed: Number(classRow?.indeed_student_count) || 0
  };
  const rawStudents = Array.isArray(statsSheet?.student_score?.student_reports) ? statsSheet.student_score.student_reports : [];
  const students = rawStudents.map(item => {
    const rows = Array.isArray(item?.subject_data_list) ? item.subject_data_list : [];
    const data = rows.find(row => Number(row.subject_id) === Number(subject.id)) || rows[0] || {};
    const absent = Number(data.status) === 2 || data.score === '' || data.score === null || data.score === undefined;
    return {
      name: clean(item?.student_name),
      code: clean(item?.student_code),
      score: absent ? '' : clean(data.score),
      classRank: absent ? '' : clean(data.class_rank),
      campusRank: absent ? '' : clean(data.campus_rank),
      absent
    };
  }).filter(item => item.name);
  students.sort((a, b) => {
    if (a.absent !== b.absent) return a.absent ? 1 : -1;
    if (!a.absent) {
      const ar = Number(a.classRank) || 99999;
      const br = Number(b.classRank) || 99999;
      if (ar !== br) return ar - br;
      const as = Number(a.score) || 0;
      const bs = Number(b.score) || 0;
      if (as !== bs) return bs - as;
    }
    return a.code.localeCompare(b.code, 'zh-CN', { numeric: true }) || a.name.localeCompare(b.name, 'zh-CN');
  });
  const payload = {
    examName: exam.name,
    subjectName: subject.name,
    className: classInfo.name,
    summary,
    students,
    questions: questions.map(item => item.payload)
  };
  const result = await requestJson(`${apiBase}/chenji/courseware`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }, {
    parent: signal,
    timeoutMs: 120000,
    timeoutMessage: '后端生成课件超时，请稍后重试'
  });
  if (!result?.item?.id) throw new Error('后端未返回生成的课件');
  return { item: result.item, title: result.title || result.item.title || payload.examName, count: questions.length };
}
