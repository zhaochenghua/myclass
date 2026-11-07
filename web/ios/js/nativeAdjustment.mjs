import { startSavedAdjustment } from './adjustmentSession.mjs?v=20261107-legacyworker';
window.startAdjustment = async options => {
  const status = document.getElementById('status');
  try {
    await startSavedAdjustment({ ...options, root: document.getElementById('root'),
      onSaved: saved => window.MyClassAdjustment?.saved(saved.revision),
      onClose: () => window.MyClassAdjustment?.close() });
    status.hidden = true;
  } catch(error) { status.textContent = `无法打开调整：${error.message}。请返回后重试。`; }
};
