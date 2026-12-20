// 登录后主界面的测试导航：通过真实点击底部胶囊或备课卡片进入功能，
// 避免各界面测试各自复制滚动等待逻辑。
async function openHomeTab(page, tab) {
  const tabButton = page.locator(`[data-home-tab="${tab}"]`);
  await tabButton.click();
  await page.waitForFunction((name) => {
    const tabEl = document.querySelector(`[data-home-tab="${name}"]`);
    const pane = document.querySelector(`[data-home-pane="${name}"]`);
    const pager = document.getElementById('homePager');
    if (!tabEl || !pane || !pager || pager.clientWidth <= 0) return false;
    const index = [...pager.children].indexOf(pane);
    return tabEl.getAttribute('aria-selected') === 'true' && !pane.inert
      && Math.abs(pager.scrollLeft - index * pager.clientWidth) < 2;
  }, tab);
}

async function openCoursewareManager(page) {
  await openHomeTab(page, 'prepare');
  await page.locator('#prepareCourseware').click();
  await page.waitForFunction(() => !document.getElementById('viewCoursewareList').hidden);
}

async function openRecordList(page) {
  await openHomeTab(page, 'prepare');
  await page.locator('#prepareRecord').click();
  await page.waitForFunction(() => !document.getElementById('viewRecordList').hidden);
}

module.exports = { openHomeTab, openCoursewareManager, openRecordList };
