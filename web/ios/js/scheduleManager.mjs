import {
  WEEKDAY_NAMES,
  WEEKDAY_SHORT,
  COURSE_COLORS,
  COURSE_TYPES,
  defaultZhejiangBells,
  defaultZhejiangSchedule,
  normalizeSchedule,
  activeBellOf,
  formatDateYmd,
  parseDateYmd,
  getMondayOf,
  addDays,
  weekNumberFor,
  resolveDay,
  resolveWeek,
  findTodayStatus,
  lookupClassProgress,
  formatProgressSummary,
  normalizeClassName,
  matchClassCandidate,
  buildAiImportPrompt,
  parseAiImportedText,
  buildTermIcsCalendar
} from './scheduleEngine.mjs?v=20270101-sched8';

const LOCAL_STORAGE_KEY = 'myclass.schedule.v1';
const CLASS_COLOR_MEMORY_KEY = 'myclass.schedule.classColors.v1';

function esc(str) {
  return String(str ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

function uid(prefix = 'id') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

const STYLE_ID = 'myclass-schedule-manager-style';
const CSS_TEXT = `
.sched-overlay{position:fixed;top:0;right:0;bottom:0;left:0;inset:0;z-index:26000;display:flex;align-items:center;justify-content:center;background:rgba(4,10,20,.78);padding:10px;box-sizing:border-box}
.sched-modal{width:100%;max-width:960px;height:100%;max-height:94vh;display:flex;flex-direction:column;background:#0f172a;color:#e2e8f0;border:1px solid rgba(148,163,184,.22);border-radius:18px;overflow:hidden;box-shadow:0 24px 64px rgba(0,0,0,.55);font:14px/1.5 system-ui,-apple-system,sans-serif}
.sched-head{display:flex;align-items:center;gap:10px;padding:12px 16px;background:#111c33;border-bottom:1px solid rgba(148,163,184,.16);flex:none}
.sched-head h2{margin:0;font-size:17px;font-weight:700;color:#f8fafc;flex:1;min-width:0}
.sched-head-sub{font-size:12px;color:#94a3b8;display:block;font-weight:400;margin-top:2px}
.sched-close{width:36px;height:36px;border-radius:10px;border:1px solid rgba(148,163,184,.24);background:rgba(255,255,255,.04);color:#cbd5e1;font-size:22px;line-height:1;cursor:pointer;flex:none}
.sched-tabs{display:flex;gap:6px;padding:8px 14px;background:#0b1324;border-bottom:1px solid rgba(148,163,184,.14);flex:none;overflow-x:auto}
.sched-tab{padding:7px 13px;border-radius:10px;border:1px solid transparent;background:transparent;color:#94a3b8;font:inherit;font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap}
.sched-tab.is-active{background:rgba(56,189,248,.16);border-color:rgba(56,189,248,.4);color:#38bdf8}
.sched-body{flex:1;min-height:0;overflow:auto;padding:12px 14px 20px;-webkit-overflow-scrolling:touch}
.sched-banner{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px 12px;border-radius:12px;background:rgba(30,41,59,.85);border:1px solid rgba(148,163,184,.18);margin-bottom:10px}
.sched-banner-main{flex:1;min-width:180px}
.sched-banner-title{font-weight:700;color:#38bdf8;font-size:13.5px}
.sched-banner-sub{font-size:12px;color:#cbd5e1;margin-top:2px}
.sched-weekbar{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;flex-wrap:wrap}
.sched-weeknav{display:flex;align-items:center;gap:6px}
.sched-btn{padding:6px 12px;border-radius:9px;border:1px solid rgba(148,163,184,.25);background:rgba(255,255,255,.06);color:#e2e8f0;font:inherit;font-size:13px;cursor:pointer;white-space:nowrap}
.sched-btn:hover{border-color:#38bdf8;color:#fff}
.sched-btn-primary{background:#1d6fe8;border-color:#1d6fe8;color:#fff;font-weight:600}
.sched-btn-danger{background:rgba(225,29,72,.16);border-color:rgba(225,29,72,.45);color:#fda4af}
.sched-btn-sm{padding:4px 9px;font-size:12px;border-radius:7px}
.sched-grid-wrap{overflow-x:auto;border:1px solid rgba(148,163,184,.18);border-radius:12px;background:#0b1324}
.sched-grid{width:100%;min-width:460px;border-collapse:collapse;table-layout:fixed}
.sched-grid th,.sched-grid td{border:1px solid rgba(148,163,184,.12);vertical-align:top;padding:3px}
.sched-grid th{background:#111c33;text-align:center;padding:6px 3px;font-size:12px;color:#cbd5e1;font-weight:600}
.sched-grid th.is-today{background:#172554;color:#38bdf8}
.sched-grid th.is-holiday{background:#22162b;color:#f9a8d4}
.sched-grid th small{display:block;font-size:10.5px;color:#64748b;font-weight:400;margin-top:1px}
.sched-grid th.is-today small{color:#7dd3fc}
.sched-time-cell{width:56px;text-align:center;background:#0f172a;padding:4px 2px!important;vertical-align:middle!important}
.sched-time-name{font-size:11.5px;font-weight:700;color:#cbd5e1;display:block}
.sched-time-hm{font-size:10px;color:#64748b;display:block}
.sched-group-sep td{border-top:2px solid rgba(148,163,184,.3)}
.sched-slot{height:52px;cursor:pointer;position:relative;transition:background .12s}
.sched-slot:hover{background:rgba(56,189,248,.08)}
.sched-slot.is-today{background:rgba(23,37,84,.32)}
.sched-course-card{height:100%;min-height:46px;border-radius:8px;padding:4px 5px;color:#fff;box-sizing:border-box;display:flex;flex-direction:column;justify-content:center;position:relative;cursor:pointer;overflow:hidden}
.sched-course-title{font-size:12px;font-weight:700;line-height:1.25;word-break:break-all}
.sched-course-sub{font-size:10.5px;opacity:.9;line-height:1.2;margin-top:2px;word-break:break-all}
.sched-badge{position:absolute;top:2px;right:2px;padding:0 4px;border-radius:4px;font-size:10px;font-weight:700;line-height:1.45;background:rgba(15,23,42,.75);color:#fff}
.sched-badge-add{background:#ea580c}
.sched-badge-mod{background:#e11d48}
.sched-card{background:#111c33;border:1px solid rgba(148,163,184,.16);border-radius:14px;padding:12px 14px;margin-bottom:12px}
.sched-card h3{margin:0 0 8px;font-size:14.5px;color:#f8fafc;display:flex;align-items:center;justify-content:space-between;gap:8px}
.sched-form-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px}
.sched-field{display:flex;flex-direction:column;gap:4px}
.sched-field span{font-size:12px;color:#94a3b8}
.sched-field input,.sched-field select,.sched-field textarea{padding:8px 10px;border-radius:9px;border:1px solid rgba(148,163,184,.25);background:#0b1324;color:#f8fafc;font:inherit;font-size:13.5px;box-sizing:border-box;width:100%}
.sched-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.sched-list-item{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 10px;border-radius:10px;background:#0b1324;border:1px solid rgba(148,163,184,.14);margin-top:7px}
.sched-list-item strong{color:#f8fafc;font-size:13.5px}
.sched-list-item small{color:#94a3b8;font-size:12px;display:block;margin-top:2px}
.sched-pill-group{display:flex;flex-wrap:wrap;gap:6px}
.sched-pill{padding:5px 11px;border-radius:999px;border:1px solid rgba(148,163,184,.25);background:#0b1324;color:#cbd5e1;font:inherit;font-size:12.5px;cursor:pointer}
.sched-pill.is-active{background:rgba(56,189,248,.18);border-color:#38bdf8;color:#38bdf8;font-weight:600}
.sched-color-row{display:flex;flex-wrap:wrap;gap:8px;margin-top:2px}
.sched-color-dot{width:26px;height:26px;border-radius:50%;border:2px solid transparent;cursor:pointer}
.sched-color-dot.is-active{border-color:#fff;box-shadow:0 0 0 2px #38bdf8}
.sched-check-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid rgba(148,163,184,.1);cursor:pointer}
.sched-check-row:last-child{border-bottom:0}
.sched-overlay [hidden],.sched-submodal-shade [hidden]{display:none!important}
.sched-modal input[type=checkbox],.sched-submodal input[type=checkbox]{width:18px;height:18px;padding:0;margin:0;border:0;background:transparent;appearance:auto;-webkit-appearance:auto;accent-color:#38bdf8;flex:none;cursor:pointer}
.sched-modal .sched-check-row input[type=checkbox],.sched-submodal .sched-check-row input[type=checkbox]{width:44px;height:24px;min-width:44px;padding:0;margin:0;border-radius:999px;border:1px solid rgba(148,163,184,.4);background:#334155;appearance:none;-webkit-appearance:none;position:relative;flex:none;cursor:pointer;transition:background .18s,border-color .18s}
.sched-modal .sched-check-row input[type=checkbox]::after,.sched-submodal .sched-check-row input[type=checkbox]::after{content:"";position:absolute;top:1px;left:1px;width:20px;height:20px;border-radius:50%;background:#e2e8f0;box-shadow:0 1px 3px rgba(0,0,0,.35);transition:transform .18s,background .18s}
.sched-modal .sched-check-row input[type=checkbox]:checked,.sched-submodal .sched-check-row input[type=checkbox]:checked{background:#0ea5e9;border-color:#38bdf8}
.sched-modal .sched-check-row input[type=checkbox]:checked::after,.sched-submodal .sched-check-row input[type=checkbox]:checked::after{transform:translateX(20px);background:#ffffff}
.sched-perm-badge{padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:600}
.sched-perm-ok{background:rgba(16,185,129,.18);color:#34d399}
.sched-perm-warn{background:rgba(245,158,11,.18);color:#fbbf24}
.sched-submodal-shade{position:fixed;top:0;right:0;bottom:0;left:0;inset:0;z-index:27000;display:flex;align-items:center;justify-content:center;background:rgba(2,6,14,.74);padding:12px;box-sizing:border-box}
.sched-submodal{width:100%;max-width:480px;max-height:90vh;overflow:auto;background:#111c33;border:1px solid rgba(148,163,184,.25);border-radius:16px;padding:16px;color:#e2e8f0;box-shadow:0 20px 56px rgba(0,0,0,.6)}
.sched-submodal h3{margin:0 0 12px;font-size:16px;color:#f8fafc}
.sched-submodal-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:14px;flex-wrap:wrap}
.sched-bell-row{display:grid;grid-template-columns:46px 1fr 94px 86px 86px 34px;gap:6px;align-items:center;margin-top:6px}
.sched-inline-board{margin-top:10px;display:flex;flex-direction:column;gap:10px}
.sched-inline-board:empty{display:none;margin-top:0}
.sched-inline-today-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;color:#94a3b8;font-weight:600}
.sched-inline-today-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:8px}
.sched-inline-session{position:relative;display:flex;flex-direction:column;gap:3px;padding:8px 10px 8px 12px;border-radius:11px;background:rgba(15,23,42,.72);border:1px solid rgba(148,163,184,.18);cursor:pointer;transition:border-color .15s,background .15s;overflow:hidden;text-align:left;color:#f8fafc;font:inherit}
.sched-inline-session:hover{border-color:rgba(56,189,248,.5);background:rgba(15,23,42,.9)}
.sched-inline-session.is-highlight{border-color:rgba(56,189,248,.65);background:rgba(14,165,233,.13)}
.sched-inline-session.is-done{opacity:.62}
.sched-inline-session-bar{position:absolute;left:0;top:6px;bottom:6px;width:3.5px;border-radius:999px}
.sched-inline-session-top{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11.5px;color:#94a3b8}
.sched-inline-session-title{font-size:13.5px;font-weight:700;color:#f8fafc;line-height:1.25}
.sched-inline-session-prog{font-size:11.5px;color:#7dd3fc;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sched-inline-pill{display:inline-block;padding:1px 6px;border-radius:999px;font-size:10.5px;font-weight:700;background:rgba(56,189,248,.2);color:#38bdf8}
.sched-inline-pill.is-now{background:rgba(16,185,129,.22);color:#34d399}
.sched-inline-pill.is-add{background:rgba(234,88,12,.26);color:#fdba74}
.sched-inline-pill.is-mod{background:rgba(225,29,72,.26);color:#fda4af}
.sched-inline-weekbar{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:nowrap}
.sched-inline-grid-wrap{overflow-x:auto;border:1px solid rgba(148,163,184,.18);border-radius:12px;background:rgba(7,13,26,.78);-webkit-overflow-scrolling:touch}
.sched-inline-grid{width:100%;min-width:0;border-collapse:collapse;table-layout:fixed}
.sched-inline-grid th,.sched-inline-grid td{border:1px solid rgba(148,163,184,.1);padding:1.5px;vertical-align:top}
.sched-inline-grid th{background:rgba(17,28,51,.85);text-align:center;padding:4px 1px;font-size:11px;color:#cbd5e1;font-weight:600;white-space:nowrap}
.sched-inline-grid th.is-today{background:rgba(14,165,233,.24);color:#38bdf8}
.sched-inline-grid th.is-holiday{background:rgba(157,23,77,.2);color:#f9a8d4}
.sched-inline-grid th small{display:block;font-size:9.5px;color:#64748b;font-weight:400;margin-top:1px}
.sched-inline-grid th.is-today small{color:#bae6fd}
.sched-inline-time{width:38px;text-align:center;background:rgba(15,23,42,.85);vertical-align:middle!important;padding:2px 1px!important}
.sched-inline-time b{display:block;font-size:10.5px;color:#cbd5e1;line-height:1.1}
.sched-inline-time span{display:block;font-size:9px;color:#64748b;line-height:1.1}
.sched-inline-slot{height:32px;cursor:pointer}
.sched-inline-slot:hover{background:rgba(56,189,248,.08)}
.sched-inline-slot.is-today{background:rgba(14,165,233,.09)}
.sched-inline-card{height:100%;min-height:28px;border-radius:6px;padding:2px 2px 2px 5px;box-sizing:border-box;display:flex;flex-direction:column;justify-content:center;position:relative;overflow:hidden;border:1px solid rgba(255,255,255,.16);color:#f8fafc}
.sched-inline-card-bar{position:absolute;left:0;top:2.5px;bottom:2.5px;width:2.5px;border-radius:999px}
.sched-inline-card-name{font-size:10.5px;font-weight:700;line-height:1.14;overflow:hidden}
.sched-inline-card-name .cn-l1,.sched-inline-card-name .cn-l2{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sched-inline-card-name .cn-l1{font-size:9.5px;opacity:.92}
.sched-inline-card-sub{font-size:9px;color:#cbd5e1;line-height:1.1;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sched-grid-stage{position:relative;min-width:100%}
.sched-now-line{position:absolute;left:0;right:0;height:2px;background:linear-gradient(90deg,#f43f5e 0%,rgba(244,63,94,.9) 55%,rgba(244,63,94,.42) 100%);box-shadow:0 0 8px rgba(244,63,94,.65);pointer-events:none;z-index:6;transition:top .6s ease}
.sched-now-badge{position:absolute;left:1px;top:50%;transform:translateY(-50%);padding:1px 3px;border-radius:999px;background:#f43f5e;color:#fff;font-size:9px;font-weight:700;line-height:1.15;box-shadow:0 1px 4px rgba(0,0,0,.45);white-space:nowrap}
.sched-now-dot{position:absolute;top:50%;width:7px;height:7px;border-radius:50%;background:#f43f5e;border:1.5px solid #fff;transform:translate(-50%,-50%);box-shadow:0 0 7px rgba(244,63,94,.9)}
@media (max-width:640px){
  .sched-overlay{padding:0}
  .sched-modal{border-radius:0;max-height:100vh}
  .sched-bell-row{grid-template-columns:36px 1fr 82px 74px 74px 30px;gap:4px}
  .sched-bell-row input,.sched-bell-row select{padding:6px 4px;font-size:12px}
  .sched-inline-today-list{grid-template-columns:1fr}
  .sched-inline-grid-wrap{margin-left:-10px;margin-right:-10px;border-radius:10px}
  .sched-inline-time{width:30px}
  .sched-inline-time b{font-size:9.5px}
  .sched-inline-time span{font-size:8px}
  .sched-inline-grid th{font-size:10px;padding:3px 0}
  .sched-inline-grid th small{font-size:8.5px}
  .sched-inline-slot{height:29px}
  .sched-inline-card{min-height:25px;padding:1.5px 1.5px 1.5px 4px;border-radius:5px}
  .sched-inline-card-bar{width:2px}
  .sched-inline-card-name{font-size:9.5px;line-height:1.12}
  .sched-inline-card-name .cn-l1{font-size:8.5px}
  .sched-inline-card-sub{font-size:8px}
  .sched-inline-weekbar .sched-btn-sm{padding:4px 7px;font-size:11.5px}
}
html[data-theme="light"] .sched-overlay{background:rgba(15,23,42,.42)}
html[data-theme="light"] .sched-modal{background:#f8fafc;color:#0f172a;border-color:rgba(15,23,42,.12);box-shadow:0 24px 64px rgba(15,23,42,.22)}
html[data-theme="light"] .sched-head{background:#ffffff;border-bottom-color:rgba(15,23,42,.1)}
html[data-theme="light"] .sched-head h2{color:#0f172a}
html[data-theme="light"] .sched-head-sub{color:#64748b}
html[data-theme="light"] .sched-close{border-color:rgba(15,23,42,.16);background:#f1f5f9;color:#334155}
html[data-theme="light"] .sched-tabs{background:#f1f5f9;border-bottom-color:rgba(15,23,42,.1)}
html[data-theme="light"] .sched-tab{color:#475569}
html[data-theme="light"] .sched-tab.is-active{background:rgba(37,99,235,.12);border-color:rgba(37,99,235,.32);color:#1d4ed8}
html[data-theme="light"] .sched-banner{background:#ffffff;border-color:rgba(15,23,42,.12)}
html[data-theme="light"] .sched-banner-title{color:#1d4ed8}
html[data-theme="light"] .sched-banner-sub{color:#475569}
html[data-theme="light"] .sched-btn{border-color:rgba(15,23,42,.18);background:#ffffff;color:#0f172a}
html[data-theme="light"] .sched-btn:hover{border-color:#2563eb;color:#1d4ed8}
html[data-theme="light"] .sched-btn-primary{background:#2563eb;border-color:#2563eb;color:#ffffff}
html[data-theme="light"] .sched-btn-danger{background:rgba(225,29,72,.08);border-color:rgba(225,29,72,.35);color:#be123c}
html[data-theme="light"] .sched-grid-wrap{background:#ffffff;border-color:rgba(15,23,42,.12)}
html[data-theme="light"] .sched-grid th,html[data-theme="light"] .sched-grid td{border-color:rgba(15,23,42,.08)}
html[data-theme="light"] .sched-grid th{background:#f8fafc;color:#334155}
html[data-theme="light"] .sched-grid th.is-today{background:#dbeafe;color:#1d4ed8}
html[data-theme="light"] .sched-grid th.is-holiday{background:#fce7f3;color:#be185d}
html[data-theme="light"] .sched-grid th.is-today small{color:#2563eb}
html[data-theme="light"] .sched-time-cell{background:#f8fafc}
html[data-theme="light"] .sched-time-name{color:#334155}
html[data-theme="light"] .sched-slot.is-today{background:rgba(37,99,235,.06)}
html[data-theme="light"] .sched-card{background:#ffffff;border-color:rgba(15,23,42,.1)}
html[data-theme="light"] .sched-card h3{color:#0f172a}
html[data-theme="light"] .sched-field span{color:#475569}
html[data-theme="light"] .sched-field input,html[data-theme="light"] .sched-field select,html[data-theme="light"] .sched-field textarea{background:#ffffff;color:#0f172a;border-color:rgba(15,23,42,.2)}
html[data-theme="light"] .sched-list-item{background:#f8fafc;border-color:rgba(15,23,42,.1)}
html[data-theme="light"] .sched-list-item strong{color:#0f172a}
html[data-theme="light"] .sched-list-item small{color:#64748b}
html[data-theme="light"] .sched-pill{background:#f1f5f9;border-color:rgba(15,23,42,.16);color:#334155}
html[data-theme="light"] .sched-pill.is-active{background:rgba(37,99,235,.12);border-color:#2563eb;color:#1d4ed8}
html[data-theme="light"] .sched-check-row{border-bottom-color:rgba(15,23,42,.08);color:#0f172a}
html[data-theme="light"] .sched-modal .sched-check-row input[type=checkbox],html[data-theme="light"] .sched-submodal .sched-check-row input[type=checkbox]{background:#cbd5e1;border-color:rgba(15,23,42,.2)}
html[data-theme="light"] .sched-modal .sched-check-row input[type=checkbox]:checked,html[data-theme="light"] .sched-submodal .sched-check-row input[type=checkbox]:checked{background:#2563eb;border-color:#2563eb}
html[data-theme="light"] .sched-submodal-shade{background:rgba(15,23,42,.42)}
html[data-theme="light"] .sched-submodal{background:#ffffff;color:#0f172a;border-color:rgba(15,23,42,.14);box-shadow:0 20px 56px rgba(15,23,42,.22)}
html[data-theme="light"] .sched-submodal h3{color:#0f172a}
html[data-theme="light"] .sched-inline-today-head{color:#475569}
html[data-theme="light"] .sched-inline-session{background:#ffffff;border-color:rgba(15,23,42,.12);color:#0f172a}
html[data-theme="light"] .sched-inline-session:hover{border-color:rgba(37,99,235,.45);background:#f8fafc}
html[data-theme="light"] .sched-inline-session.is-highlight{border-color:rgba(37,99,235,.45);background:#eff6ff}
html[data-theme="light"] .sched-inline-session-top{color:#64748b}
html[data-theme="light"] .sched-inline-session-title{color:#0f172a}
html[data-theme="light"] .sched-inline-session-prog{color:#2563eb}
html[data-theme="light"] .sched-inline-grid-wrap{background:#ffffff;border-color:rgba(15,23,42,.12)}
html[data-theme="light"] .sched-inline-grid th,html[data-theme="light"] .sched-inline-grid td{border-color:rgba(15,23,42,.08)}
html[data-theme="light"] .sched-inline-grid th{background:#f8fafc;color:#334155}
html[data-theme="light"] .sched-inline-grid th.is-today{background:#dbeafe;color:#1d4ed8}
html[data-theme="light"] .sched-inline-grid th.is-holiday{background:#fce7f3;color:#be185d}
html[data-theme="light"] .sched-inline-grid th.is-today small{color:#2563eb}
html[data-theme="light"] .sched-inline-time{background:#f8fafc}
html[data-theme="light"] .sched-inline-time b{color:#334155}
html[data-theme="light"] .sched-inline-slot.is-today{background:rgba(37,99,235,.06)}
html[data-theme="light"] .sched-inline-card{color:#0f172a;border-color:rgba(15,23,42,.14)}
html[data-theme="light"] .sched-inline-card-sub{color:#475569}
`;

function ensureStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const st = document.createElement('style');
  st.id = STYLE_ID;
  st.textContent = CSS_TEXT;
  document.head.appendChild(st);
}

export function createScheduleManager(ctx) {
  let schedule = loadLocalSchedule();
  let classProgress = { byClassId: {}, byClassName: {}, byNormalizedName: {} };
  let classesList = [];
  let overlay = null;
  let activeTab = 'week'; // week | ai | overrides | bells | reminder
  let weekOffset = 0;
  let inlineWeekOffset = 0;
  let inlineGridExpanded = true;
  let aiImportDraftText = '';
  let aiParsedPreview = null; // { rawPayload, normalized, classRows: [{ rawName, matchedClassId, renameToClass }], importMode }
  let classColorMemory = loadClassColorMemory();
  let nowLineTimer = null;
  let subPath = '';
  let subLoading = false;
  let subError = '';
  let subAuthToken = '';
  let subPromise = null;

  function parseHmMin(hm) {
    const m = String(hm || '').match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
  }

  function positionNowLineOnStage(stageEl, now = new Date()) {
    if (!stageEl) return;
    const line = stageEl.querySelector('.sched-now-line');
    if (!line) return;
    if (stageEl.dataset.hasToday !== '1') {
      line.hidden = true;
      return;
    }
    const rows = [...stageEl.querySelectorAll('tbody tr[data-p-start]')];
    if (!rows.length) {
      line.hidden = true;
      return;
    }
    const slots = rows.map((tr) => ({
      tr,
      start: parseHmMin(tr.dataset.pStart),
      end: parseHmMin(tr.dataset.pEnd),
      top: tr.offsetTop,
      height: tr.offsetHeight
    })).filter((s) => s.start !== null && s.end !== null && s.height > 0);
    if (!slots.length) {
      line.hidden = true;
      return;
    }

    const nowMin = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
    const first = slots[0];
    const last = slots[slots.length - 1];
    let y = null;

    if (nowMin < first.start) {
      if (first.start - nowMin <= 60) y = first.top + 1;
    } else if (nowMin > last.end) {
      if (nowMin - last.end <= 60) y = last.top + last.height - 1;
    } else {
      for (let i = 0; i < slots.length; i += 1) {
        const cur = slots[i];
        if (nowMin >= cur.start && nowMin <= cur.end) {
          const frac = (nowMin - cur.start) / Math.max(1, cur.end - cur.start);
          y = cur.top + frac * cur.height;
          break;
        }
        const next = slots[i + 1];
        if (next && nowMin > cur.end && nowMin < next.start) {
          y = cur.top + cur.height;
          break;
        }
      }
    }

    if (y === null) {
      line.hidden = true;
      return;
    }

    line.hidden = false;
    line.style.top = `${Math.round(y * 10) / 10}px`;
    const badge = line.querySelector('.sched-now-badge');
    if (badge) {
      badge.textContent = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    }
    const dot = line.querySelector('.sched-now-dot');
    const todayTh = stageEl.querySelector('thead th.is-today');
    if (dot && todayTh) {
      dot.hidden = false;
      dot.style.left = `${todayTh.offsetLeft}px`;
    } else if (dot) {
      dot.hidden = true;
    }
  }

  function updateAllNowLines() {
    const now = new Date();
    document.querySelectorAll('.sched-grid-stage[data-has-today="1"]').forEach((stage) => {
      positionNowLineOnStage(stage, now);
    });
  }

  function ensureNowLineTicker() {
    if (nowLineTimer) return;
    nowLineTimer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      updateAllNowLines();
    }, 30000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        updateAllNowLines();
        if (overlay && activeTab === 'reminder') renderActiveTab();
      }
    });
    window.addEventListener('focus', () => {
      if (overlay && activeTab === 'reminder') renderActiveTab();
    });
    window.addEventListener('resize', () => updateAllNowLines());
  }

  const isAndroidApp = () => Boolean(window.MyClassNative?.saveSchedule);
  const isIosDevice = () => !isAndroidApp()
    && (/iP(hone|ad|od)/i.test(navigator.userAgent || '')
      || (navigator.platform === 'MacIntel' && Number(navigator.maxTouchPoints || 0) > 1));
  const isStandalonePwa = () => Boolean(window.navigator?.standalone)
    || Boolean(window.matchMedia?.('(display-mode: standalone)')?.matches);

  function syncSavedToast(baseMsg) {
    if (isAndroidApp()) return `${baseMsg}，并已同步课前提醒与桌面小工具`;
    if (isIosDevice()) return `${baseMsg}（已同步云端，订阅的苹果日历将在校园网下自动更新）`;
    return `${baseMsg}（已同步云端）`;
  }

  function getServerOrigin() {
    const apiBase = String(ctx.getApiBase?.() || '').trim();
    if (/^https?:\/\//i.test(apiBase)) {
      try { return new URL(apiBase).origin; } catch { /* ignore */ }
    }
    return window.location.origin;
  }

  function buildSubscriptionInfo() {
    const origin = getServerOrigin();
    let host = window.location.hostname || '';
    try { host = new URL(origin).hostname || host; } catch { /* ignore */ }
    const isHttps = /^https:\/\//i.test(origin);
    const isLanHost = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(host)
      || /\.local$/i.test(host)
      || /^\d+\.\d+\.\d+\.\d+$/.test(host);
    const httpsUrl = subPath ? `${origin}${subPath}` : '';
    const webcalUrl = httpsUrl ? httpsUrl.replace(/^https?:/i, 'webcal:') : '';
    return { origin, host, isHttps, isLanHost, httpsUrl, webcalUrl };
  }

  async function ensureSubscriptionPath({ reset = false, silent = false } = {}) {
    const token = ctx.getToken?.() || '';
    if (!token) {
      subPath = '';
      subAuthToken = '';
      subError = '';
      return '';
    }
    if (subAuthToken !== token) {
      subPath = '';
      subError = '';
      subAuthToken = token;
    }
    if (!reset && subPath) return subPath;
    if (!reset && subPromise) return subPromise;
    subLoading = true;
    subError = '';
    if (!silent && overlay && activeTab === 'reminder') renderActiveTab();
    const run = (async () => {
      try {
        const data = await apiFetch(
          reset ? '/schedule/subscription/reset' : '/schedule/subscription',
          reset ? { method: 'POST' } : {}
        );
        subPath = String(data?.path || '');
        if (!subPath) subError = '未获取到订阅地址';
        return subPath;
      } catch (err) {
        subError = err?.message || '获取订阅地址失败';
        return '';
      } finally {
        if (subPromise === run) subPromise = null;
        subLoading = false;
        if (overlay && activeTab === 'reminder') renderActiveTab();
      }
    })();
    subPromise = run;
    return run;
  }

  async function exportIcsCalendar(scope = 'term', { copyLinkOnly = false } = {}) {
    const res = buildTermIcsCalendar(schedule, { scope });
    if (!res.eventCount) {
      ctx.toast?.('当前范围内没有可导出的课程，请先录入课表或检查学期起始周', { warn: true });
      return;
    }
    const wantServerLink = isIosDevice() || copyLinkOnly;
    if (wantServerLink && ctx.getToken?.() && ctx.getApiBase?.()) {
      try {
        const data = await apiFetch('/schedule/ics-export', {
          method: 'POST',
          body: JSON.stringify({ ics: res.ics, filename: res.filename })
        });
        if (data?.url) {
          const fullUrl = data.url.startsWith('http') ? data.url : `${window.location.origin}${data.url}`;
          if (copyLinkOnly) {
            const copied = await copyTextCompat(fullUrl);
            ctx.toast?.(copied
              ? '已复制苹果日历导入链接（5分钟有效），粘贴到 Safari 打开即可一键添加到「日历」'
              : `请复制链接到 Safari 打开：${fullUrl}`, { duration: 4500 });
            return;
          }
          ctx.toast?.(`正在拉起系统「日历」导入 ${res.eventCount} 节课…`);
          window.location.href = fullUrl;
          return;
        }
      } catch { /* fallback to blob download below */ }
    }
    try {
      const blob = new Blob([res.ics], { type: 'text/calendar;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      ctx.toast?.(`已生成日历文件 ${res.filename}（含 ${res.eventCount} 节课），打开即可导入系统日历`);
    } catch {
      ctx.toast?.('导出日历文件失败，请重试', { warn: true });
    }
  }

  function loadClassColorMemory() {
    try {
      const raw = localStorage.getItem(CLASS_COLOR_MEMORY_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  function rememberClassColor(classId, className, color) {
    const col = String(color || '').trim();
    if (!col) return;
    let changed = false;
    if (classId) {
      classColorMemory[`id:${classId}`] = col;
      changed = true;
    }
    const norm = normalizeClassName(className);
    if (norm) {
      classColorMemory[`name:${norm}`] = col;
      changed = true;
    }
    if (changed) {
      try { localStorage.setItem(CLASS_COLOR_MEMORY_KEY, JSON.stringify(classColorMemory)); } catch { /* ignore */ }
    }
  }

  function findLastColorForClass(classId, className) {
    const cid = String(classId || '').trim();
    const norm = normalizeClassName(className);
    if (cid && classColorMemory[`id:${cid}`]) return classColorMemory[`id:${cid}`];
    if (norm && classColorMemory[`name:${norm}`]) return classColorMemory[`name:${norm}`];
    const lists = [schedule.courses || [], schedule.sessionOverrides || []];
    for (const list of lists) {
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const it = list[i];
        if (!it?.color) continue;
        if (cid && it.classId === cid) return it.color;
        if (norm && normalizeClassName(it.className) === norm) return it.color;
      }
    }
    return '';
  }

  async function copyTextCompat(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch { /* fallback below */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'readonly');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy');
      ta.remove();
      return Boolean(ok);
    } catch {
      return false;
    }
  }

  function loadLocalSchedule() {
    try {
      const nativeRaw = window.MyClassNative?.getSchedule?.();
      if (nativeRaw && nativeRaw.length > 2) return normalizeSchedule(JSON.parse(nativeRaw));
    } catch { /* ignore */ }
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (raw) return normalizeSchedule(JSON.parse(raw));
    } catch { /* ignore */ }
    return defaultZhejiangSchedule();
  }

  function pushToNative(nextSchedule, progressObj = null) {
    const native = window.MyClassNative;
    if (!native) return;
    try {
      if (nextSchedule && typeof native.saveSchedule === 'function') {
        native.saveSchedule(JSON.stringify(nextSchedule));
      }
    } catch { /* ignore */ }
    try {
      if (typeof native.syncClassProgressContext === 'function') {
        const token = ctx.getToken?.() || '';
        const apiBase = ctx.getApiBase?.() || '';
        const progJson = progressObj ? JSON.stringify(progressObj) : '';
        native.syncClassProgressContext(token, apiBase, progJson);
      }
    } catch { /* ignore */ }
  }

  async function apiFetch(path, options = {}) {
    const token = ctx.getToken?.();
    const apiBase = ctx.getApiBase?.();
    if (!token || !apiBase) return null;
    const headers = { Authorization: `Bearer ${token}`, ...(options.headers || {}) };
    if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${apiBase}${path}`, { ...options, headers, cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  let syncPromise = null;
  async function syncFromServer() {
    const token = ctx.getToken?.();
    if (!token) {
      updateSettingsCardSummary();
      return;
    }
    const run = (async () => {
      try {
        const [schedRes, progRes, clsRes] = await Promise.all([
          apiFetch('/schedule').catch(() => null),
          apiFetch('/schedule/class-progress').catch(() => null),
          apiFetch('/classes').catch(() => null)
        ]);
        if (Array.isArray(clsRes?.items)) classesList = clsRes.items;
        if (progRes && typeof progRes === 'object') {
          classProgress = progRes;
        }
        if (schedRes?.schedule && typeof schedRes.schedule === 'object') {
          const remote = normalizeSchedule(schedRes.schedule);
          // 若云端更新或本地尚未建课，采用云端；否则保留本地最新并同步上云
          if ((remote.updatedAt || 0) >= (schedule.updatedAt || 0) || !schedule.courses.length) {
            schedule = remote;
            try { localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(schedule)); } catch { /* ignore */ }
          }
        }
        pushToNative(schedule, classProgress);
      } catch { /* 离线时继续使用本地课表 */ }
      updateSettingsCardSummary();
      ctx.onProgressUpdated?.();
      if (overlay) renderActiveTab();
    })();
    syncPromise = run;
    return run;
  }

  /**
   * 上课连接大屏时，根据当前课表自动匹配「正在上课」或「今日下一节课」对应的授课班级。
   * 优先按 classId 精确匹配，其次按浙江高中班级名称智能对齐（如 高二(4)班 ↔ 高二2804）。
   */
  async function getRecommendedLessonClass(availableClasses = [], now = new Date()) {
    const list = Array.isArray(availableClasses) ? availableClasses : [];
    if (!list.length) return null;
    if (!schedule.courses.length && !schedule.sessionOverrides.length && ctx.getToken?.()) {
      try {
        await Promise.race([
          syncPromise || syncFromServer(),
          new Promise((resolve) => setTimeout(resolve, 1800))
        ]);
      } catch { /* ignore */ }
    }
    if (!schedule.courses.length && !schedule.sessionOverrides.length) return null;
    const { current, next } = findTodayStatus(schedule, now);
    const target = current || next;
    if (!target) return null;
    let matched = target.classId ? list.find((c) => c && c.id === target.classId) : null;
    if (!matched && target.className) {
      matched = matchClassCandidate(target.className, list);
    }
    if (!matched) return null;
    const isCurrent = Boolean(current);
    return {
      classId: matched.id,
      className: matched.name,
      hasStudents: Array.isArray(matched.students) && matched.students.length > 0,
      isCurrent,
      session: target,
      reason: `${isCurrent ? '当前课' : '下节课'} · ${target.periodLabel} ${target.start}`
    };
  }

  async function refreshClassProgressOnly() {
    try {
      const progRes = await apiFetch('/schedule/class-progress');
      if (progRes && typeof progRes === 'object') {
        classProgress = progRes;
        pushToNative(null, classProgress);
        updateSettingsCardSummary();
        ctx.onProgressUpdated?.();
      }
    } catch { /* ignore */ }
  }

  function getClassLastProgress(classId, className) {
    return lookupClassProgress(classProgress, classId, className);
  }

  async function persistSchedule(notifyMsg = '') {
    schedule.updatedAt = Date.now();
    schedule = normalizeSchedule(schedule);
    try { localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(schedule)); } catch { /* ignore */ }
    pushToNative(schedule, classProgress);
    updateSettingsCardSummary();
    if (overlay) renderActiveTab();
    if (notifyMsg) ctx.toast?.(notifyMsg);
    try {
      await apiFetch('/schedule', { method: 'PUT', body: JSON.stringify({ schedule }) });
    } catch { /* 离线时已保存在本机与原生闹钟中 */ }
  }

  function renderInlineSettingsBoard(today) {
    const board = document.getElementById('settingsScheduleBoard');
    if (!board) return;
    const hasAnyData = (schedule.courses?.length || 0) > 0 || (schedule.sessionOverrides?.length || 0) > 0;
    if (!hasAnyData) {
      board.innerHTML = '';
      return;
    }

    const todayStr = formatDateYmd(today);
    const nowHm = `${String(today.getHours()).padStart(2, '0')}:${String(today.getMinutes()).padStart(2, '0')}`;
    const todayRes = resolveDay(schedule, today);
    let focusDay = todayRes;
    let focusHeading = `今日课程（${today.getMonth() + 1}/${today.getDate()} ${WEEKDAY_NAMES[todayRes.dayOfWeek]}）`;
    if (todayRes.isHoliday && !todayRes.sessions.length) {
      focusHeading = `今日${todayRes.holidayNote}（${today.getMonth() + 1}/${today.getDate()}）`;
    }
    if (!todayRes.sessions.length && schedule.courses.length) {
      for (let d = 1; d <= 7; d += 1) {
        const cand = resolveDay(schedule, addDays(today, d));
        if (cand.sessions.length) {
          focusDay = cand;
          const dayTag = d === 1 ? '明天' : `${cand.date.getMonth() + 1}/${cand.date.getDate()} ${WEEKDAY_NAMES[cand.dayOfWeek]}`;
          const extra = cand.workdayAsDayOfWeek ? ` · 补${WEEKDAY_NAMES[cand.workdayAsDayOfWeek]}` : '';
          focusHeading = `近期排课：${dayTag}${extra}（共 ${cand.sessions.length} 节）`;
          break;
        }
      }
    } else if (todayRes.sessions.length) {
      const extra = todayRes.workdayAsDayOfWeek ? ` · 补${WEEKDAY_NAMES[todayRes.workdayAsDayOfWeek]}` : '';
      focusHeading = `今日课程（${today.getMonth() + 1}/${today.getDate()} ${WEEKDAY_NAMES[todayRes.dayOfWeek]}${extra} · 共 ${todayRes.sessions.length} 节）`;
    }

    const activeUid = focusDay.dateStr === todayStr
      ? (focusDay.sessions.find((s) => nowHm >= s.start && nowHm <= s.end)?.uid || '')
      : '';
    const nextUid = focusDay.dateStr === todayStr
      ? (focusDay.sessions.find((s) => nowHm < s.start)?.uid || '')
      : (focusDay.sessions[0]?.uid || '');

    const todayCardsHtml = focusDay.sessions.length ? `
      <div>
        <div class="sched-inline-today-head">
          <span>${esc(focusHeading)}</span>
          <span style="font-weight:400;color:#64748b">点击课程可查看进度或调课</span>
        </div>
        <div class="sched-inline-today-list" style="margin-top:6px">
          ${focusDay.sessions.map((s) => {
            const isNow = s.uid === activeUid;
            const isNext = !isNow && s.uid === nextUid && focusDay.dateStr === todayStr;
            const isDone = focusDay.dateStr === todayStr && nowHm > s.end;
            const prog = lookupClassProgress(classProgress, s.classId, s.className);
            const pillHtml = isNow
              ? '<span class="sched-inline-pill is-now">上课中</span>'
              : (isNext ? '<span class="sched-inline-pill">下节</span>'
                : (s.badge === '加' ? '<span class="sched-inline-pill is-add">加课</span>'
                  : (s.badge === '调' ? '<span class="sched-inline-pill is-mod">调课</span>' : '')));
            const meta = [s.location, s.subject && s.subject !== s.className ? s.subject : ''].filter(Boolean).join(' · ');
            return `
              <button type="button" class="sched-inline-session${isNow || isNext ? ' is-highlight' : ''}${isDone ? ' is-done' : ''}" data-inline-focus-uid="${esc(s.uid)}">
                <span class="sched-inline-session-bar" style="background:${esc(s.color)}"></span>
                <div class="sched-inline-session-top">
                  <span>${esc(s.periodLabel)} · ${esc(s.start)}-${esc(s.end)}</span>
                  ${pillHtml}
                </div>
                <div class="sched-inline-session-title">${esc(s.className || s.subject || s.type)}${meta ? ` <span style="font-weight:400;font-size:11.5px;color:#94a3b8">${esc(meta)}</span>` : ''}</div>
                ${prog ? `<div class="sched-inline-session-prog">上节：${esc(formatProgressSummary(prog))}</div>` : ''}
              </button>
            `;
          }).join('')}
        </div>
      </div>
    ` : '';

    const week = resolveWeek(schedule, inlineWeekOffset, today);
    const outOfTerm = schedule.courses.length > 0 && (week.weekNumber < 1 || week.weekNumber > schedule.term.totalWeeks);
    const outBannerHtml = outOfTerm ? `
      <div class="sched-banner" style="margin-bottom:0;background:rgba(120,53,15,.42);border-color:rgba(245,158,11,.55)">
        <div class="sched-banner-main">
          <div class="sched-banner-title" style="color:#fbbf24">当前第 ${week.weekNumber} 周超出学期范围（${esc(schedule.term.startMonday)} 起 ${schedule.term.totalWeeks} 周）</div>
          <div class="sched-banner-sub">已录入的 ${schedule.courses.length} 节常规课因此未显示。</div>
        </div>
        <button type="button" class="sched-btn sched-btn-primary sched-btn-sm" id="inlineFixTermBtn">把本周设为第 1 周</button>
      </div>
    ` : '';

    const dayCount = week.visibleDayCount;
    const allPeriods = week.bellSchedule.periods;
    const usedSet = new Set();
    for (let d = 0; d < dayCount; d += 1) {
      for (const s of week.days[d].sessions) {
        for (let k = 0; k < s.span; k += 1) usedSet.add(s.startPeriod + k);
      }
    }
    const maxUsed = usedSet.size ? Math.max(...usedSet) : 0;
    const optRe = /作业|收整|时段|早读|自修|辅导|答疑|预备/;
    const visiblePeriods = allPeriods.filter((p) => {
      if (usedSet.has(p.index)) return true;
      if (p.group === 'morning_study') return false;
      if (p.group === 'evening') return p.index <= maxUsed;
      if (optRe.test(p.name)) return false;
      return true;
    });
    const periods = visiblePeriods.length ? visiblePeriods : allPeriods;

    const occupied = Array.from({ length: dayCount }, () => new Set());
    const sessionAt = Array.from({ length: dayCount }, () => new Map());
    for (let d = 0; d < dayCount; d += 1) {
      for (const s of week.days[d].sessions) {
        if (!sessionAt[d].has(s.startPeriod)) {
          sessionAt[d].set(s.startPeriod, s);
          for (let k = 1; k < s.span; k += 1) occupied[d].add(s.startPeriod + k);
        }
      }
    }

    const headCols = week.days.slice(0, dayCount).map((d) => {
      const isToday = d.dateStr === todayStr;
      const tag = d.isHoliday
        ? `休`
        : (d.workdayAsDayOfWeek ? `补${WEEKDAY_SHORT[d.workdayAsDayOfWeek]}` : `${d.date.getMonth() + 1}/${d.date.getDate()}`);
      return `<th class="${isToday ? 'is-today' : ''}${d.isHoliday ? ' is-holiday' : ''}">周${WEEKDAY_SHORT[d.dayOfWeek]}<small>${esc(tag)}</small></th>`;
    }).join('');

    const formatCompactClassHtml = (rawTitle) => {
      const t = String(rawTitle || '').trim();
      const gm = t.match(/^(高一|高二|高三|初一|初二|初三)(.+)$/);
      if (gm && dayCount >= 6) {
        return `<span class="cn-l1">${esc(gm[1])}</span><span class="cn-l2">${esc(gm[2])}</span>`;
      }
      if (gm && t.length >= 5) {
        return `<span class="cn-l1">${esc(gm[1])}</span><span class="cn-l2">${esc(gm[2])}</span>`;
      }
      return `<span class="cn-l2">${esc(t)}</span>`;
    };

    let prevGroup = '';
    const rowsHtml = periods.map((p, rowIdx) => {
      const sepClass = prevGroup && prevGroup !== p.group ? ' class="sched-group-sep"' : '';
      prevGroup = p.group;
      const cells = [];
      for (let d = 0; d < dayCount; d += 1) {
        if (occupied[d].has(p.index)) continue;
        const dayObj = week.days[d];
        const s = sessionAt[d].get(p.index);
        if (s) {
          let rowSpan = 1;
          for (let k = 1; k < s.span; k += 1) {
            if (periods[rowIdx + k] && periods[rowIdx + k].index === p.index + k) rowSpan += 1;
          }
          const diffTime = s.start !== p.start ? s.start : '';
          const subText = [diffTime, s.location].filter(Boolean).join(' ');
          cells.push(`
            <td rowspan="${rowSpan}" class="sched-inline-slot${dayObj.dateStr === todayStr ? ' is-today' : ''}">
              <div class="sched-inline-card" style="background:${esc(s.color)}2e;border-color:${esc(s.color)}66" data-inline-uid="${esc(s.uid)}" data-inline-day="${d}">
                <span class="sched-inline-card-bar" style="background:${esc(s.color)}"></span>
                ${s.badge ? `<span class="sched-badge${s.badge === '加' ? ' sched-badge-add' : (s.badge === '调' ? ' sched-badge-mod' : '')}">${esc(s.badge)}</span>` : ''}
                <div class="sched-inline-card-name">${formatCompactClassHtml(s.className || s.subject || s.type)}</div>
                ${subText ? `<div class="sched-inline-card-sub" style="${diffTime ? `color:${esc(s.color)};font-weight:700` : ''}">${esc(subText)}</div>` : ''}
              </div>
            </td>
          `);
        } else {
          cells.push(`<td class="sched-inline-slot${dayObj.dateStr === todayStr ? ' is-today' : ''}" data-inline-empty-date="${esc(dayObj.dateStr)}" data-inline-empty-dow="${dayObj.dayOfWeek}" data-inline-empty-period="${p.index}"></td>`);
        }
      }
      const shortName = p.name.startsWith('时段')
        ? `时${p.name.slice(2, 4)}`
        : p.name.replace(/^第/, '').replace(/节$/, '').slice(0, 3);
      return `<tr${sepClass} data-p-start="${esc(p.start)}" data-p-end="${esc(p.end)}"><td class="sched-inline-time"><b>${esc(shortName)}</b><span>${esc(p.start)}</span></td>${cells.join('')}</tr>`;
    }).join('');

    const startD = week.weekStartMonday;
    const endD = addDays(startD, dayCount - 1);
    const weekTitle = week.weekNumber <= 0
      ? `未开学`
      : `第${week.weekNumber}周${inlineWeekOffset === 0 ? '·本周' : ''}`;
    const inlineHasToday = week.days.slice(0, dayCount).some((d) => d.dateStr === todayStr);

    board.innerHTML = `
      ${outBannerHtml}
      ${todayCardsHtml}
      <div>
        <div class="sched-inline-weekbar">
          <div class="sched-weeknav">
            <button type="button" class="sched-btn sched-btn-sm" id="inlinePrevWeek" aria-label="上周">‹</button>
            <button type="button" class="sched-btn sched-btn-sm" id="inlineThisWeek">${esc(weekTitle)} ${startD.getMonth() + 1}/${startD.getDate()}-${endD.getMonth() + 1}/${endD.getDate()}</button>
            <button type="button" class="sched-btn sched-btn-sm" id="inlineNextWeek" aria-label="下周">›</button>
          </div>
          <button type="button" class="sched-btn sched-btn-sm" id="inlineToggleGrid">${inlineGridExpanded ? '收起' : '展开周表'}</button>
        </div>
        ${inlineGridExpanded ? `
          <div class="sched-inline-grid-wrap" style="margin-top:6px">
            <div class="sched-grid-stage" data-has-today="${inlineHasToday ? '1' : '0'}">
              <table class="sched-inline-grid">
                <thead><tr><th class="sched-inline-time">节</th>${headCols}</tr></thead>
                <tbody>${rowsHtml}</tbody>
              </table>
              <div class="sched-now-line" hidden><span class="sched-now-badge"></span><span class="sched-now-dot" hidden></span></div>
            </div>
          </div>
        ` : ''}
      </div>
    `;
    ensureNowLineTicker();
    requestAnimationFrame(() => updateAllNowLines());

    board.querySelector('#inlineFixTermBtn')?.addEventListener('click', () => {
      const thisMon = formatDateYmd(getMondayOf(new Date()));
      schedule.term = {
        ...schedule.term,
        startMonday: thisMon,
        name: `${new Date().getFullYear()}学年学期`
      };
      inlineWeekOffset = 0;
      weekOffset = 0;
      persistSchedule(`已将本周（${thisMon}）设为第 1 周，课表已立即显示！`);
    });
    board.querySelector('#inlinePrevWeek')?.addEventListener('click', () => { inlineWeekOffset -= 1; renderInlineSettingsBoard(new Date()); });
    board.querySelector('#inlineNextWeek')?.addEventListener('click', () => { inlineWeekOffset += 1; renderInlineSettingsBoard(new Date()); });
    board.querySelector('#inlineThisWeek')?.addEventListener('click', () => { inlineWeekOffset = 0; renderInlineSettingsBoard(new Date()); });
    board.querySelector('#inlineToggleGrid')?.addEventListener('click', () => { inlineGridExpanded = !inlineGridExpanded; renderInlineSettingsBoard(new Date()); });

    board.querySelectorAll('[data-inline-focus-uid]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const s = focusDay.sessions.find((it) => it.uid === btn.dataset.inlineFocusUid);
        if (s) { ensureStyles(); openSessionActionModal(s); }
      });
    });
    board.querySelectorAll('[data-inline-uid]').forEach((card) => {
      card.addEventListener('click', (e) => {
        e.stopPropagation();
        const dIdx = Number(card.dataset.inlineDay);
        const s = week.days[dIdx]?.sessions.find((it) => it.uid === card.dataset.inlineUid);
        if (s) { ensureStyles(); openSessionActionModal(s); }
      });
    });
    board.querySelectorAll('[data-inline-empty-period]').forEach((td) => {
      td.addEventListener('click', () => {
        ensureStyles();
        openCourseEditorModal({
          mode: 'regular',
          dateStr: td.dataset.inlineEmptyDate,
          dayOfWeek: Number(td.dataset.inlineEmptyDow) || 1,
          startPeriod: Number(td.dataset.inlineEmptyPeriod) || 1
        });
      });
    });
  }

  function updateSettingsCardSummary() {
    ensureStyles();
    const summaryEl = document.getElementById('settingsScheduleSummary');
    const nextEl = document.getElementById('settingsScheduleNext');
    const remBtn = document.getElementById('settingsOpenScheduleReminder');
    if (remBtn) {
      if (isAndroidApp()) remBtn.textContent = '提醒与桌面小工具';
      else if (isIosDevice()) remBtn.textContent = '苹果日历提醒 (.ics)';
      else remBtn.textContent = '日历导出与提醒';
    }
    if (!summaryEl) return;
    const today = new Date();
    const weekNo = weekNumberFor(schedule.term, today);
    const bell = activeBellOf(schedule);
    const weekText = weekNo > 0 ? `第 ${weekNo} 周` : '未开学';
    const tailText = isAndroidApp()
      ? (schedule.reminder.enabled ? `提醒开（提前 ${schedule.reminder.leadMinutes} 分钟）` : '提醒已关闭')
      : (isIosDevice() ? '支持导入苹果日历' : '云端同步');
    summaryEl.textContent = `${weekText} · ${bell.name} · ${tailText}`;

    if (nextEl) {
      const { day, current, next } = findTodayStatus(schedule, today);
      const target = current || next;
      if (day.isHoliday && !day.sessions.length) {
        nextEl.textContent = `今日${day.holidayNote}，共 0 节课`;
      } else if (target) {
        const prog = lookupClassProgress(classProgress, target.classId, target.className);
        const progStr = prog ? ` · 上节：${formatProgressSummary(prog)}` : '';
        const prefix = current ? '正在上课' : '下节课';
        nextEl.textContent = `${prefix}：${target.className || target.subject}（${target.periodLabel} ${target.start}${target.location ? ` · ${target.location}` : ''}）${progStr}`;
      } else if (day.sessions.length) {
        nextEl.textContent = `今日 ${day.sessions.length} 节课已全部结束`;
      } else if (schedule.courses.length && (weekNo < 1 || weekNo > schedule.term.totalWeeks)) {
        nextEl.textContent = `⚠️ 当前第 ${weekNo} 周已超出学期范围（${schedule.term.startMonday} 起 ${schedule.term.totalWeeks} 周），点此修正起始周即可显示 ${schedule.courses.length} 节课`;
      } else if (schedule.courses.length) {
        nextEl.textContent = `今日暂无排课（已录入 ${schedule.courses.length} 节常规课）`;
      } else if (isIosDevice()) {
        nextEl.textContent = '设置课表、错峰作息与放假调休，查看上节课课件进度；支持一键导入 iPhone/iPad 系统「日历」实现锁屏提醒与桌面小组件。';
      } else if (!isAndroidApp()) {
        nextEl.textContent = '设置课表、错峰作息与放假调休，查看上节课课件进度；支持导出 .ics 系统日历并云端同步到手机。';
      } else {
        nextEl.textContent = '今日暂无排课（点击「打开上课日历」或「AI 导入课表」快速建课）';
      }
    }
    renderInlineSettingsBoard(today);
  }

  function getNativePermStatus() {
    try {
      const raw = window.MyClassNative?.getReminderPermissionStatus?.();
      if (raw) return JSON.parse(raw);
    } catch { /* ignore */ }
    return null;
  }

  function open(initialTab = 'week') {
    ensureStyles();
    activeTab = initialTab || 'week';
    weekOffset = 0;
    if (overlay) {
      renderActiveTab();
      return;
    }
    overlay = document.createElement('div');
    overlay.className = 'sched-overlay';
    overlay.id = 'scheduleManagerModal';
    const remTabLabel = isAndroidApp()
      ? '提醒与桌面小工具'
      : (isIosDevice() ? '苹果日历与提醒' : '日历导出与提醒');
    overlay.innerHTML = `
      <div class="sched-modal" role="dialog" aria-modal="true" aria-label="上课日历与提醒">
        <div class="sched-head">
          <h2>上课日历与提醒<span class="sched-head-sub" id="schedHeadSub"></span></h2>
          <button type="button" class="sched-close" id="schedCloseBtn" aria-label="关闭">×</button>
        </div>
        <div class="sched-tabs" id="schedTabsBar" role="tablist">
          <button type="button" class="sched-tab" data-tab="week">本周课表</button>
          <button type="button" class="sched-tab" data-tab="ai">AI 提示词与导入</button>
          <button type="button" class="sched-tab" data-tab="overrides">调课 / 加课 / 放假</button>
          <button type="button" class="sched-tab" data-tab="bells">作息表与学期</button>
          <button type="button" class="sched-tab" data-tab="reminder">${remTabLabel}</button>
        </div>
        <div class="sched-body" id="schedBody"></div>
      </div>
    `;
    document.body.appendChild(overlay);

    overlay.querySelector('#schedCloseBtn').addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    overlay.querySelector('#schedTabsBar').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-tab]');
      if (!btn) return;
      activeTab = btn.dataset.tab;
      renderActiveTab();
    });

    renderActiveTab();
    syncFromServer();
  }

  function close() {
    if (!overlay) return;
    overlay.remove();
    overlay = null;
  }

  function renderActiveTab() {
    if (!overlay) return;
    const bell = activeBellOf(schedule);
    const weekNo = weekNumberFor(schedule.term, new Date());
    const sub = overlay.querySelector('#schedHeadSub');
    if (sub) {
      sub.textContent = `${schedule.term.name} · ${weekNo > 0 ? `当前第 ${weekNo} 周` : '尚未开学'} · ${bell.name}`;
    }
    overlay.querySelectorAll('#schedTabsBar .sched-tab').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.tab === activeTab);
    });
    const body = overlay.querySelector('#schedBody');
    if (activeTab === 'week') renderWeekTab(body);
    else if (activeTab === 'ai') renderAiImportTab(body);
    else if (activeTab === 'overrides') renderOverridesTab(body);
    else if (activeTab === 'bells') renderBellsTab(body);
    else renderReminderTab(body);
  }

  // ------------------------------------------------------------ Tab 1: 本周课表
  function renderWeekTab(body) {
    const today = new Date();
    const todayStr = formatDateYmd(today);
    const week = resolveWeek(schedule, weekOffset, today);
    const { day: todayDay, current, next } = findTodayStatus(schedule, today);
    const focusSession = current || next;
    let bannerTitle = '今日暂无待上课程';
    let bannerSub = todayDay.isHoliday ? `今日已标记：${todayDay.holidayNote}` : '点击课表空白格即可快速添加常规课或临时加课';
    if (focusSession) {
      const prog = lookupClassProgress(classProgress, focusSession.classId, focusSession.className);
      bannerTitle = `${current ? '正在上课' : '下一节课'}：${focusSession.className || focusSession.subject}（${focusSession.periodLabel}${focusSession.span > 1 ? `等${focusSession.span}节` : ''} ${focusSession.start}-${focusSession.end}）`;
      bannerSub = [
        focusSession.subject && focusSession.subject !== focusSession.className ? focusSession.subject : '',
        focusSession.location ? `地点：${focusSession.location}` : '',
        prog ? `上节进度：${formatProgressSummary(prog)}` : '上节进度：暂无记录'
      ].filter(Boolean).join(' · ');
    }

    const startD = week.weekStartMonday;
    const endD = addDays(startD, week.visibleDayCount - 1);
    const weekTitle = week.weekNumber <= 0
      ? `未开学（第 ${week.weekNumber} 周）`
      : `第 ${week.weekNumber} 周${weekOffset === 0 ? '（本周）' : ''}`;

    const periods = week.bellSchedule.periods;
    const dayCount = week.visibleDayCount;
    const occupied = Array.from({ length: dayCount }, () => new Set());
    const sessionAt = Array.from({ length: dayCount }, () => new Map());
    for (let d = 0; d < dayCount; d++) {
      for (const s of week.days[d].sessions) {
        if (!sessionAt[d].has(s.startPeriod)) {
          sessionAt[d].set(s.startPeriod, s);
          for (let k = 1; k < s.span; k++) occupied[d].add(s.startPeriod + k);
        }
      }
    }

    const headCols = week.days.slice(0, dayCount).map((d) => {
      const isToday = d.dateStr === todayStr;
      const tag = d.isHoliday
        ? `休·${d.holidayNote.slice(0, 3)}`
        : (d.workdayAsDayOfWeek ? `补周${WEEKDAY_SHORT[d.workdayAsDayOfWeek]}` : `${d.date.getMonth() + 1}/${d.date.getDate()}`);
      return `<th class="${isToday ? 'is-today' : ''}${d.isHoliday ? ' is-holiday' : ''}">周${WEEKDAY_SHORT[d.dayOfWeek]}<small>${esc(tag)}</small></th>`;
    }).join('');

    let prevGroup = '';
    const rowsHtml = periods.map((p, rowIdx) => {
      const sepClass = prevGroup && prevGroup !== p.group ? ' class="sched-group-sep"' : '';
      prevGroup = p.group;
      const cells = [];
      for (let d = 0; d < dayCount; d++) {
        if (occupied[d].has(p.index)) continue;
        const dayObj = week.days[d];
        const s = sessionAt[d].get(p.index);
        if (s) {
          let rowSpan = 1;
          for (let k = 1; k < s.span; k++) {
            if (periods[rowIdx + k] && periods[rowIdx + k].index === p.index + k) rowSpan++;
          }
          const badgeCls = s.badge === '加' ? 'sched-badge sched-badge-add' : (s.badge === '调' ? 'sched-badge sched-badge-mod' : 'sched-badge');
          const diffTime = s.start !== p.start ? s.start : '';
          const subText = [diffTime, s.location, s.subject && s.subject !== s.className ? s.subject : ''].filter(Boolean).join('·');
          cells.push(`
            <td rowspan="${rowSpan}" class="sched-slot${dayObj.dateStr === todayStr ? ' is-today' : ''}">
              <div class="sched-course-card" style="background:${esc(s.color)}" data-session-uid="${esc(s.uid)}" data-day-idx="${d}" title="${esc(`${s.start}-${s.end} ${s.bellName || ''}`)}">
                ${s.badge ? `<span class="${badgeCls}">${esc(s.badge)}</span>` : ''}
                <div class="sched-course-title">${esc(s.className || s.subject || s.type)}</div>
                ${subText ? `<div class="sched-course-sub">${esc(subText)}</div>` : ''}
              </div>
            </td>
          `);
        } else {
          cells.push(`<td class="sched-slot${dayObj.dateStr === todayStr ? ' is-today' : ''}" data-empty-date="${esc(dayObj.dateStr)}" data-empty-dow="${dayObj.dayOfWeek}" data-empty-period="${p.index}"></td>`);
        }
      }
      return `<tr${sepClass} data-p-start="${esc(p.start)}" data-p-end="${esc(p.end)}">
        <td class="sched-time-cell"><span class="sched-time-name">${esc(p.name)}</span><span class="sched-time-hm">${esc(p.start)}</span></td>
        ${cells.join('')}
      </tr>`;
    }).join('');

    const outOfTerm = schedule.courses.length > 0 && (week.weekNumber < 1 || week.weekNumber > schedule.term.totalWeeks);
    const outOfTermBanner = outOfTerm ? `
      <div class="sched-banner" style="background:rgba(120,53,15,.42);border-color:rgba(245,158,11,.55)">
        <div class="sched-banner-main">
          <div class="sched-banner-title" style="color:#fbbf24">当前查看的第 ${week.weekNumber} 周不在学期范围内，已录入的 ${schedule.courses.length} 节常规课未显示</div>
          <div class="sched-banner-sub">当前学期设置为 ${esc(schedule.term.startMonday)} 起共 ${schedule.term.totalWeeks} 周（常见原因：AI 按作息表上的历史日期填了旧学期）。</div>
        </div>
        <div class="sched-row">
          <button type="button" class="sched-btn sched-btn-primary sched-btn-sm" id="schedFixTermNowBtn">把本周设为第 1 周（立即显示）</button>
          <button type="button" class="sched-btn sched-btn-sm" id="schedGoBellsBtn">修改学期起始周</button>
        </div>
      </div>
    ` : '';

    body.innerHTML = `
      <div class="sched-banner">
        <div class="sched-banner-main">
          <div class="sched-banner-title">${esc(bannerTitle)}</div>
          <div class="sched-banner-sub">${esc(bannerSub)}</div>
        </div>
        <button type="button" class="sched-btn sched-btn-sm" id="schedRefreshProgBtn">刷新进度</button>
      </div>
      ${outOfTermBanner}
      <div class="sched-weekbar">
        <div class="sched-weeknav">
          <button type="button" class="sched-btn sched-btn-sm" id="schedPrevWeek">‹ 上周</button>
          <button type="button" class="sched-btn sched-btn-sm" id="schedThisWeek">${esc(weekTitle)}（${startD.getMonth() + 1}/${startD.getDate()}-${endD.getMonth() + 1}/${endD.getDate()}）</button>
          <button type="button" class="sched-btn sched-btn-sm" id="schedNextWeek">下周 ›</button>
        </div>
        <div class="sched-row">
          <button type="button" class="sched-btn sched-btn-sm" id="schedOpenAiBtn">AI 导入课表</button>
          <button type="button" class="sched-btn sched-btn-primary sched-btn-sm" id="schedQuickAddCourse">+ 常规课</button>
          <button type="button" class="sched-btn sched-btn-sm" id="schedQuickTempAdd">+ 临时加课</button>
        </div>
      </div>
      <div class="sched-grid-wrap">
        <div class="sched-grid-stage" data-has-today="${week.days.slice(0, dayCount).some((d) => d.dateStr === todayStr) ? '1' : '0'}" style="min-width:460px">
          <table class="sched-grid">
            <thead><tr><th style="width:56px">节次</th>${headCols}</tr></thead>
            <tbody>${rowsHtml}</tbody>
          </table>
          <div class="sched-now-line" hidden><span class="sched-now-badge"></span><span class="sched-now-dot" hidden></span></div>
        </div>
      </div>
      <p style="margin:8px 2px 0;font-size:12px;color:#94a3b8">提示：点击空白格可快速加课；点击课程可查看上节课件进度、一键调课到其他日期、本次停课或编辑常规课。</p>
    `;
    ensureNowLineTicker();
    requestAnimationFrame(() => updateAllNowLines());

    body.querySelector('#schedPrevWeek').addEventListener('click', () => { weekOffset -= 1; renderActiveTab(); });
    body.querySelector('#schedNextWeek').addEventListener('click', () => { weekOffset += 1; renderActiveTab(); });
    body.querySelector('#schedThisWeek').addEventListener('click', () => { weekOffset = 0; renderActiveTab(); });
    body.querySelector('#schedRefreshProgBtn').addEventListener('click', async () => {
      await refreshClassProgressOnly();
      renderActiveTab();
      ctx.toast?.('已同步各班最新课件页码进度');
    });
    body.querySelector('#schedOpenAiBtn').addEventListener('click', () => { activeTab = 'ai'; renderActiveTab(); });
    body.querySelector('#schedFixTermNowBtn')?.addEventListener('click', () => {
      const thisMon = formatDateYmd(getMondayOf(new Date()));
      schedule.term = {
        ...schedule.term,
        startMonday: thisMon,
        name: `${new Date().getFullYear()}学年学期`
      };
      weekOffset = 0;
      persistSchedule(`已将本周（${thisMon}）设为第 1 周，课表已立即显示！`);
    });
    body.querySelector('#schedGoBellsBtn')?.addEventListener('click', () => { activeTab = 'bells'; renderActiveTab(); });
    body.querySelector('#schedQuickAddCourse').addEventListener('click', () => openCourseEditorModal({ mode: 'regular', dayOfWeek: 1, startPeriod: 2 }));
    body.querySelector('#schedQuickTempAdd').addEventListener('click', () => openCourseEditorModal({ mode: 'temp', dateStr: todayStr, startPeriod: 2 }));

    body.querySelectorAll('[data-empty-period]').forEach((td) => {
      td.addEventListener('click', () => {
        openCourseEditorModal({
          mode: 'regular',
          dateStr: td.dataset.emptyDate,
          dayOfWeek: Number(td.dataset.emptyDow) || 1,
          startPeriod: Number(td.dataset.emptyPeriod) || 1
        });
      });
    });

    body.querySelectorAll('.sched-course-card').forEach((card) => {
      card.addEventListener('click', (e) => {
        e.stopPropagation();
        const dIdx = Number(card.dataset.dayIdx);
        const sUid = card.dataset.sessionUid;
        const session = week.days[dIdx]?.sessions.find((it) => it.uid === sUid);
        if (session) openSessionActionModal(session);
      });
    });
  }

  // ------------------------------------------------------------ 课程添加/编辑子弹窗
  function openCourseEditorModal({ mode = 'regular', existingCourse = null, dateStr = formatDateYmd(new Date()), dayOfWeek = 1, startPeriod = 2 } = {}) {
    const bell = activeBellOf(schedule);
    const isEdit = Boolean(existingCourse);
    let curMode = isEdit ? 'regular' : mode;
    let selectedColor = existingCourse?.color || COURSE_COLORS[schedule.courses.length % COURSE_COLORS.length];

    const shade = document.createElement('div');
    shade.className = 'sched-submodal-shade';

    const classOptions = classesList.map((c) => `<option value="${esc(c.id)}" data-name="${esc(c.name)}">${esc(c.name)}</option>`).join('');
    const periodOptions = bell.periods.map((p) => `<option value="${p.index}">${esc(p.name)}（${p.start}-${p.end}）</option>`).join('');
    const typeOptions = COURSE_TYPES.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join('');

    shade.innerHTML = `
      <div class="sched-submodal">
        <h3>${isEdit ? '编辑常规课程' : '添加课程 / 临时加课'}</h3>
        ${isEdit ? '' : `
          <div class="sched-pill-group" id="ceModeGroup" style="margin-bottom:12px">
            <button type="button" class="sched-pill${curMode === 'regular' ? ' is-active' : ''}" data-m="regular">每周常规课</button>
            <button type="button" class="sched-pill${curMode === 'temp' ? ' is-active' : ''}" data-m="temp">仅该日临时加课 / 活动</button>
          </div>
        `}
        <div class="sched-form-grid">
          ${classesList.length ? `
            <label class="sched-field">
              <span>快速关联 MyClass 班级（用于提醒上节进度）</span>
              <select id="ceClassPick"><option value="">-- 手动填写或不关联 --</option>${classOptions}</select>
            </label>
          ` : ''}
          <label class="sched-field">
            <span>班级名称 *</span>
            <input type="text" id="ceClassName" placeholder="如：高三通选1 / 高二(3)班" value="${esc(existingCourse?.className || '')}">
          </label>
          <label class="sched-field">
            <span>学科 / 事项名称</span>
            <input type="text" id="ceSubject" placeholder="如：通用技术 / 数学 / 晚自修坐班" value="${esc(existingCourse?.subject || '')}">
          </label>
          <label class="sched-field">
            <span>课程类型</span>
            <select id="ceType">${typeOptions}</select>
          </label>
          <label class="sched-field">
            <span>上课地点 / 教室</span>
            <input type="text" id="ceLocation" placeholder="如：实验室2 / 1号楼302" value="${esc(existingCourse?.location || '')}">
          </label>
          <label class="sched-field" id="ceDowField">
            <span>星期</span>
            <select id="ceDow">${[1, 2, 3, 4, 5, 6, 7].map((d) => `<option value="${d}">${WEEKDAY_NAMES[d]}</option>`).join('')}</select>
          </label>
          <label class="sched-field" id="ceDateField" hidden>
            <span>加课日期</span>
            <input type="date" id="ceDate" value="${esc(dateStr)}">
          </label>
          <label class="sched-field">
            <span>起始节次</span>
            <select id="ceStartPeriod">${periodOptions}</select>
          </label>
          <label class="sched-field">
            <span>连堂节数</span>
            <select id="ceSpan">${[1, 2, 3, 4].map((n) => `<option value="${n}">${n === 1 ? '1 节（单节）' : `${n} 节连堂`}</option>`).join('')}</select>
          </label>
          <label class="sched-field" id="ceWeekTypeField">
            <span>单双周</span>
            <select id="ceWeekType">
              <option value="all">每周都上</option>
              <option value="odd">仅单周</option>
              <option value="even">仅双周</option>
            </select>
          </label>
          <label class="sched-field" id="ceStartWeekField">
            <span>起始周</span>
            <input type="number" id="ceStartWeek" min="1" max="36" value="${existingCourse?.startWeek || 1}">
          </label>
          <label class="sched-field" id="ceEndWeekField">
            <span>结束周</span>
            <input type="number" id="ceEndWeek" min="1" max="36" value="${existingCourse?.endWeek || schedule.term.totalWeeks}">
          </label>
          <label class="sched-field">
            <span>作息表（错峰/周末可单独指定）</span>
            <select id="ceBellId">
              <option value="">自动（按年级错峰与星期规则）</option>
              ${schedule.bellSchedules.map((b) => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('')}
            </select>
          </label>
        </div>
        <label class="sched-field" style="margin-top:10px">
          <span>课前备注（提醒时会一同显示）</span>
          <input type="text" id="ceNote" placeholder="如：带实验器材 / 讲12月月考卷" value="${esc(existingCourse?.note || '')}">
        </label>
        <div class="sched-field" style="margin-top:10px">
          <span id="ceColorLabel">色块颜色</span>
          <div class="sched-color-row" id="ceColors">
            ${COURSE_COLORS.map((col) => `<button type="button" class="sched-color-dot${col === selectedColor ? ' is-active' : ''}" data-col="${col}" style="background:${col}" aria-label="${col}"></button>`).join('')}
          </div>
        </div>
        <label class="sched-check-row" style="margin-top:8px">
          <span>本课程开启课前通知提醒</span>
          <input type="checkbox" id="ceRemind" ${existingCourse?.remindEnabled !== false ? 'checked' : ''}>
        </label>
        <div class="sched-submodal-actions">
          ${isEdit ? '<button type="button" class="sched-btn sched-btn-danger" id="ceDeleteBtn" style="margin-right:auto">删除常规课</button>' : ''}
          <button type="button" class="sched-btn" id="ceCancelBtn">取消</button>
          <button type="button" class="sched-btn sched-btn-primary" id="ceSaveBtn">保存</button>
        </div>
      </div>
    `;
    document.body.appendChild(shade);

    const $m = (s) => shade.querySelector(s);
    $m('#ceType').value = existingCourse?.type || (curMode === 'temp' ? '加课' : '正课');
    $m('#ceDow').value = String(existingCourse?.dayOfWeek || dayOfWeek);
    $m('#ceStartPeriod').value = String(existingCourse?.startPeriod || startPeriod);
    $m('#ceSpan').value = String(existingCourse?.span || 1);
    $m('#ceWeekType').value = existingCourse?.weekType || 'all';
    $m('#ceBellId').value = existingCourse?.bellId || '';
    if ($m('#ceClassPick') && existingCourse?.classId) {
      $m('#ceClassPick').value = existingCourse.classId;
    }

    const syncModeFields = () => {
      const isTemp = curMode === 'temp';
      $m('#ceDowField').hidden = isTemp;
      $m('#ceDateField').hidden = !isTemp;
      $m('#ceWeekTypeField').hidden = isTemp;
      $m('#ceStartWeekField').hidden = isTemp;
      $m('#ceEndWeekField').hidden = isTemp;
    };
    syncModeFields();

    $m('#ceModeGroup')?.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-m]');
      if (!b) return;
      curMode = b.dataset.m;
      $m('#ceModeGroup').querySelectorAll('button').forEach((x) => x.classList.toggle('is-active', x === b));
      syncModeFields();
    });

    let userManuallyPickedColor = false;
    const applySelectedColor = (col, autoHint = false) => {
      if (!col) return;
      selectedColor = col;
      $m('#ceColors').querySelectorAll('button').forEach((x) => {
        x.classList.toggle('is-active', x.dataset.col.toLowerCase() === col.toLowerCase());
      });
      const lbl = $m('#ceColorLabel');
      if (lbl) lbl.textContent = autoHint ? '色块颜色（已自动沿用该班上次颜色）' : '色块颜色';
    };

    const tryAutoColorForClass = (classId, className, force = false) => {
      if (!force && userManuallyPickedColor) return;
      const lastCol = findLastColorForClass(classId, className);
      if (lastCol) applySelectedColor(lastCol, true);
    };

    $m('#ceClassPick')?.addEventListener('change', (e) => {
      const opt = e.target.selectedOptions?.[0];
      if (opt && opt.value) {
        const pickedName = opt.dataset.name || opt.textContent;
        $m('#ceClassName').value = pickedName;
        userManuallyPickedColor = false;
        tryAutoColorForClass(opt.value, pickedName, true);
      }
    });

    $m('#ceClassName')?.addEventListener('input', (e) => {
      const val = e.target.value.trim();
      if (val) {
        const matched = matchClassCandidate(val, classesList);
        tryAutoColorForClass(matched?.id || '', val, false);
      }
    });

    $m('#ceColors').addEventListener('click', (e) => {
      const dot = e.target.closest('button[data-col]');
      if (!dot) return;
      userManuallyPickedColor = true;
      applySelectedColor(dot.dataset.col, false);
    });

    const closeSub = () => shade.remove();
    $m('#ceCancelBtn').addEventListener('click', closeSub);
    shade.addEventListener('click', (e) => { if (e.target === shade) closeSub(); });

    $m('#ceDeleteBtn')?.addEventListener('click', () => {
      schedule.courses = schedule.courses.filter((c) => c.id !== existingCourse.id);
      closeSub();
      persistSchedule('已删除常规课程');
    });

    $m('#ceSaveBtn').addEventListener('click', () => {
      const className = $m('#ceClassName').value.trim();
      const subject = $m('#ceSubject').value.trim();
      if (!className && !subject) {
        ctx.toast?.('请至少填写班级名称或学科/事项名称', { warn: true });
        return;
      }
      const pickedClassId = $m('#ceClassPick')?.value || (existingCourse?.className === className ? (existingCourse?.classId || '') : '');
      const matchedCls = !pickedClassId ? matchClassCandidate(className, classesList) : null;
      const finalClassId = pickedClassId || matchedCls?.id || '';
      const chosenBellId = $m('#ceBellId')?.value || '';
      rememberClassColor(finalClassId, className, selectedColor);

      if (curMode === 'temp') {
        const dt = $m('#ceDate').value;
        if (!parseDateYmd(dt)) { ctx.toast?.('请选择有效日期', { warn: true }); return; }
        schedule.sessionOverrides.push({
          id: uid('add'),
          date: dt,
          action: 'add',
          targetCourseId: '',
          classId: finalClassId,
          className,
          subject,
          type: $m('#ceType').value || '加课',
          location: $m('#ceLocation').value.trim(),
          startPeriod: Number($m('#ceStartPeriod').value) || 1,
          span: Number($m('#ceSpan').value) || 1,
          bellId: chosenBellId,
          color: selectedColor,
          note: $m('#ceNote').value.trim(),
          sourceHint: '临时加课',
          remindEnabled: $m('#ceRemind').checked
        });
        closeSub();
        persistSchedule(syncSavedToast('已添加临时加课'));
      } else {
        const sw = Math.max(1, Number($m('#ceStartWeek').value) || 1);
        const ew = Math.max(sw, Number($m('#ceEndWeek').value) || schedule.term.totalWeeks);
        const payload = {
          id: existingCourse?.id || uid('course'),
          classId: finalClassId,
          className,
          subject,
          type: $m('#ceType').value || '正课',
          location: $m('#ceLocation').value.trim(),
          dayOfWeek: Number($m('#ceDow').value) || 1,
          startPeriod: Number($m('#ceStartPeriod').value) || 1,
          span: Number($m('#ceSpan').value) || 1,
          weekType: $m('#ceWeekType').value || 'all',
          startWeek: sw,
          endWeek: ew,
          bellId: chosenBellId,
          color: selectedColor,
          note: $m('#ceNote').value.trim(),
          remindEnabled: $m('#ceRemind').checked
        };
        if (isEdit) {
          schedule.courses = schedule.courses.map((c) => (c.id === existingCourse.id ? payload : c));
        } else {
          schedule.courses.push(payload);
        }
        closeSub();
        persistSchedule(isEdit ? '已更新常规课程' : '已添加常规课程');
      }
    });
  }

  // ------------------------------------------------------------ 点击课程操作卡片（含一键调课 / 停课 / 查看上节进度）
  function openSessionActionModal(session) {
    const bell = activeBellOf(schedule);
    const prog = lookupClassProgress(classProgress, session.classId, session.className);
    const progText = prog ? formatProgressSummary(prog) : '暂无该班课件播放记录';
    const shade = document.createElement('div');
    shade.className = 'sched-submodal-shade';
    shade.innerHTML = `
      <div class="sched-submodal">
        <h3>${esc(session.className || session.subject || session.type)}</h3>
        <div class="sched-card" style="margin-bottom:12px">
          <div><strong>时间：</strong>${esc(session.dateStr)} · ${esc(session.periodLabel)}${session.span > 1 ? `等${session.span}节` : ''}（${esc(session.start)}-${esc(session.end)}）</div>
          ${session.subject ? `<div><strong>学科/类型：</strong>${esc(session.subject)}（${esc(session.type)}）</div>` : ''}
          ${session.location ? `<div><strong>地点：</strong>${esc(session.location)}</div>` : ''}
          ${session.sourceHint ? `<div><strong>来源：</strong>${esc(session.sourceHint)}</div>` : ''}
          ${session.note ? `<div><strong>备注：</strong>${esc(session.note)}</div>` : ''}
          <div style="margin-top:6px;padding-top:6px;border-top:1px solid rgba(148,163,184,.16);color:#7dd3fc">
            <strong>上节课进度：</strong>${esc(progText)}
          </div>
        </div>

        <div class="sched-card" id="saReschedBox" hidden>
          <h3 style="font-size:14px">临时调课到新日期/节次</h3>
          <div class="sched-form-grid">
            <label class="sched-field">
              <span>调到哪一天</span>
              <input type="date" id="saNewDate" value="${esc(session.dateStr)}">
            </label>
            <label class="sched-field">
              <span>调到第几节</span>
              <select id="saNewPeriod">${bell.periods.map((p) => `<option value="${p.index}">${esc(p.name)}（${p.start}）</option>`).join('')}</select>
            </label>
            <label class="sched-field">
              <span>新教室（可不变）</span>
              <input type="text" id="saNewLoc" value="${esc(session.location || '')}">
            </label>
            <label class="sched-field">
              <span>调课备注</span>
              <input type="text" id="saNewNote" value="${esc(session.note || '')}" placeholder="如：与物理老师对调">
            </label>
          </div>
          <div class="sched-submodal-actions">
            <button type="button" class="sched-btn sched-btn-primary" id="saConfirmResched">确认调课</button>
          </div>
        </div>

        <div class="sched-row" style="gap:8px">
          <button type="button" class="sched-btn sched-btn-primary" id="saOpenReschedBtn">临时调课到别的时间</button>
          ${session.isTempAdd
            ? '<button type="button" class="sched-btn sched-btn-danger" id="saRemoveTempBtn">撤销本次临时加课</button>'
            : '<button type="button" class="sched-btn sched-btn-danger" id="saCancelOnceBtn">仅取消本次课（停课/被借走）</button>'}
          ${session.courseId ? '<button type="button" class="sched-btn" id="saEditRegularBtn">编辑常规课</button>' : ''}
          <button type="button" class="sched-btn" id="saCloseBtn" style="margin-left:auto">关闭</button>
        </div>
      </div>
    `;
    document.body.appendChild(shade);
    const $s = (q) => shade.querySelector(q);
    $s('#saNewPeriod').value = String(session.startPeriod);
    const closeSub = () => shade.remove();
    $s('#saCloseBtn').addEventListener('click', closeSub);
    shade.addEventListener('click', (e) => { if (e.target === shade) closeSub(); });

    $s('#saOpenReschedBtn').addEventListener('click', () => {
      $s('#saReschedBox').hidden = false;
    });

    $s('#saConfirmResched').addEventListener('click', () => {
      const targetDate = $s('#saNewDate').value;
      if (!parseDateYmd(targetDate)) { ctx.toast?.('请选择有效的调课日期', { warn: true }); return; }
      const targetPeriod = Number($s('#saNewPeriod').value) || session.startPeriod;
      const newLoc = $s('#saNewLoc').value.trim();
      const newNote = $s('#saNewNote').value.trim();

      // 1. 取消原时段
      if (session.isTempAdd && session.overrideId) {
        schedule.sessionOverrides = schedule.sessionOverrides.filter((o) => o.id !== session.overrideId);
      } else if (session.courseId) {
        schedule.sessionOverrides.push({
          id: uid('cancel'),
          date: session.dateStr,
          action: 'cancel',
          targetCourseId: session.courseId,
          className: session.className,
          subject: session.subject,
          startPeriod: session.startPeriod,
          span: session.span,
          note: `已调至 ${targetDate}`
        });
      }
      // 2. 在目标日期/节次新增调入课
      schedule.sessionOverrides.push({
        id: uid('move'),
        date: targetDate,
        action: 'add',
        targetCourseId: session.courseId || '',
        classId: session.classId || '',
        className: session.className || '',
        subject: session.subject || '',
        type: '调课',
        location: newLoc,
        startPeriod: targetPeriod,
        span: session.span || 1,
        color: session.color || '#0ea5e9',
        note: newNote,
        sourceHint: `调自 ${session.dateStr} ${session.periodLabel}`,
        remindEnabled: session.remindEnabled !== false
      });
      closeSub();
      persistSchedule(`已调课至 ${targetDate}，原时段已自动取消提醒`);
    });

    $s('#saCancelOnceBtn')?.addEventListener('click', () => {
      schedule.sessionOverrides.push({
        id: uid('cancel'),
        date: session.dateStr,
        action: 'cancel',
        targetCourseId: session.courseId,
        className: session.className,
        subject: session.subject,
        startPeriod: session.startPeriod,
        span: session.span,
        note: '单次停课/调走'
      });
      closeSub();
      persistSchedule(`已取消 ${session.dateStr} 该节课，当天不再提醒`);
    });

    $s('#saRemoveTempBtn')?.addEventListener('click', () => {
      schedule.sessionOverrides = schedule.sessionOverrides.filter((o) => o.id !== session.overrideId);
      closeSub();
      persistSchedule('已撤销本次临时加课');
    });

    $s('#saEditRegularBtn')?.addEventListener('click', () => {
      const regular = schedule.courses.find((c) => c.id === session.courseId);
      closeSub();
      if (regular) openCourseEditorModal({ existingCourse: regular });
    });
  }

  // ------------------------------------------------------------ Tab AI: 复制提示词与格式化导入
  function buildAiPreviewState(rawPayload) {
    const normalized = normalizeSchedule({
      ...schedule,
      ...rawPayload,
      reminder: rawPayload.reminder ? { ...schedule.reminder, ...rawPayload.reminder } : schedule.reminder
    });
    const rawNames = new Map(); // rawName -> existingClassId
    for (const c of normalized.courses) {
      if (c.className && !rawNames.has(c.className)) rawNames.set(c.className, c.classId || '');
    }
    for (const s of normalized.sessionOverrides) {
      if (s.className && !rawNames.has(s.className)) rawNames.set(s.className, s.classId || '');
    }
    const classRows = [...rawNames.entries()].map(([rawName, existingId]) => {
      let matched = existingId ? classesList.find((c) => c.id === existingId) : null;
      let autoMatched = false;
      if (!matched) {
        matched = matchClassCandidate(rawName, classesList);
        autoMatched = Boolean(matched);
      }
      return {
        rawName,
        matchedClassId: matched ? matched.id : '',
        autoMatched,
        renameToClass: Boolean(matched)
      };
    });
    const today = new Date();
    const todayWeek = weekNumberFor(normalized.term, today);
    const termOutOfRange = todayWeek < 1 || todayWeek > normalized.term.totalWeeks;
    const curWeek = weekNumberFor(schedule.term, today);
    const curValid = curWeek >= 1 && curWeek <= schedule.term.totalWeeks;
    const fallbackStartMonday = curValid ? schedule.term.startMonday : formatDateYmd(getMondayOf(today));
    return {
      rawPayload,
      normalized,
      classRows,
      importMode: 'replace',
      termOutOfRange,
      todayWeek,
      autoFixTermStart: termOutOfRange,
      fallbackStartMonday
    };
  }

  function renderAiImportTab(body) {
    const promptText = buildAiImportPrompt({ classesList, currentSchedule: schedule });
    const clsNamesText = classesList.length
      ? classesList.map((c) => c.name).join('、')
      : '暂无班级（可先在班级管理或从晨计导入班级，导入后提醒会自动带出该班课件进度）';

    let previewHtml = '';
    if (aiParsedPreview) {
      const p = aiParsedPreview;
      const n = p.normalized;
      const weekendBindings = [6, 7]
        .filter((d) => n.weekdayBellMap?.[String(d)])
        .map((d) => `${WEEKDAY_NAMES[d]}→${n.bellSchedules.find((b) => b.id === n.weekdayBellMap[String(d)])?.name || ''}`)
        .join('，');
      const gradeBindings = (n.gradeBellRules || [])
        .map((r) => `${r.keyword}→${n.bellSchedules.find((b) => b.id === r.bellId)?.name || ''}`)
        .join('，');
      const holCount = n.dayOverrides.filter((d) => d.type === 'holiday').length;
      const workCount = n.dayOverrides.filter((d) => d.type === 'workday_as').length;

      const classAlignRows = p.classRows.map((row, idx) => {
        const clsObj = classesList.find((c) => c.id === row.matchedClassId);
        const prog = clsObj ? lookupClassProgress(classProgress, clsObj.id, clsObj.name) : null;
        const badge = clsObj
          ? `<span class="sched-perm-badge sched-perm-ok">${row.autoMatched ? '智能对齐' : '已精确匹配'}</span>`
          : '<span class="sched-perm-badge sched-perm-warn">未关联班级</span>';
        const opts = `<option value="">-- 不关联（保留原名） --</option>`
          + classesList.map((c) => `<option value="${esc(c.id)}"${c.id === row.matchedClassId ? ' selected' : ''}>${esc(c.name)}</option>`).join('');
        return `
          <div class="sched-list-item" style="flex-wrap:wrap">
            <div style="min-width:130px;flex:1">
              <strong>课表原名：${esc(row.rawName)}</strong> ${badge}
              <small>${prog ? `已匹配到上节进度：${esc(formatProgressSummary(prog))}` : (clsObj ? `将关联至 MyClass 班级「${esc(clsObj.name)}」` : '若这是你的教学班，请在右侧手动选择对应班级')}</small>
            </div>
            <div style="min-width:170px">
              <select data-align-idx="${idx}" style="width:100%;padding:6px 8px;border-radius:8px;border:1px solid rgba(148,163,184,.25);background:#111c33;color:#f8fafc;font:inherit;font-size:12.5px">
                ${opts}
              </select>
            </div>
          </div>
        `;
      }).join('') || '<p style="color:#94a3b8;font-size:12.5px;margin:4px 0">本次配置中不含课程班级项（如仅导入了校历放假/作息表）。</p>';

      previewHtml = `
        <div class="sched-card" id="aiImportPreviewCard" style="border-color:rgba(56,189,248,.45)">
          <h3>解析预览与班级名称对齐确认</h3>
          <div style="font-size:13px;line-height:1.7;color:#cbd5e1;margin-bottom:10px">
            <div><strong>学期：</strong>${esc(n.term.name)}（第1周周一：${esc(n.term.startMonday)}，共 ${n.term.totalWeeks} 周）</div>
            <div><strong>作息表：</strong>共 ${n.bellSchedules.length} 套${gradeBindings ? ` · 错峰：${esc(gradeBindings)}` : ''}${weekendBindings ? ` · 周末：${esc(weekendBindings)}` : ''}</div>
            <div><strong>课表与校历：</strong>常规课 ${n.courses.length} 节 · 放假 ${holCount} 天 · 调休补班 ${workCount} 天 · 临时调整 ${n.sessionOverrides.length} 条</div>
          </div>
          ${p.termOutOfRange ? `
            <div style="padding:9px 11px;border-radius:10px;background:rgba(120,53,15,.42);border:1px solid rgba(245,158,11,.55);margin-bottom:10px;font-size:12.5px;color:#fde68a">
              <div style="font-weight:700;color:#fbbf24;margin-bottom:4px">⚠️ 检测到 AI 填写的学期日期（${esc(n.term.startMonday)} 起 ${n.term.totalWeeks} 周）不包含今天（今天处于第 ${p.todayWeek} 周），按原日期导入会导致本周看不到课！</div>
              <label style="display:flex;align-items:center;gap:8px;cursor:pointer;color:#fef3c7">
                <input type="checkbox" id="aiAutoFixTermChk" ${p.autoFixTermStart ? 'checked' : ''} style="width:18px;height:18px;padding:0;appearance:auto;-webkit-appearance:auto;accent-color:#f59e0b;flex:none">
                <span>自动修正开学第 1 周为 <strong>${esc(p.fallbackStartMonday)}</strong>（推荐，导入后本周课表立即显示）</span>
              </label>
            </div>
          ` : ''}
          <div style="margin-bottom:10px">
            <div style="font-size:12.5px;font-weight:600;color:#7dd3fc;margin-bottom:4px">班级名称与 MyClass / 晨计班级对齐检查（确保提醒能准确带出上节课件进度）：</div>
            ${classAlignRows}
          </div>
          <div class="sched-pill-group" id="aiModePills" style="margin-bottom:12px">
            <button type="button" class="sched-pill${p.importMode === 'replace' ? ' is-active' : ''}" data-im="replace">完整覆盖导入（推荐）</button>
            <button type="button" class="sched-pill${p.importMode === 'merge' ? ' is-active' : ''}" data-im="merge">增量合并（保留原课程，补充作息与校历）</button>
          </div>
          <div class="sched-row">
            <button type="button" class="sched-btn sched-btn-primary" id="aiConfirmImportBtn">确认导入并生效</button>
            <button type="button" class="sched-btn" id="aiCancelPreviewBtn">取消预览</button>
          </div>
        </div>
      `;
    }

    body.innerHTML = `
      <div class="sched-card">
        <h3>第一步：复制专属提示词给任意 AI（DeepSeek / 豆包 / Kimi / 千问 / Gemini）</h3>
        <p style="margin:0 0 8px;font-size:12.5px;color:#94a3b8">
          提示词已自动带入你的 MyClass 班级清单、<strong>高二/高三错峰吃饭作息</strong>、<strong>周末独立作息</strong>以及<strong>校历放假/调休补班</strong>格式要求。复制后，把你的课表截图、作息表和学校校历一起发给 AI 即可生成标准导入文本。
        </p>
        <div style="font-size:12px;color:#7dd3fc;margin-bottom:10px">已自动注入你的班级：${esc(clsNamesText)}</div>
        <div class="sched-row">
          <button type="button" class="sched-btn sched-btn-primary" id="aiCopyPromptBtn">一键复制 AI 提示词</button>
          <button type="button" class="sched-btn" id="aiTogglePromptBtn">展开查看提示词</button>
          <button type="button" class="sched-btn" id="aiExportCurBtn">导出当前课表 JSON</button>
        </div>
        <textarea id="aiPromptPreview" readonly rows="10" hidden style="margin-top:10px;width:100%;padding:8px 10px;border-radius:10px;border:1px solid rgba(148,163,184,.25);background:#0b1324;color:#cbd5e1;font-family:ui-monospace,monospace;font-size:12px;box-sizing:border-box">${esc(promptText)}</textarea>
      </div>

      <div class="sched-card">
        <h3>第二步：粘贴 AI 生成的文本并导入</h3>
        <label class="sched-field">
          <span>直接粘贴 AI 回复全文（自动识别 \`\`\`json 代码块，无需手动删多余文字）</span>
          <textarea id="aiImportInput" rows="7" placeholder="把 AI 生成的 JSON 或回复粘贴到这里...">${esc(aiImportDraftText)}</textarea>
        </label>
        <div class="sched-row" style="margin-top:10px">
          <button type="button" class="sched-btn sched-btn-primary" id="aiParseBtn">解析并预览导入</button>
          <button type="button" class="sched-btn" id="aiClearInputBtn">清空输入</button>
        </div>
      </div>

      ${previewHtml}
    `;

    body.querySelector('#aiCopyPromptBtn').addEventListener('click', async () => {
      const ok = await copyTextCompat(promptText);
      if (ok) ctx.toast?.('已复制专属 AI 提示词！直接粘贴给 AI 并附上你的课表与校历即可');
      else {
        body.querySelector('#aiPromptPreview').hidden = false;
        body.querySelector('#aiPromptPreview').select();
        ctx.toast?.('请长按下方文本框全选复制提示词', { warn: true });
      }
    });

    body.querySelector('#aiTogglePromptBtn').addEventListener('click', (e) => {
      const box = body.querySelector('#aiPromptPreview');
      box.hidden = !box.hidden;
      e.target.textContent = box.hidden ? '展开查看提示词' : '收起提示词';
    });

    body.querySelector('#aiExportCurBtn').addEventListener('click', async () => {
      const out = JSON.stringify(schedule, null, 2);
      const ok = await copyTextCompat(out);
      aiImportDraftText = out;
      body.querySelector('#aiImportInput').value = out;
      ctx.toast?.(ok ? '已复制当前课表 JSON（可发给 AI 做微调后再导入）' : '已填入下方文本框，可手动复制');
    });

    body.querySelector('#aiImportInput').addEventListener('input', (e) => {
      aiImportDraftText = e.target.value;
    });

    body.querySelector('#aiClearInputBtn').addEventListener('click', () => {
      aiImportDraftText = '';
      aiParsedPreview = null;
      renderActiveTab();
    });

    body.querySelector('#aiParseBtn').addEventListener('click', () => {
      aiImportDraftText = body.querySelector('#aiImportInput').value;
      try {
        const rawPayload = parseAiImportedText(aiImportDraftText);
        aiParsedPreview = buildAiPreviewState(rawPayload);
        renderActiveTab();
        ctx.toast?.('解析成功，请核对下方班级对齐后点击「确认导入」');
      } catch (err) {
        ctx.toast?.(err?.message || '解析失败', { warn: true, duration: 4000 });
      }
    });

    if (aiParsedPreview) {
      body.querySelectorAll('select[data-align-idx]').forEach((sel) => {
        sel.addEventListener('change', () => {
          const idx = Number(sel.dataset.alignIdx);
          const row = aiParsedPreview.classRows[idx];
          if (!row) return;
          row.matchedClassId = sel.value;
          row.autoMatched = false;
          row.renameToClass = Boolean(sel.value);
          renderActiveTab();
        });
      });

      body.querySelector('#aiAutoFixTermChk')?.addEventListener('change', (e) => {
        aiParsedPreview.autoFixTermStart = Boolean(e.target.checked);
      });

      body.querySelector('#aiModePills')?.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-im]');
        if (!b) return;
        aiParsedPreview.importMode = b.dataset.im;
        renderActiveTab();
      });

      body.querySelector('#aiCancelPreviewBtn')?.addEventListener('click', () => {
        aiParsedPreview = null;
        renderActiveTab();
      });

      body.querySelector('#aiConfirmImportBtn')?.addEventListener('click', () => {
        const { rawPayload, normalized, classRows, importMode, termOutOfRange, autoFixTermStart, fallbackStartMonday } = aiParsedPreview;
        const alignMap = new Map(classRows.map((r) => [r.rawName, r]));
        const applyAlign = (item) => {
          const row = alignMap.get(item.className);
          const nextClassId = row?.matchedClassId || item.classId || '';
          const cls = nextClassId ? classesList.find((c) => c.id === nextClassId) : null;
          const nextClassName = cls ? cls.name : item.className;
          const rememberedColor = findLastColorForClass(nextClassId, nextClassName);
          return {
            ...item,
            classId: nextClassId,
            className: nextClassName,
            color: rememberedColor || item.color
          };
        };

        const alignedCourses = normalized.courses.map(applyAlign);
        const alignedSessions = normalized.sessionOverrides.map(applyAlign);
        const effectiveTerm = (termOutOfRange && autoFixTermStart)
          ? { ...normalized.term, startMonday: fallbackStartMonday }
          : normalized.term;

        if (importMode === 'merge') {
          const mergedBells = new Map(schedule.bellSchedules.map((b) => [b.id, b]));
          if (Array.isArray(rawPayload.bellSchedules)) {
            for (const b of normalized.bellSchedules) mergedBells.set(b.id, b);
          }
          const mergedDays = new Map(schedule.dayOverrides.map((d) => [d.date, d]));
          if (Array.isArray(rawPayload.dayOverrides)) {
            for (const d of normalized.dayOverrides) mergedDays.set(d.date, d);
          }
          const mergedGradeRules = new Map((schedule.gradeBellRules || []).map((r) => [r.keyword, r]));
          if (Array.isArray(rawPayload.gradeBellRules)) {
            for (const r of normalized.gradeBellRules) mergedGradeRules.set(r.keyword, r);
          }
          schedule = normalizeSchedule({
            ...schedule,
            term: rawPayload.term ? effectiveTerm : schedule.term,
            activeBellId: rawPayload.activeBellId || schedule.activeBellId,
            weekdayBellMap: { ...(schedule.weekdayBellMap || {}), ...(rawPayload.weekdayBellMap ? normalized.weekdayBellMap : {}) },
            gradeBellRules: [...mergedGradeRules.values()],
            bellSchedules: [...mergedBells.values()],
            courses: [...schedule.courses, ...(Array.isArray(rawPayload.courses) ? alignedCourses : [])],
            dayOverrides: [...mergedDays.values()],
            sessionOverrides: [...schedule.sessionOverrides, ...(Array.isArray(rawPayload.sessionOverrides) ? alignedSessions : [])]
          });
        } else {
          schedule = normalizeSchedule({
            ...normalized,
            term: effectiveTerm,
            courses: alignedCourses,
            sessionOverrides: alignedSessions,
            reminder: rawPayload.reminder ? normalized.reminder : schedule.reminder
          });
        }
        aiParsedPreview = null;
        aiImportDraftText = '';
        activeTab = 'week';
        weekOffset = 0;
        persistSchedule(termOutOfRange && autoFixTermStart
          ? `AI 课表已导入并自动修正开学周一为 ${fallbackStartMonday}，本周课表已生效！`
          : syncSavedToast('AI 课表与校历已导入生效'));
      });
    }
  }

  // ------------------------------------------------------------ Tab 2: 调课 / 加课 / 放假（含法定节假日与补班）
  function renderOverridesTab(body) {
    const todayStr = formatDateYmd(new Date());
    const dayItems = (schedule.dayOverrides || []).map((d) => {
      const desc = d.type === 'holiday'
        ? `整天放假停课${d.note ? ` · ${d.note}` : ''}`
        : `调休补班：按${WEEKDAY_NAMES[d.asDayOfWeek] || '周一'}课表上课${d.note ? ` · ${d.note}` : ''}`;
      return `<div class="sched-list-item">
        <div><strong>${esc(d.date)}</strong><small>${esc(desc)}</small></div>
        <button type="button" class="sched-btn sched-btn-danger sched-btn-sm" data-del-day="${esc(d.date)}">撤销</button>
      </div>`;
    }).join('') || '<p style="color:#64748b;font-size:12.5px;margin:6px 0">暂无放假或调休补班记录</p>';

    const sessItems = (schedule.sessionOverrides || []).map((s) => {
      const actText = s.action === 'cancel' ? '停课/取消' : (s.sourceHint ? `调入（${s.sourceHint}）` : '临时加课');
      return `<div class="sched-list-item">
        <div>
          <strong>${esc(s.date)} · 第${s.startPeriod}节 · ${esc(s.className || s.subject || s.type)}</strong>
          <small>${esc(actText)}${s.location ? ` · ${esc(s.location)}` : ''}${s.note ? ` · ${esc(s.note)}` : ''}</small>
        </div>
        <button type="button" class="sched-btn sched-btn-danger sched-btn-sm" data-del-sess="${esc(s.id)}">撤销</button>
      </div>`;
    }).join('') || '<p style="color:#64748b;font-size:12.5px;margin:6px 0">暂无临时加课、调课或停课记录</p>';

    body.innerHTML = `
      <div class="sched-card">
        <h3>法定节假日 / 考试停课（支持批量日期段）</h3>
        <div class="sched-form-grid">
          <label class="sched-field"><span>开始日期</span><input type="date" id="ovHolStart" value="${todayStr}"></label>
          <label class="sched-field"><span>结束日期</span><input type="date" id="ovHolEnd" value="${todayStr}"></label>
          <label class="sched-field"><span>事由备注</span><input type="text" id="ovHolNote" placeholder="如：国庆放假 / 选考停课 / 运动会"></label>
        </div>
        <div class="sched-row" style="margin-top:10px">
          <button type="button" class="sched-btn sched-btn-primary sched-btn-sm" id="ovAddHolidayBtn">添加放假/停课</button>
        </div>
      </div>

      <div class="sched-card">
        <h3>调休补班（某天按星期X课表上课）</h3>
        <div class="sched-form-grid">
          <label class="sched-field"><span>补班日期（如某周六/周日）</span><input type="date" id="ovWorkDate" value="${todayStr}"></label>
          <label class="sched-field">
            <span>当天按哪天课表上课</span>
            <select id="ovWorkAs">${[1, 2, 3, 4, 5, 6, 7].map((d) => `<option value="${d}">${WEEKDAY_NAMES[d]}课表</option>`).join('')}</select>
          </label>
          <label class="sched-field"><span>备注</span><input type="text" id="ovWorkNote" placeholder="如：国庆调休补周四课"></label>
        </div>
        <div class="sched-row" style="margin-top:10px">
          <button type="button" class="sched-btn sched-btn-primary sched-btn-sm" id="ovAddWorkdayBtn">添加调休补班</button>
        </div>
      </div>

      <div class="sched-card">
        <h3>已设置的放假与调休补班</h3>
        ${dayItems}
      </div>

      <div class="sched-card">
        <h3>临时加课 / 调课 / 单次停课记录 <button type="button" class="sched-btn sched-btn-sm" id="ovQuickTempBtn">+ 临时加课</button></h3>
        ${sessItems}
      </div>
    `;

    body.querySelector('#ovAddHolidayBtn').addEventListener('click', () => {
      const s = parseDateYmd(body.querySelector('#ovHolStart').value);
      const e = parseDateYmd(body.querySelector('#ovHolEnd').value);
      if (!s || !e || e < s) { ctx.toast?.('请检查放假起止日期', { warn: true }); return; }
      const days = Math.round((e - s) / 86400000) + 1;
      if (days > 60) { ctx.toast?.('单次批量最多添加 60 天', { warn: true }); return; }
      const note = body.querySelector('#ovHolNote').value.trim() || '放假停课';
      const byDate = new Map((schedule.dayOverrides || []).map((d) => [d.date, d]));
      for (let i = 0; i < days; i++) {
        const dtStr = formatDateYmd(addDays(s, i));
        byDate.set(dtStr, { date: dtStr, type: 'holiday', asDayOfWeek: 0, note });
      }
      schedule.dayOverrides = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
      persistSchedule(`已将 ${days} 天设为放假停课，期间不发上课提醒`);
    });

    body.querySelector('#ovAddWorkdayBtn').addEventListener('click', () => {
      const dtStr = body.querySelector('#ovWorkDate').value;
      if (!parseDateYmd(dtStr)) { ctx.toast?.('请选择有效日期', { warn: true }); return; }
      const asDow = Number(body.querySelector('#ovWorkAs').value) || 1;
      const note = body.querySelector('#ovWorkNote').value.trim() || `补${WEEKDAY_NAMES[asDow]}课`;
      schedule.dayOverrides = (schedule.dayOverrides || []).filter((d) => d.date !== dtStr);
      schedule.dayOverrides.push({ date: dtStr, type: 'workday_as', asDayOfWeek: asDow, note });
      schedule.dayOverrides.sort((a, b) => a.date.localeCompare(b.date));
      persistSchedule(`已设置 ${dtStr} 按${WEEKDAY_NAMES[asDow]}课表上课`);
    });

    body.querySelector('#ovQuickTempBtn').addEventListener('click', () => openCourseEditorModal({ mode: 'temp', dateStr: todayStr, startPeriod: 2 }));

    body.querySelectorAll('[data-del-day]').forEach((btn) => {
      btn.addEventListener('click', () => {
        schedule.dayOverrides = (schedule.dayOverrides || []).filter((d) => d.date !== btn.dataset.delDay);
        persistSchedule('已撤销该日放假/调休设置');
      });
    });
    body.querySelectorAll('[data-del-sess]').forEach((btn) => {
      btn.addEventListener('click', () => {
        schedule.sessionOverrides = (schedule.sessionOverrides || []).filter((s) => s.id !== btn.dataset.delSess);
        persistSchedule('已撤销该条临时调整');
      });
    });
  }

  // ------------------------------------------------------------ Tab 3: 作息表与学期设置
  function renderBellsTab(body) {
    const bell = activeBellOf(schedule);
    const weekNo = weekNumberFor(schedule.term, new Date());
    const periodRows = bell.periods.map((p, idx) => `
      <div class="sched-bell-row" data-p-idx="${idx}">
        <span style="color:#94a3b8;font-size:12px;text-align:center">#${p.index}</span>
        <input type="text" data-pf="name" value="${esc(p.name)}" placeholder="节次名">
        <select data-pf="group">
          <option value="morning_study"${p.group === 'morning_study' ? ' selected' : ''}>早自修</option>
          <option value="morning"${p.group === 'morning' ? ' selected' : ''}>上午</option>
          <option value="afternoon"${p.group === 'afternoon' ? ' selected' : ''}>下午</option>
          <option value="evening"${p.group === 'evening' ? ' selected' : ''}>晚自修</option>
        </select>
        <input type="time" data-pf="start" value="${esc(p.start)}">
        <input type="time" data-pf="end" value="${esc(p.end)}">
        <button type="button" class="sched-btn sched-btn-danger sched-btn-sm" data-del-period="${idx}" title="删除节次">×</button>
      </div>
    `).join('');

    body.innerHTML = `
      <div class="sched-card">
        <h3>学期与起始周设置 <span style="font-size:12px;color:#38bdf8;font-weight:500">${weekNo > 0 ? `当前自动推算：第 ${weekNo} 周` : '当前尚未到开学第 1 周'}</span></h3>
        <div class="sched-form-grid">
          <label class="sched-field"><span>学期名称</span><input type="text" id="btTermName" value="${esc(schedule.term.name)}"></label>
          <label class="sched-field"><span>第 1 周周一日期</span><input type="date" id="btStartMonday" value="${esc(schedule.term.startMonday)}"></label>
          <label class="sched-field"><span>学期总周数</span><input type="number" id="btTotalWeeks" min="1" max="36" value="${schedule.term.totalWeeks}"></label>
          <label class="sched-field">
            <span>课表周末列显示</span>
            <select id="btWeekendMode">
              <option value="auto"${schedule.term.showWeekendMode === 'auto' ? ' selected' : ''}>自动（周末有课或补班时自动展开）</option>
              <option value="always5"${schedule.term.showWeekendMode === 'always5' ? ' selected' : ''}>固定周一至周五（5天）</option>
              <option value="always6"${schedule.term.showWeekendMode === 'always6' ? ' selected' : ''}>固定周一至周六（6天）</option>
              <option value="always7"${schedule.term.showWeekendMode === 'always7' ? ' selected' : ''}>固定周一至周日（7天）</option>
            </select>
          </label>
        </div>
        <div class="sched-row" style="margin-top:10px">
          <button type="button" class="sched-btn sched-btn-primary sched-btn-sm" id="btSaveTermBtn">保存学期设置</button>
        </div>
      </div>

      <div class="sched-card">
        <h3>作息表方案（支持夏令时 / 冬令时一键切换）</h3>
        <div class="sched-row" style="margin-bottom:10px">
          <select id="btBellSelect" style="flex:1;min-width:180px;padding:7px 10px;border-radius:9px;border:1px solid rgba(148,163,184,.25);background:#0b1324;color:#f8fafc">
            ${schedule.bellSchedules.map((b) => `<option value="${esc(b.id)}"${b.id === bell.id ? ' selected' : ''}>${esc(b.name)}（${b.periods.length} 节）</option>`).join('')}
          </select>
          <button type="button" class="sched-btn sched-btn-sm" id="btCloneBellBtn">另存新方案</button>
          <button type="button" class="sched-btn sched-btn-sm" id="btResetZjBellsBtn">恢复浙江高中预设</button>
        </div>
        <label class="sched-field" style="margin-bottom:8px">
          <span>当前作息方案名称</span>
          <input type="text" id="btBellName" value="${esc(bell.name)}">
        </label>
        <div id="btPeriodRows">${periodRows}</div>
        <div class="sched-row" style="margin-top:10px">
          <button type="button" class="sched-btn sched-btn-sm" id="btAddPeriodBtn">+ 添加一节</button>
          <button type="button" class="sched-btn sched-btn-primary sched-btn-sm" id="btSaveBellBtn" style="margin-left:auto">保存当前作息表</button>
        </div>
      </div>

      <div class="sched-card">
        <h3>周末 / 分星期作息绑定（解决周末与工作日作息不同）</h3>
        <p style="margin:0 0 8px;font-size:12px;color:#94a3b8">例如周六补课或周日返校晚自修与周一至周五时间不同，可在此为周六、周日单独指定作息表。</p>
        <div class="sched-form-grid">
          <label class="sched-field">
            <span>周六使用作息表</span>
            <select id="btSatBell">
              <option value="">跟随默认 / 年级作息</option>
              ${schedule.bellSchedules.map((b) => `<option value="${esc(b.id)}"${schedule.weekdayBellMap?.['6'] === b.id ? ' selected' : ''}>${esc(b.name)}</option>`).join('')}
            </select>
          </label>
          <label class="sched-field">
            <span>周日使用作息表</span>
            <select id="btSunBell">
              <option value="">跟随默认 / 年级作息</option>
              ${schedule.bellSchedules.map((b) => `<option value="${esc(b.id)}"${schedule.weekdayBellMap?.['7'] === b.id ? ' selected' : ''}>${esc(b.name)}</option>`).join('')}
            </select>
          </label>
        </div>
        <div class="sched-row" style="margin-top:10px">
          <button type="button" class="sched-btn sched-btn-primary sched-btn-sm" id="btSaveWeekendBellBtn">保存周末作息绑定</button>
        </div>
      </div>

      <div class="sched-card">
        <h3>年级 / 班级错峰作息规则（解决高二 / 高三错峰吃饭）</h3>
        <p style="margin:0 0 8px;font-size:12px;color:#94a3b8">当班级名包含关键词（如「高二」「高三」）时，工作日自动套用对应错峰作息表，无需逐节课修改。</p>
        <div class="sched-form-grid">
          <label class="sched-field"><span>年级/班级关键词</span><input type="text" id="btGradeKw" placeholder="如：高二 / 高三 / 高一"></label>
          <label class="sched-field">
            <span>对应作息表</span>
            <select id="btGradeBell">
              ${schedule.bellSchedules.map((b) => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('')}
            </select>
          </label>
        </div>
        <div class="sched-row" style="margin-top:8px">
          <button type="button" class="sched-btn sched-btn-primary sched-btn-sm" id="btAddGradeRuleBtn">+ 添加错峰规则</button>
        </div>
        <div style="margin-top:8px">
          ${(schedule.gradeBellRules || []).map((r, idx) => `
            <div class="sched-list-item">
              <div><strong>含「${esc(r.keyword)}」的班级</strong><small>工作日自动使用：${esc(schedule.bellSchedules.find((b) => b.id === r.bellId)?.name || r.bellId)}</small></div>
              <button type="button" class="sched-btn sched-btn-danger sched-btn-sm" data-del-grade-rule="${idx}">删除</button>
            </div>
          `).join('') || '<p style="color:#64748b;font-size:12px;margin:6px 0 0">暂未设置错峰规则（所有年级共用默认作息表）</p>'}
        </div>
      </div>
    `;

    body.querySelector('#btSaveTermBtn').addEventListener('click', () => {
      schedule.term = {
        name: body.querySelector('#btTermName').value.trim() || '新学期',
        startMonday: body.querySelector('#btStartMonday').value || schedule.term.startMonday,
        totalWeeks: Math.max(1, Math.min(36, Number(body.querySelector('#btTotalWeeks').value) || 22)),
        showWeekendMode: body.querySelector('#btWeekendMode').value || 'auto'
      };
      persistSchedule('已保存学期起始周设置');
    });

    body.querySelector('#btBellSelect').addEventListener('change', (e) => {
      schedule.activeBellId = e.target.value;
      persistSchedule(syncSavedToast('已切换作息方案'));
    });

    body.querySelector('#btCloneBellBtn').addEventListener('click', () => {
      const name = window.prompt('请输入新作息方案名称（如：高三晚自修加强版）：', `${bell.name}-自定义`);
      if (!name || !name.trim()) return;
      const copy = {
        id: uid('bell'),
        name: name.trim(),
        periods: bell.periods.map((p) => ({ ...p }))
      };
      schedule.bellSchedules.push(copy);
      schedule.activeBellId = copy.id;
      persistSchedule(`已创建并切换至「${copy.name}」`);
    });

    body.querySelector('#btResetZjBellsBtn').addEventListener('click', () => {
      if (!window.confirm('确定恢复为浙江高中常规夏令时/冬令时默认作息表吗？')) return;
      const presets = defaultZhejiangBells();
      schedule.bellSchedules = presets;
      schedule.activeBellId = presets[0].id;
      persistSchedule('已恢复浙江高中默认夏/冬令时作息表');
    });

    const readEditedPeriods = () => {
      const rows = [...body.querySelectorAll('#btPeriodRows .sched-bell-row')];
      return rows.map((row, idx) => ({
        index: idx + 1,
        name: row.querySelector('[data-pf="name"]').value.trim() || `第${idx + 1}节`,
        group: row.querySelector('[data-pf="group"]').value || 'morning',
        start: row.querySelector('[data-pf="start"]').value || '08:00',
        end: row.querySelector('[data-pf="end"]').value || '08:40'
      }));
    };

    body.querySelector('#btAddPeriodBtn').addEventListener('click', () => {
      const list = readEditedPeriods();
      const nextIdx = list.length + 1;
      list.push({ index: nextIdx, name: `第${nextIdx}节`, group: nextIdx >= 10 ? 'evening' : 'afternoon', start: '21:30', end: '22:10' });
      bell.periods = list;
      renderActiveTab();
    });

    body.querySelectorAll('[data-del-period]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const list = readEditedPeriods();
        if (list.length <= 1) { ctx.toast?.('至少保留 1 个节次', { warn: true }); return; }
        list.splice(Number(btn.dataset.delPeriod), 1);
        bell.periods = list.map((p, i) => ({ ...p, index: i + 1 }));
        renderActiveTab();
      });
    });

    body.querySelector('#btSaveBellBtn').addEventListener('click', () => {
      bell.name = body.querySelector('#btBellName').value.trim() || bell.name;
      bell.periods = readEditedPeriods();
      persistSchedule('作息表已保存，上课提醒时间已自动重新计算');
    });

    body.querySelector('#btSaveWeekendBellBtn').addEventListener('click', () => {
      const nextMap = { ...(schedule.weekdayBellMap || {}) };
      const satVal = body.querySelector('#btSatBell').value;
      const sunVal = body.querySelector('#btSunBell').value;
      if (satVal) nextMap['6'] = satVal; else delete nextMap['6'];
      if (sunVal) nextMap['7'] = sunVal; else delete nextMap['7'];
      schedule.weekdayBellMap = nextMap;
      persistSchedule('已保存周末独立作息绑定');
    });

    body.querySelector('#btAddGradeRuleBtn').addEventListener('click', () => {
      const kw = body.querySelector('#btGradeKw').value.trim();
      const bid = body.querySelector('#btGradeBell').value;
      if (!kw || !bid) { ctx.toast?.('请填写年级/班级关键词并选择作息表', { warn: true }); return; }
      schedule.gradeBellRules = (schedule.gradeBellRules || []).filter((r) => r.keyword !== kw);
      schedule.gradeBellRules.push({ keyword: kw, bellId: bid });
      persistSchedule(`已添加错峰规则：「${kw}」自动套用对应作息表`);
    });

    body.querySelectorAll('[data-del-grade-rule]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.delGradeRule);
        schedule.gradeBellRules = (schedule.gradeBellRules || []).filter((_, i) => i !== idx);
        persistSchedule('已删除该错峰规则');
      });
    });
  }

  // ------------------------------------------------------------ Tab 4: 提醒设置与桌面小工具 / 苹果日历订阅与导出
  function renderReminderTab(body) {
    const rem = schedule.reminder;
    const isAndroid = isAndroidApp();
    const isIos = isIosDevice();
    const perm = isAndroid ? getNativePermStatus() : null;
    const termPreview = buildTermIcsCalendar(schedule, { scope: 'term' });
    const hasAuth = Boolean(ctx.getToken?.());
    if (hasAuth && subAuthToken !== (ctx.getToken?.() || '')) {
      subPath = '';
      subError = '';
      subAuthToken = ctx.getToken?.() || '';
    }
    if (hasAuth && !subPath && !subLoading && !subError) {
      ensureSubscriptionPath({ silent: true });
    }
    const subInfo = buildSubscriptionInfo();

    const subStatusBoxHtml = !hasAuth
      ? '<div style="font-size:12px;color:#94a3b8;margin-bottom:10px">请先登录账号，即可生成你的专属自动同步日历订阅链接。</div>'
      : (subInfo.httpsUrl
        ? `<div style="padding:8px 10px;border-radius:9px;background:#0b1324;border:1px solid rgba(56,189,248,.28);font-family:ui-monospace,monospace;font-size:11.5px;color:#bae6fd;word-break:break-all;margin-bottom:10px">${esc(subInfo.httpsUrl)}</div>`
        : (subLoading
          ? '<div style="font-size:12px;color:#7dd3fc;margin-bottom:10px">正在生成你的专属日历订阅地址…</div>'
          : `<div style="font-size:12px;color:#fbbf24;margin-bottom:10px">订阅地址获取失败（${esc(subError || '网络异常')}）<button type="button" class="sched-btn sched-btn-sm" id="rmSubRetryBtn" style="margin-left:8px">重试</button></div>`));

    const lanTipHtml = subInfo.isLanHost ? `
      <div style="margin-top:10px;padding:9px 11px;border-radius:10px;background:rgba(14,165,233,.1);border:1px solid rgba(56,189,248,.32);font-size:12px;color:#cbd5e1;line-height:1.6">
        <div style="font-weight:700;color:#7dd3fc;margin-bottom:2px">校内局域网订阅说明（不走公网）</div>
        当前订阅地址指向校内服务器 <code>${esc(subInfo.origin)}</code>。只要 iPhone / iPad 已安装并「完全信任」校园根证书（与上课投屏共用同一证书），<strong>在校连接校园 Wi-Fi 时系统日历即会自动后台同步最新课表</strong>；离校后已同步的课程和课前提醒仍会离线保留，返校连上校园网自动更新。
        ${!subInfo.isHttps ? '<div style="color:#fbbf24;margin-top:4px">提示：当前页面为 HTTP，建议切换到校内 HTTPS 地址后再订阅，确保 iOS 系统日历顺利同步。</div>' : ''}
        <div style="margin-top:4px"><a href="../certificate.html" target="_blank" rel="noopener noreferrer" style="color:#38bdf8;text-decoration:underline">查看 iPhone / iPad 校园证书安装与信任步骤 →</a></div>
      </div>
    ` : '';

    const icsSubscriptionCardHtml = `
      <div class="sched-card" style="border-color:rgba(56,189,248,.48)">
        <h3>
          <span>苹果日历自动订阅（改课 / 调课自动同步）</span>
          <span class="sched-perm-badge sched-perm-ok">推荐</span>
        </h3>
        <p style="margin:0 0 10px;font-size:12.5px;color:#94a3b8;line-height:1.6">
          订阅后，在 MyClass 中做的<strong>临时加课、取消/停课、调课、放假和作息调整</strong>都会由苹果系统「日历」自动同步更新——<strong>已取消或调走的课会自动消失</strong>，无需手动删除重导；同时原生支持<strong>锁屏通知、Apple Watch 震动提醒和 iOS 桌面小组件</strong>。
        </p>
        ${subStatusBoxHtml}
        <div class="sched-row" style="gap:8px">
          <button type="button" class="sched-btn sched-btn-primary sched-btn-sm" id="rmSubWebcalBtn"${!hasAuth ? ' disabled' : ''}>一键订阅苹果日历</button>
          <button type="button" class="sched-btn sched-btn-sm" id="rmSubCopyBtn"${!hasAuth ? ' disabled' : ''}>复制订阅地址</button>
          <button type="button" class="sched-btn sched-btn-danger sched-btn-sm" id="rmSubResetBtn"${!hasAuth ? ' disabled' : ''}>重置链接</button>
        </div>
        ${lanTipHtml}
        <p style="margin:8px 0 0;font-size:11.5px;color:#64748b;line-height:1.55">
          使用贴士：① 在苹果日历弹出的订阅确认界面中，请保持<strong>「移除提醒」为关闭状态</strong>，才会按下方策略准时推送课前闹钟；② 若从主屏幕图标打开无法直接拉起日历，可点「复制订阅地址」，前往 iPhone<strong>「日历 → 底部日历 → 添加日历 → 添加订阅日历」</strong>粘贴即可；③ 链接为个人专属，如不小心泄露可随时点「重置链接」令旧地址失效。
        </p>
      </div>
    `;

    const icsExportCardHtml = `
      ${icsSubscriptionCardHtml}
      <div class="sched-card">
        <h3>${isIos ? '备用：一次性导入 .ics 文件（未装证书或离线备份用）' : '备用：导出一次性日历文件 (.ics)'}</h3>
        <p style="margin:0 0 10px;font-size:12.5px;color:#94a3b8;line-height:1.6">
          ${isIos
            ? '如果当前设备尚未安装校园根证书，可先用此方式一次性把课表写入本地「日历」（含错峰/周末作息、放假跳过及课前提醒）。注意：一次性导入后若后续临时调课/减课，不会自动同步。'
            : '可将完整学期课表（含错峰/周末作息、教室、放假跳过、调休补班及课前提醒闹钟）导出为静态 .ics 文件，适合离线归档或发给他人。'}
        </p>
        <div style="font-size:12px;color:#7dd3fc;margin-bottom:10px">
          本次导出预览：共 <strong>${termPreview.eventCount}</strong> 节有效课程（${esc(termPreview.startDate)} ~ ${esc(termPreview.endDate)}${termPreview.holidayCount ? `，已自动跳过 ${termPreview.holidayCount} 天放假` : ''}）
        </div>
        <div class="sched-row" style="gap:8px">
          <button type="button" class="sched-btn sched-btn-sm" id="rmExportIcsTermBtn">${isIos ? '一次性导入本学期到日历' : '导出本学期日历 (.ics)'}</button>
          <button type="button" class="sched-btn sched-btn-sm" id="rmExportIcs4wBtn">仅导出未来 4 周 (.ics)</button>
          ${isIos ? '<button type="button" class="sched-btn sched-btn-sm" id="rmCopyIcsLinkBtn">复制 Safari 导入链接</button>' : ''}
        </div>
      </div>
    `;

    const permHtml = isAndroid && perm ? `
      <div class="sched-card">
        <h3>安卓手机权限体检与防杀后台 <button type="button" class="sched-btn sched-btn-sm" id="rmRecheckPermBtn">重新检测</button></h3>
        <div class="sched-check-row">
          <div>
            <strong>通知显示权限</strong>
            <div style="font-size:12px;color:#94a3b8">Android 13+ 必须开启，否则无法弹出课前提醒横幅</div>
          </div>
          <div class="sched-row">
            <span class="sched-perm-badge ${perm.notifications ? 'sched-perm-ok' : 'sched-perm-warn'}">${perm.notifications ? '已开启' : '未开启'}</span>
            ${perm.notifications ? '' : '<button type="button" class="sched-btn sched-btn-primary sched-btn-sm" id="rmReqNotifBtn">去开启</button>'}
          </div>
        </div>
        <div class="sched-check-row">
          <div>
            <strong>精确闹钟权限</strong>
            <div style="font-size:12px;color:#94a3b8">保证锁屏与息屏待机时依然一秒不差准时提醒</div>
          </div>
          <div class="sched-row">
            <span class="sched-perm-badge ${perm.exactAlarm ? 'sched-perm-ok' : 'sched-perm-warn'}">${perm.exactAlarm ? '已开启' : '建议开启'}</span>
            <button type="button" class="sched-btn sched-btn-sm" id="rmExactAlarmBtn">设置</button>
          </div>
        </div>
        <div class="sched-check-row">
          <div>
            <strong>后台省电白名单（小米/华为/OPPO/vivo 必看）</strong>
            <div style="font-size:12px;color:#94a3b8">关闭对 MyClass 的省电限制并允许自启动，防止系统清理后台</div>
          </div>
          <div class="sched-row">
            <span class="sched-perm-badge ${perm.batteryUnrestricted ? 'sched-perm-ok' : 'sched-perm-warn'}">${perm.batteryUnrestricted ? '无限制' : '建议关闭限制'}</span>
            <button type="button" class="sched-btn sched-btn-sm" id="rmBatteryBtn">去设置</button>
          </div>
        </div>
        <div class="sched-row" style="margin-top:10px">
          <button type="button" class="sched-btn sched-btn-primary sched-btn-sm" id="rmTestNotifBtn">立即发送测试提醒</button>
          <button type="button" class="sched-btn sched-btn-sm" id="rmChannelBtn">自定义系统铃声/横幅</button>
        </div>
      </div>

      <div class="sched-card">
        <h3>手机桌面小工具（4 种尺寸 · 自由缩放）</h3>
        <p style="margin:0 0 10px;font-size:12.5px;color:#94a3b8">
          已提供 2×2 精致小卡、4×2 今日课程、4×2 紧凑周表、4×4 完整周表 4 种卡片，添加到桌面后均可长按自由拖拽调整大小。
        </p>
        <div class="sched-check-row" style="padding-top:4px">
          <span>卡片视觉风格</span>
          <div class="sched-pill-group" id="rmWidgetThemePills">
            ${[
              ['porcelain_light', '清透白瓷'],
              ['material_you', '壁纸取色'],
              ['glass_dark', '深空磨砂'],
              ['transparent', '极简透明'],
              ['auto', '跟随系统']
            ].map(([val, label]) => `<button type="button" class="sched-pill${(perm.widgetTheme || 'porcelain_light') === val ? ' is-active' : ''}" data-wtheme="${val}">${label}</button>`).join('')}
          </div>
        </div>
        <div class="sched-check-row">
          <span>背景不透明度</span>
          <div class="sched-pill-group" id="rmWidgetOpacityPills">
            ${[
              ['low', '高透'],
              ['medium', '磨砂'],
              ['high', '实色']
            ].map(([val, label]) => `<button type="button" class="sched-pill${(perm.widgetOpacity || 'medium') === val ? ' is-active' : ''}" data-wopacity="${val}">${label}</button>`).join('')}
          </div>
        </div>
        <div class="sched-row" style="margin-top:10px;gap:8px">
          <button type="button" class="sched-btn sched-btn-primary sched-btn-sm" data-pin-widget="next">2×2 下节课卡片${perm.nextWidgetCount ? `（已有 ${perm.nextWidgetCount}）` : ''}</button>
          <button type="button" class="sched-btn sched-btn-primary sched-btn-sm" data-pin-widget="today">4×2 今日课程${perm.todayWidgetCount ? `（已有 ${perm.todayWidgetCount}）` : ''}</button>
          <button type="button" class="sched-btn sched-btn-sm" data-pin-widget="compact_week">4×2 紧凑周表${perm.compactWeekWidgetCount ? `（已有 ${perm.compactWeekWidgetCount}）` : ''}</button>
          <button type="button" class="sched-btn sched-btn-sm" data-pin-widget="week">4×4 完整周表${perm.weekWidgetCount ? `（已有 ${perm.weekWidgetCount}）` : ''}</button>
        </div>
        <p style="margin:8px 0 0;font-size:11.5px;color:#64748b">提示：切换风格/透明度会立即刷新桌面所有小工具；若部分品牌桌面未弹出添加窗，可长按桌面空白处 →「添加小工具」→ 找到 MyClass 选择任意尺寸拖出。</p>
      </div>
      ${icsExportCardHtml}
    ` : `
      ${icsExportCardHtml}
      ${isIos ? '' : `
        <div class="sched-card">
          <h3>多端云端同步</h3>
          <p style="margin:0;font-size:12.5px;color:#94a3b8">你在电脑或平板编辑的课表与提醒策略会自动同步到云端；在安卓新版 MyClass App 登录同一账号即可自动启用离线精准上课提醒与桌面课表小工具。</p>
        </div>
      `}
    `;

    const strategyCardHtml = `
      <div class="sched-card">
        <h3>${isAndroid ? '课前提醒策略' : '课前闹钟时间策略（同步用于导出 .ics 日历提醒）'}</h3>
        <label class="sched-check-row">
          <span>${isAndroid ? '开启上课前自动提醒' : '导出日历时自动附加课前提醒'}</span>
          <input type="checkbox" id="rmEnabled" ${rem.enabled ? 'checked' : ''}>
        </label>
        <div class="sched-check-row">
          <span>提前提醒时间（分钟）</span>
          <div class="sched-pill-group" id="rmLeadPills">
            ${[5, 10, 15, 20, 30].map((m) => `<button type="button" class="sched-pill${rem.leadMinutes === m ? ' is-active' : ''}" data-lead="${m}">${m}分钟</button>`).join('')}
          </div>
        </div>
        <label class="sched-check-row">
          <span>开启二次提醒（例如走班前 15 分钟提醒一次，5 分钟前再提醒一次）</span>
          <input type="checkbox" id="rmSecondEnabled" ${rem.secondReminderEnabled ? 'checked' : ''}>
        </label>
        <div class="sched-check-row" id="rmSecondRow"${rem.secondReminderEnabled ? '' : ' hidden'}>
          <span>二次提醒提前分钟数</span>
          <input type="number" id="rmSecondMin" min="1" max="30" value="${rem.secondLeadMinutes}" style="width:86px;padding:6px 8px;border-radius:8px;border:1px solid rgba(148,163,184,.25);background:#0b1324;color:#f8fafc">
        </div>
        ${isAndroid ? `
          <label class="sched-check-row">
            <div>
              <strong>提醒附带该班上节课课件进度</strong>
              <div style="font-size:12px;color:#94a3b8">自动告知老师上节课该班上了哪个课件、第几页、还剩几页</div>
            </div>
            <input type="checkbox" id="rmShowProgress" ${rem.showLastProgress ? 'checked' : ''}>
          </label>
        ` : ''}
        <label class="sched-check-row">
          <span>提醒早自修</span>
          <input type="checkbox" id="rmMorning" ${rem.includeMorningStudy ? 'checked' : ''}>
        </label>
        <label class="sched-check-row">
          <span>提醒晚自修坐班/晚课</span>
          <input type="checkbox" id="rmEvening" ${rem.includeEveningStudy ? 'checked' : ''}>
        </label>
        ${isAndroid ? `
          <label class="sched-check-row">
            <div>
              <strong>静音震动模式（推荐在校期间使用）</strong>
              <div style="font-size:12px;color:#94a3b8">仅弹出顶部横幅与轻震动，不响铃避免课堂尴尬</div>
            </div>
            <input type="checkbox" id="rmSilent" ${rem.silentMode ? 'checked' : ''}>
          </label>
        ` : ''}
      </div>
    `;

    body.innerHTML = isIos ? `${permHtml}${strategyCardHtml}` : `${strategyCardHtml}${permHtml}`;

    const saveRem = (msg = '提醒设置已保存') => {
      schedule.reminder = {
        ...schedule.reminder,
        enabled: body.querySelector('#rmEnabled')?.checked ?? schedule.reminder.enabled,
        secondReminderEnabled: body.querySelector('#rmSecondEnabled')?.checked ?? schedule.reminder.secondReminderEnabled,
        secondLeadMinutes: Math.max(1, Math.min(30, Number(body.querySelector('#rmSecondMin')?.value) || 5)),
        showLastProgress: body.querySelector('#rmShowProgress') ? body.querySelector('#rmShowProgress').checked : schedule.reminder.showLastProgress,
        includeMorningStudy: body.querySelector('#rmMorning')?.checked ?? schedule.reminder.includeMorningStudy,
        includeEveningStudy: body.querySelector('#rmEvening')?.checked ?? schedule.reminder.includeEveningStudy,
        silentMode: body.querySelector('#rmSilent') ? body.querySelector('#rmSilent').checked : schedule.reminder.silentMode
      };
      persistSchedule(msg);
    };

    body.querySelector('#rmSubRetryBtn')?.addEventListener('click', () => {
      subError = '';
      ensureSubscriptionPath();
    });
    body.querySelector('#rmSubWebcalBtn')?.addEventListener('click', async () => {
      const p = await ensureSubscriptionPath();
      if (!p) {
        ctx.toast?.('获取订阅地址失败，请检查网络连接后重试', { warn: true });
        return;
      }
      const info = buildSubscriptionInfo();
      ctx.toast?.('正在拉起系统「日历」订阅，弹窗中请保持「移除提醒」为关闭状态', { duration: 4200 });
      window.location.href = info.webcalUrl;
    });
    body.querySelector('#rmSubCopyBtn')?.addEventListener('click', async () => {
      const p = await ensureSubscriptionPath();
      if (!p) {
        ctx.toast?.('获取订阅地址失败，请检查网络连接后重试', { warn: true });
        return;
      }
      const info = buildSubscriptionInfo();
      const copied = await copyTextCompat(info.httpsUrl);
      ctx.toast?.(copied
        ? '已复制订阅地址！在苹果「日历 → 添加日历 → 添加订阅日历」中粘贴即可'
        : `请手动复制订阅地址：${info.httpsUrl}`, { duration: 4500 });
    });
    body.querySelector('#rmSubResetBtn')?.addEventListener('click', async () => {
      if (!window.confirm('重置后旧的订阅链接会立即失效，已订阅的设备需要用新链接重新订阅。确定要重置吗？')) return;
      const p = await ensureSubscriptionPath({ reset: true });
      if (p) ctx.toast?.('已生成新的专属订阅链接，旧链接已立即失效');
      else ctx.toast?.('重置订阅链接失败，请重试', { warn: true });
    });
    body.querySelector('#rmExportIcsTermBtn')?.addEventListener('click', () => exportIcsCalendar('term'));
    body.querySelector('#rmExportIcs4wBtn')?.addEventListener('click', () => exportIcsCalendar('4weeks'));
    body.querySelector('#rmCopyIcsLinkBtn')?.addEventListener('click', () => exportIcsCalendar('term', { copyLinkOnly: true }));

    body.querySelector('#rmLeadPills').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-lead]');
      if (!btn) return;
      schedule.reminder.leadMinutes = Number(btn.dataset.lead) || 10;
      saveRem(`已设为提前 ${schedule.reminder.leadMinutes} 分钟提醒`);
    });
    ['#rmEnabled', '#rmSecondEnabled', '#rmSecondMin', '#rmShowProgress', '#rmMorning', '#rmEvening', '#rmSilent'].forEach((sel) => {
      body.querySelector(sel)?.addEventListener('change', () => saveRem());
    });

    if (isAndroid) {
      ensureNowLineTicker();
      body.querySelector('#rmRecheckPermBtn')?.addEventListener('click', () => {
        renderActiveTab();
        const latest = getNativePermStatus();
        if (latest?.notifications && latest?.exactAlarm && latest?.batteryUnrestricted) {
          ctx.toast?.('全部 3 项关键权限均已就绪！');
        } else {
          ctx.toast?.('已重新检测权限状态');
        }
      });
      body.querySelector('#rmReqNotifBtn')?.addEventListener('click', () => window.MyClassNative.requestNotificationPermission());
      body.querySelector('#rmExactAlarmBtn')?.addEventListener('click', () => window.MyClassNative.openExactAlarmSettings());
      body.querySelector('#rmBatteryBtn')?.addEventListener('click', () => window.MyClassNative.openBatteryOptimizationSettings());
      body.querySelector('#rmChannelBtn')?.addEventListener('click', () => window.MyClassNative.openNotificationChannelSettings());
      body.querySelector('#rmTestNotifBtn')?.addEventListener('click', () => {
        const ok = window.MyClassNative.testClassReminder();
        if (ok) ctx.toast?.('已发送测试提醒，请查看手机通知栏');
        else ctx.toast?.('请先开启通知权限后再测试提醒', { warn: true });
      });
      let curWidgetTheme = perm?.widgetTheme || 'porcelain_light';
      let curWidgetOpacity = perm?.widgetOpacity || 'medium';
      body.querySelector('#rmWidgetThemePills')?.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-wtheme]');
        if (!b) return;
        curWidgetTheme = b.dataset.wtheme;
        if (typeof window.MyClassNative.setWidgetStyle === 'function') {
          window.MyClassNative.setWidgetStyle(curWidgetTheme, curWidgetOpacity);
          ctx.toast?.('已切换桌面小工具视觉风格，桌面卡片已实时刷新');
          renderActiveTab();
        }
      });
      body.querySelector('#rmWidgetOpacityPills')?.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-wopacity]');
        if (!b) return;
        curWidgetOpacity = b.dataset.wopacity;
        if (typeof window.MyClassNative.setWidgetStyle === 'function') {
          window.MyClassNative.setWidgetStyle(curWidgetTheme, curWidgetOpacity);
          ctx.toast?.('已更新桌面小工具背景透明度');
          renderActiveTab();
        }
      });
      body.querySelectorAll('button[data-pin-widget]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const kind = btn.dataset.pinWidget;
          let ok = false;
          if (typeof window.MyClassNative.pinScheduleWidget === 'function') {
            ok = window.MyClassNative.pinScheduleWidget(kind);
          } else if (kind === 'week') {
            ok = window.MyClassNative.pinWeekScheduleWidget();
          } else {
            ok = window.MyClassNative.pinTodayScheduleWidget();
          }
          ctx.toast?.(ok ? '请在系统弹窗中确认添加到桌面' : '请长按手机桌面空白处 → 添加小工具 → 找到 MyClass 选择对应尺寸');
        });
      });
    }
  }

  return {
    open,
    close,
    isOpen: () => Boolean(overlay),
    syncFromServer,
    refreshClassProgressOnly,
    updateSettingsCardSummary,
    getRecommendedLessonClass,
    getClassLastProgress,
    onNativePermissionChanged: () => { if (overlay && activeTab === 'reminder') renderActiveTab(); }
  };
}
