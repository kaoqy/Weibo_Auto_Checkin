/* 前端渲染测试：用 jsdom 加载 index.html + app.js，mock fetch，验证 UI 正确渲染。
   运行：node tests/frontend-render.test.js
   若 jsdom 未安装，会自动装到本地临时目录（不污染项目）。 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const os = require('os');

let jsdom;
try {
  jsdom = require('jsdom');
} catch (e) {
  // 自动安装 jsdom 到临时目录并用 NODE_PATH 解析
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jsdom-'));
  console.log('⏳ 正在临时安装 jsdom…');
  execSync('npm install jsdom --prefix ' + tmp, { stdio: 'inherit' });
  process.env.NODE_PATH = path.join(tmp, 'node_modules');
  delete require.cache[require.resolve('module')];
  require('module').Module._initPaths();
  jsdom = require('jsdom');
}
const { JSDOM } = jsdom;

const html = fs.readFileSync(path.join(__dirname, '..', 'app', 'static', 'index.html'), 'utf8');
const js = fs.readFileSync(path.join(__dirname, '..', 'app', 'static', 'app.js'), 'utf8');

// --- 构造 mock 数据 ---
const mockStats = { total: 42, success: 38, partial: 2, fail: 2, today: 5,
  topics_signed: 126, success_rate: 90, last_log_at: '2026-08-17 07:00:00' };
const mockTrend = [
  { day: '2026-08-11', label: '08-11', runs: 1, success: 3, fail: 0 },
  { day: '2026-08-12', label: '08-12', runs: 1, success: 2, fail: 1 },
  { day: '2026-08-13', label: '08-13', runs: 0, success: 0, fail: 0 },
  { day: '2026-08-14', label: '08-14', runs: 2, success: 5, fail: 0 },
  { day: '2026-08-15', label: '08-15', runs: 1, success: 1, fail: 0 },
  { day: '2026-08-16', label: '08-16', runs: 1, success: 4, fail: 0 },
  { day: '2026-08-17', label: '08-17', runs: 1, success: 3, fail: 0 },
];
const mockQuote = { text: '日拱一卒无有尽', source: '网络' };
const mockLogs = [
  { id: 2, account_name: '小号A', status: 'success', total: 3, success: 3, fail: 0, channel: '直连', message: '签到完成', created_at: '2026-08-17 07:00:10' },
  { id: 1, account_name: '小号B', status: 'failed', total: 0, success: 0, fail: 0, channel: 'SOCKS5 代理', message: 'Cookie 无效', created_at: '2026-08-17 07:00:02' },
];
const mockAccounts = [
  { id: 1, name: '小号A', enabled: 1, last_status: 'success', last_checkin: '2026-08-14 07:00:00', last_message: '签到完成', cookie_length: 40, cookie_preview: 'SUB=xxx…', remark: '', proxy: 'socks5://***@1.2.3.4:1080', proxy_id: 1, proxy_label: '香港节点' },
  { id: 2, name: '小号B', enabled: 1, last_status: 'failed', last_checkin: null, last_message: 'Cookie 无效', cookie_length: 0, cookie_preview: '', remark: '', proxy: '', proxy_id: null, proxy_label: '' },
];
const mockTasks = [
  { task_id: 'abc123', trigger_type: 'schedule', status: 'success', started_at: '2026-08-14 07:00:00', finished_at: '2026-08-14 07:00:05' },
];
const mockProxies = [
  { id: 1, label: '香港节点', ip: '1.2.3.4', port: 1080, url: 'socks5://***@1.2.3.4:1080', password: '***', has_auth: true, geo_country: '中国', geo_region: '香港', geo_country_code: 'CN', enabled: 1 },
];
const mockNextRun = { enabled: true, cron: '0 7 * * *', next_run: '2026-08-18 07:00:00', seconds_left: 3600 };
const mockSettings = {
  tg_enabled: '1', tg_bot_token: 'tok', tg_user_id: '123', schedule_enabled: '1',
  schedule_cron: '0 7 * * *', anti_ban_enabled: '1', anti_ban_wait_min: '120',
  anti_ban_wait_max: '300', anti_ban_window_hour: '7',
  proxies: 'socks5://a@1:1', proxy_force: '0', proxy_fallback: '1',
  checkin_delay_min: '3', checkin_delay_max: '8',
  tg_quote_enabled: '1', tg_only_on_change: '0', tg_silent: '0',
  log_retention_days: '30',
};

// --- mock fetch 路由 ---
function mockFetch(url) {
  const u = url.split('?')[0];
  const table = {
    '/api/logs/stats': { ok: true, json: () => Promise.resolve(mockStats) },
    '/api/accounts': { ok: true, json: () => Promise.resolve(mockAccounts) },
    '/api/tasks': { ok: true, json: () => Promise.resolve(mockTasks) },
    '/api/settings': { ok: true, json: () => Promise.resolve(mockSettings) },
    '/api/proxies': { ok: true, json: () => Promise.resolve(mockProxies) },
    '/api/logs': { ok: true, json: () => Promise.resolve(mockLogs) },
    '/api/logs/paginated': { ok: true, json: () => Promise.resolve({ items: mockLogs, total: mockLogs.length, has_more: false }) },
    '/api/logs/trend': { ok: true, json: () => Promise.resolve(mockTrend) },
    '/api/quote': { ok: true, json: () => Promise.resolve(mockQuote) },
    '/api/schedule/next': { ok: true, json: () => Promise.resolve(mockNextRun) },
    '/api/checkin/status': { ok: true, json: () => Promise.resolve({ running: false }) },
    '/api/checkin/last': { ok: true, json: () => Promise.resolve({ summary: { status:'success', accounts:2, success:38, fail:2 } }) },
  };
  if (table[u]) return Promise.resolve(table[u]);
  return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
}

let failures = 0;
function check(name, cond) {
  console.log((cond ? '  ✅ ' : '  ❌ ') + name);
  if (!cond) failures++;
}

(async () => {
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost:8000/' });
  const { window } = dom;
  window.fetch = mockFetch;
  window.confirm = () => true;
  window.localStorage = { getItem: () => null, setItem: () => {} };
  window.setInterval = () => {};  // 禁用自动刷新

  const errs = [];
  window.addEventListener('error', e => errs.push(e.message));

  // 执行 app.js（在 window 上下文中）
  window.eval(js);

  await new Promise(r => setTimeout(r, 300));  // 等待异步加载
  
  // 若还没渲染，再多等一会并检查 console 错误
  if (window.document.querySelectorAll('#statGrid .stat').length === 0) {
    await new Promise(r => setTimeout(r, 600));
  }

  console.log('— 仪表盘 —');
  check('页面标题正确', window.document.title.includes('微博超话签到'));
  check('6 张统计卡渲染', window.document.querySelectorAll('#statGrid .stat').length === 6);
  check('账号总数卡=2', window.document.querySelectorAll('#statGrid .stat .num')[0].textContent.includes('2'));
  check('累计超话签到卡=126', window.document.querySelectorAll('#statGrid .stat .num')[3].textContent.includes('126'));
  check('7 天趋势柱渲染', window.document.querySelectorAll('#trendChart .trend-col').length === 7);
  check('每日一言展示', window.document.querySelector('#quoteBox').textContent.includes('日拱一卒'));
  check('每日一言出处', window.document.querySelector('#quoteFrom').textContent.includes('网络'));
  check('下次定时签到提示条可见', window.document.querySelector('#schedStrip').hidden === false);
  check('提示条显示下次时间', window.document.querySelector('#schedText').textContent.includes('2026-08-18 07:00:00'));
  check('倒计时已渲染', /小时|分|秒|即将/.test(window.document.querySelector('#schedCountdown').textContent));

  console.log('— 导航 —');
  check('7 个导航项（含 AI 刷微博）', window.document.querySelectorAll('.nav-item').length === 7);
  check('AI 刷微博导航存在', !!window.document.querySelector('.nav-item[data-view="browse"]'));
  check('AI 刷微博视图存在', !!window.document.querySelector('#view-browse'));
  check('刷博账号选择器存在', !!window.document.querySelector('#browseAccount'));
  check('AI 精选按钮存在', !!window.document.querySelector('#browseAiCurate'));
  check('浏览历史入口存在', !!window.document.querySelector('#browseHistoryBtn'));
  check('早报存档入口存在', !!window.document.querySelector('#browseDigestsBtn'));
  check('评论弹窗存在', !!window.document.querySelector('#browseCommentsModal'));
  check('存档弹窗存在', !!window.document.querySelector('#browseArchiveModal'));
  check('消息中心入口存在', !!window.document.querySelector('#browseCenterBtn'));
  check('关注粉丝入口存在', !!window.document.querySelector('#browseSocialBtn'));
  check('我的收藏入口存在', !!window.document.querySelector('#browseFavoritesBtn'));
  check('找用户入口存在', !!window.document.querySelector('#browseFindUserBtn'));
  check('中心弹窗存在', !!window.document.querySelector('#browseCenterModal'));
  check('停止生成按钮存在', !!window.document.querySelector('#browseReaderStop'));
  check('阅读复制初始禁用', window.document.querySelector('#browseReaderCopy').disabled === true);
  check('信息源按钮有 pressed 状态', window.document.querySelector('.browse-source.active') !== null);
  check('刷博竞态序号逻辑已加载', js.includes('feedSeq') && js.includes('readerAbort') && js.includes('browseCenterState.seq'));
  check('中心分页追加逻辑已加载', js.includes("insertAdjacentHTML('beforeend'"));

  console.log('— 账号管理 —');
  const navAccounts = window.document.querySelector('.nav-item[data-view="accounts"]');
  navAccounts.click();  // 切到账号页
  await new Promise(r => setTimeout(r, 200));
  check('账号表渲染 2 行', window.document.querySelectorAll('#accTable tbody tr').length === 2);
  check('账号名正确', window.document.querySelector('#accTable tbody tr').textContent.includes('小号A'));
  const accTableText = window.document.querySelector('#accTable').textContent;
  check('账号行显示代理可读名称', accTableText.includes('香港节点'));
  check('账号行不含代理明文链接', !accTableText.includes('socks5://') && !accTableText.includes('@1.2.3.4'));
  check('账号行显示直连', accTableText.includes('直连'));

  if (errs.length) { console.log('⚠️ window 错误:', errs); }
  console.log('— 代理页 —');
  window.document.querySelector('.nav-item[data-view="proxies"]').click();
  await new Promise(r => setTimeout(r, 200));
  check('代理列表渲染 1 张卡', window.document.querySelectorAll('#proxyList .proxy-card').length === 1);
  check('代理显示归属地', window.document.querySelector('#proxyList').textContent.includes('香港'));
  check('代理显示名称', window.document.querySelector('#proxyList').textContent.includes('香港节点'));

  console.log('— 日志页 —');
  window.document.querySelector('.nav-item[data-view="logs"]').click();
  await new Promise(r => setTimeout(r, 250));
  check('日志渲染 2 条', window.document.querySelectorAll('#logList .log-simple').length === 2);
  check('日志显示通道', window.document.querySelector('#logList').textContent.includes('SOCKS5 代理'));
  const search = window.document.querySelector('#logSearch');
  search.value = '小号B';
  search.dispatchEvent(new window.Event('input'));
  await new Promise(r => setTimeout(r, 120));
  check('日志搜索过滤生效', window.document.querySelectorAll('#logList .log-simple').length === 1);
  search.value = '';
  search.dispatchEvent(new window.Event('input'));
  const filter = window.document.querySelector('#logFilter');
  filter.value = 'failed';
  filter.dispatchEvent(new window.Event('change'));
  await new Promise(r => setTimeout(r, 120));
  check('日志状态筛选生效', window.document.querySelectorAll('#logList .log-simple').length === 1);
  filter.value = '';
  filter.dispatchEvent(new window.Event('change'));

  console.log('— 设置页 —');
  window.document.querySelector('.nav-item[data-view="settings"]').click();
  await new Promise(r => setTimeout(r, 500));
  check('Cron 输入框有值', window.document.querySelector('#s-schedule_cron').value === '0 7 * * *');
  check('TG 开关为开', window.document.querySelector('#s-tg_enabled').checked === true);
  check('防封等待最小值 120', window.document.querySelector('#s-anti_ban_wait_min').value === '120');
  check('每日一言开关存在', !!window.document.querySelector('#s-tg_quote_enabled'));
  check('仅异常推送开关存在', !!window.document.querySelector('#s-tg_only_on_change'));
  check('日志保留天数默认 30', window.document.querySelector('#s-log_retention_days').value === '30');
  check('账号操作已按功能分组', window.document.querySelectorAll('.account-action-group').length === 2);
  check('设置页使用现代化布局', !!window.document.querySelector('.settings-modern'));
  check('设置页有保存操作区', !!window.document.querySelector('.settings-save'));

  const pageHtml = window.document.documentElement.outerHTML;
  check('样式缓存版本为 1.4.2', pageHtml.includes('/style.css?v=1.4.2'));
  check('刷博样式已加载', pageHtml.includes('/browse.css?v=1.4.2'));
  check('脚本缓存版本为 1.4.2', pageHtml.includes('/app.js?v=1.4.2'));

  console.log('— 弹窗 —');
  window.document.querySelector('.nav-item[data-view="accounts"]').click();
  await new Promise(r => setTimeout(r, 100));
  window.document.querySelector('#btn-add-acc').click();
  check('添加账号弹窗打开', window.document.querySelector('#accModal').hidden === false);
  check('弹窗标题为"添加账号"', window.document.querySelector('#accModalTitle').textContent === '添加账号');
  await new Promise(r => setTimeout(r, 150));
  const proxyOpts = [...window.document.querySelectorAll('#m-proxy option')];
  check('代理下拉用 id 作为值', proxyOpts.some(o => o.value === '1'));
  check('代理下拉不含明文链接', !proxyOpts.some(o => o.value.includes('socks5://')));
  // 填表并保存
  window.document.querySelector('#m-name').value = '新账号';
  window.document.querySelector('#m-cookie').value = 'SUB=new';
  window.document.querySelector('#accModalSave').click();
  await new Promise(r => setTimeout(r, 200));
  // 由于 mock 的 POST 返回空，至少不应报错；弹窗应关闭
  check('保存后弹窗关闭', window.document.querySelector('#accModal').hidden === true);

  console.log('');
  if (failures === 0) {
    console.log('🎉 全部前端渲染测试通过');
    process.exit(0);
  } else {
    console.log(`\n❌ ${failures} 项失败`);
    process.exit(1);
  }
})();
