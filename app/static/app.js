/* ===== 微博签到管理面板 - 前端逻辑 ===== */
const $ = (s, r=document) => r.querySelector(s);
const $$ = (s, r=document) => [...r.querySelectorAll(s)];

// 未登录时跳转登录页
function gotoLogin() {
  if (!location.pathname.endsWith('/login.html')) location.href = '/login.html';
}

function handleResp(r, path) {
  if (r.status === 401) { gotoLogin(); throw new Error('未登录'); }
  if (!r.ok) {
    const error = new Error('请求失败 ' + r.status);
    error.status = r.status;
    throw error;
  }
  return r;
}

const api = {
  get: (p) => fetch(p).then(r => handleResp(r, p)).then(r => r.json()),
  post: (p, b) => fetch(p, {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(b||{})}).then(r => handleResp(r, p)).then(r => r.json()),
  put: (p, b) => fetch(p, {method:'PUT', headers:{'Content-Type':'application/json'}, body: JSON.stringify(b)}).then(r => handleResp(r, p)).then(r => r.json()),
  patch: (p, b) => fetch(p, {method:'PATCH', headers:{'Content-Type':'application/json'}, body: JSON.stringify(b||{})}).then(r => handleResp(r, p)).then(r => r.json()),
  del: (p) => fetch(p, {method:'DELETE'}).then(r => handleResp(r, p)).then(r => r.json()),
};

/* ===== Toast ===== */
let toastTimer;
function toast(msg, type='') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast show ' + type;
  if (type === 'err') { t.classList.remove('shake'); void t.offsetWidth; t.classList.add('shake'); }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(()=> { t.className = 'toast'; }, 2600);
}

/* ===== 主题 ===== */
const themeSel = $('#theme');
themeSel.value = document.documentElement.dataset.theme || 'system';
themeSel.onchange = () => {
  const t = themeSel.value;
  document.documentElement.dataset.theme = t;
  try{ localStorage.setItem('wcm-theme', t); }catch(e){}
};

/* ===== 导航 ===== */
const VIEW_TITLES = {dashboard:'仪表盘', accounts:'账号管理', topics:'超话', browse:'AI 刷微博', proxies:'代理', logs:'签到日志', settings:'设置'};
const VIEW_SUBTITLES = {dashboard:'签到、任务与账号健康，一屏掌握', accounts:'管理微博账号与登录态保活', topics:'发现热议，读懂每一次讨论', browse:'让 AI 先替你读一遍，再决定看什么', proxies:'节点连通性与归属地', logs:'每一次执行都有迹可循', settings:'按你的节奏自动化'};
function skeleton(rows=4) { return '<div class="skeleton-stack" aria-label="加载中">'+Array.from({length:rows},()=>'<div class="skeleton-row"><i></i><i></i><i></i></div>').join('')+'</div>'; }
async function withButton(button, task, label='处理中…') {
  if (!button || button.disabled) return;
  const previous = button.innerHTML;
  button.disabled = true; button.classList.add('is-loading');
  button.innerHTML = '<span class="btn-spinner"></span>' + label;
  try { return await task(); } finally { button.disabled = false; button.classList.remove('is-loading'); button.innerHTML = previous; }
}
$('#mobileNavToggle').onclick = () => {
  const open = document.body.classList.toggle('nav-open');
  $('#mobileNavToggle').setAttribute('aria-expanded', String(open));
  $('#sidebarScrim').hidden = !open;
};
$('#sidebarScrim').onclick = () => $('#mobileNavToggle').click();
$$('.nav-item').forEach(btn => {
  btn.onclick = () => {
    $$('.nav-item').forEach(b=>b.classList.remove('active'));
    btn.classList.add('active');
    if (document.body.classList.contains('nav-open')) $('#mobileNavToggle').click();
    $$('.view').forEach(v=>v.hidden = true);
    $('#view-' + btn.dataset.view).hidden = false;
    $('#view-title').textContent = VIEW_TITLES[btn.dataset.view];
    $('#view-subtitle').textContent = VIEW_SUBTITLES[btn.dataset.view];
    // 离开仪表盘时清理定时器
    if (btn.dataset.view !== 'dashboard') {
      if (schedTimer) { clearInterval(schedTimer); schedTimer = null; }
      if (window._dashInterval) { clearInterval(window._dashInterval); window._dashInterval = null; }
    }
    if (btn.dataset.view === 'dashboard') loadDashboard();
    if (btn.dataset.view === 'accounts') loadAccounts();
    if (btn.dataset.view === 'topics') loadTopics();
    if (btn.dataset.view === 'browse') loadBrowse();
    if (btn.dataset.view === 'proxies') loadProxies();
    if (btn.dataset.view === 'logs') loadLogs();
    if (btn.dataset.view === 'settings') loadSettings();
  };
});

/* ===== 仪表盘 ===== */
async function loadDashboard() {
  $('#statGrid').innerHTML = skeleton(1);
  try {
    const [stats, tasks, accounts] = await Promise.all([
      api.get('/api/logs/stats'),
      api.get('/api/tasks?limit=6'),
      api.get('/api/accounts'),
    ]);
    renderStats(stats, accounts);
    renderRecentTasks(tasks);
    renderDashAccounts(accounts);
    loadTrend();
    loadQuote();
    loadNextRun();
  } catch(e) { toast('加载仪表盘失败', 'err'); }
}

/* ===== 下次定时签到倒计时（v7.1） ===== */
let schedTimer = null;
let schedLeft = null;
function fmtLeft(sec) {
  if (sec == null) return '';
  if (sec <= 0) return '即将开始';
  const d = Math.floor(sec/86400), h = Math.floor(sec%86400/3600),
        m = Math.floor(sec%3600/60), s = sec%60;
  if (d) return `${d} 天 ${h} 小时后`;
  if (h) return `${h} 小时 ${m} 分后`;
  if (m) return `${m} 分 ${s} 秒后`;
  return `${s} 秒后`;
}
function paintCountdown() {
  const el = $('#schedCountdown');
  if (!el) return;
  el.textContent = schedLeft == null ? '' : fmtLeft(schedLeft);
  if (schedLeft != null && schedLeft > 0) schedLeft -= 1;
}
async function loadNextRun() {
  const strip = $('#schedStrip');
  if (!strip) return;
  try {
    const info = await api.get('/api/schedule/next');
    if (!info.enabled) {
      strip.hidden = false;
      $('#schedText').textContent = '定时签到已关闭（可到设置里开启）';
      schedLeft = null; paintCountdown();
      return;
    }
    strip.hidden = false;
    $('#schedText').textContent = info.next_run
      ? `下次定时签到：${info.next_run}（cron ${info.cron}）`
      : `定时已开启（cron ${info.cron}），尚未排程`;
    schedLeft = info.seconds_left;
    paintCountdown();
    if (schedTimer) clearInterval(schedTimer);
    schedTimer = setInterval(paintCountdown, 1000);
  } catch(e) { strip.hidden = true; }
}

async function loadTrend() {
  const box = $('#trendChart');
  if (!box) return;
  try {
    const data = await api.get('/api/logs/trend?days=7');
    const max = Math.max(1, ...data.map(d=>d.success + d.fail));
    box.innerHTML = data.map(d=>{
      const totalH = Math.round((d.success + d.fail) / max * 100);
      const okH = (d.success + d.fail) ? Math.round(d.success / (d.success + d.fail) * totalH) : 0;
      const failH = Math.max(0, totalH - okH);
      const title = `${d.day}：成功 ${d.success}，失败 ${d.fail}`;
      return `<div class="trend-col" title="${esc(title)}">
        <div class="trend-bars">
          <i class="tb-fail" style="height:${failH}%"></i>
          <i class="tb-ok" style="height:${okH}%"></i>
        </div>
        <span class="trend-lbl">${esc(d.label)}</span>
      </div>`;
    }).join('');
    const sum = data.reduce((a,d)=>a + d.success, 0);
    const hint = $('#trendHint');
    if (hint) hint.textContent = `近 7 天成功 ${sum} 次`;
  } catch(e) { box.innerHTML = '<div class="hint">趋势加载失败</div>'; }
}

async function loadQuote(refresh=false) {
  const box = $('#quoteBox');
  if (!box) return;
  try {
    const q = await api.get('/api/quote' + (refresh ? '?refresh=true' : ''));
    box.textContent = q.text || '—';
    const from = $('#quoteFrom');
    if (from) from.textContent = q.source ? '—— ' + q.source : '';
  } catch(e) { box.textContent = '每日一言加载失败'; }
}

function renderStats(stats, accounts) {
  const active = accounts.filter(a=>a.enabled);
  const okAcc = accounts.filter(a=>a.last_status==='success').length;
  $('#statGrid').innerHTML = [
    card('账号总数', accounts.length, 'acc', '个'),
    card('启用中', active.length, '', '个'),
    card('签到正常', okAcc, 'green', '个'),
    card('累计超话签到', stats.topics_signed || 0, 'green', '个'),
    card('成功率', stats.success_rate || 0, '', '%'),
    card('今日记录', stats.today || 0, '', '条'),
  ].join('');
  var gridEl = document.getElementById('statGrid');
  var stats2 = gridEl.querySelectorAll('.stat');
  for (var ri = 0; ri < stats2.length; ri++){ stats2[ri].classList.add('reveal','counting'); stats2[ri].style.setProperty('--reveal-i', ri); }
  observeNewReveal(gridEl);
}
function card(lbl, num, cls, suffix='') {
  return `<div class="stat ${cls}"><div class="num">${num}<span style="font-size:14px">${suffix}</span></div><div class="lbl">${lbl}</div></div>`;
}
function statusBadge(s) {
  const map = {success:['ok','✅'], partial:['warn','⚠️'], failed:['bad','❌'], running:['acc','🔄'], unknown:['gray','未知']};
  const [cls, lab] = map[s] || map.unknown;
  return `<span class="badge ${cls}">${lab} ${s==='success'?'成功':s==='partial'?'部分':s==='failed'?'失败':s==='running'?'运行中':'未知'}</span>`;
}
function renderRecentTasks(tasks) {
  const tb = $('#recentTasks tbody');
  tb.innerHTML = tasks.length ? tasks.map(t=>`
    <tr>
      <td><code>${t.task_id}</code></td>
      <td>${t.trigger_type==='schedule'?'⏰ 定时':'👆 手动'}</td>
      <td>${statusBadge(t.status)}</td>
      <td>${t.started_at}</td>
      <td>${t.finished_at||'—'}</td>
    </tr>`).join('') : '<tr><td colspan="5" style="color:var(--muted)">暂无任务记录</td></tr>';
}
function accountIdentity(a, strong = false) {
  const avatar = esc(a.avatar_url || '/default-avatar.svg');
  const name = esc(a.name || '未命名账号');
  const label = strong ? `<strong>${name}</strong>` : `<span>${name}</span>`;
  const image = '<' + 'img class="account-avatar" src="' + avatar + '" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src=\'/default-avatar.svg\'" />';
  return `<span class="account-identity">${image}${label}</span>`;
}

function renderDashAccounts(accounts) {
  const tb = $('#dashAccounts tbody');
  tb.innerHTML = accounts.length ? accounts.map(a=>`
    <tr>
      <td>${accountIdentity(a)}</td>
      <td>${statusBadge(a.last_status)}</td>
      <td>${a.last_checkin||'从未'}</td>
      <td style="white-space:normal;color:var(--muted)">${a.last_message||''}</td>
    </tr>`).join('') : '<tr><td colspan="4" style="color:var(--muted)">暂无账号，请到「账号管理」添加</td></tr>';
}
$('#btn-refresh-acc').onclick = loadDashboard;
const btnQuoteRefresh = $('#btn-quote-refresh');
if (btnQuoteRefresh) btnQuoteRefresh.onclick = ()=>loadQuote(true);
const btnQuotePush = $('#btn-quote-push');
if (btnQuotePush) btnQuotePush.onclick = async ()=>{
  toast('推送中…');
  try {
    const r = await api.post('/api/notify/quote', {});
    toast(r.ok ? '✅ 已推送到 TG' : '❌ 推送失败（检查 TG 配置）', r.ok?'good':'err');
  } catch(e){ toast('推送失败','err'); }
};

/* ===== 账号管理 ===== */
let editingId = null;
async function loadAccounts() {
  $('#accTable tbody').innerHTML = '<tr><td colspan="7">'+skeleton(3)+'</td></tr>';
  try {
    const accounts = await api.get('/api/accounts');
    window.__accounts = accounts;
    const tb = $('#accTable tbody');
    tb.innerHTML = accounts.length ? accounts.map(a=>`
      <tr data-id="${a.id}">
        <td><input type="checkbox" class="acc-check" data-id="${a.id}" /></td>
        <td>${accountIdentity(a, true)}</td>
        <td>${a.enabled?statusBadge('success')+' 启用':'<span class="badge gray">已停用</span>'} <span style="color:var(--muted)">·</span> ${statusBadge(a.last_status)}</td>
        <td>${cookieHealth(a)}</td>
        <td>${a.proxy_label ? '<span class="badge">'+esc(a.proxy_label)+'</span>' : (a.proxy ? '<span class="badge">'+esc(a.proxy)+'</span>' : '<span class="badge gray">直连</span>')}</td>
        <td>${a.last_checkin||'从未'}</td>
        <td class="acc-actions">
          <button class="btn btn-ghost btn-sm" data-action="toggle" data-id="${a.id}">${a.enabled?'停用':'启用'}</button>
          <button class="btn btn-ghost btn-sm" data-action="edit" data-id="${a.id}">编辑</button>
          <button class="btn btn-ghost btn-sm" data-action="verify" data-id="${a.id}">校验</button>
          <button class="btn btn-ghost btn-sm" data-action="renew" data-id="${a.id}">续签</button>
          <button class="btn btn-danger btn-sm" data-action="delete" data-id="${a.id}">删除</button>
        </td>
      </tr>`).join('') : '<tr><td colspan="7" style="color:var(--muted)">暂无账号</td></tr>';
    // Event delegation for account actions
    tb.onclick = function(e) {
      var btn = e.target.closest('button[data-action]');
      if (!btn) return;
      var id = parseInt(btn.dataset.id);
      var action = btn.dataset.action;
      if (action === 'toggle') toggleAccEnabled(id);
      else if (action === 'edit') openAccModal(id);
      else if (action === 'verify') verifyAcc(id);
      else if (action === 'renew') renewAcc(id, btn);
      else if (action === 'delete') delAcc(id);
    };
    $('#accCheckAll').checked = false;
    updateSelCount();
    $('#btn-checkin-selected').disabled = true;
    renderCookieOverview(accounts);
  } catch(e) { toast('加载账号失败', 'err'); }
}

function cookieHealth(a) {
  const labels = {healthy:'健康', expiring:'临期保活', expired:'已过期', network:'网络异常', error:'保活异常', unknown:'待校验'};
  const status = a.cookie_status || 'unknown';
  const expiry = a.cookie_expires_at ? '<small>至 '+esc(a.cookie_expires_at.slice(0,16))+'</small>' : '<small>'+esc(a.cookie_checked_at ? '校验 '+a.cookie_checked_at.slice(5,16) : '尚未校验')+'</small>';
  return '<span class="cookie-health '+esc(status)+'" title="'+esc(a.cookie_error || a.cookie_refreshed_at || '')+'"><i></i>'+(labels[status]||'待校验')+'</span>'+expiry;
}
function renderCookieOverview(accounts) {
  const healthy = accounts.filter(a=>a.cookie_status==='healthy').length;
  const attention = accounts.filter(a=>['expired','error','network','expiring'].includes(a.cookie_status)).length;
  $('#cookieOverview').innerHTML = '<span class="live-dot"></span><strong>Cookie 自动保活</strong><span>'+healthy+' 个健康 · '+attention+' 个需关注</span><small>网络异常自动退避重试，登录态失效时会通知</small>';
}
async function renewAcc(id, button) {
  await withButton(button, async () => {
    try { const r=await api.post(`/api/accounts/${id}/renew`, {}); toast(r.message, r.ok?'good':'err'); loadAccounts(); }
    catch(e) { toast(e.message||'续签失败','err'); }
  }, '续签中');
}

// ---------- 账号多选 + 批量操作 ----------
function getSelectedAccountIds() {
  return Array.from(document.querySelectorAll('.acc-check:checked')).map(c=>+c.dataset.id);
}
function updateSelCount() {
  const n = getSelectedAccountIds().length;
  $('#batchBar').hidden = n === 0;
  $('#selCount').textContent = n;
  $('#btn-checkin-selected').disabled = n === 0;
  const cbs = document.querySelectorAll('.acc-check');
  if (cbs.length) $('#accCheckAll').checked = cbs.length === Array.from(cbs).filter(c=>c.checked).length;
}
const accCheckAllEl = $('#accCheckAll');
const btnCheckinSel = $('#btn-checkin-selected');
if (accCheckAllEl) accCheckAllEl.addEventListener('change', e=>{
  document.querySelectorAll('.acc-check').forEach(c=>{ if(!c.disabled) c.checked = e.target.checked; });
  updateSelCount();
});
document.addEventListener('change', e=>{
  if (e.target.classList && e.target.classList.contains('acc-check')) updateSelCount();
});
const btnSelClear = $('#btn-sel-clear');
if (btnSelClear) btnSelClear.onclick = ()=>{ document.querySelectorAll('.acc-check').forEach(c=>c.checked=false); updateSelCount(); };

function batchSetEnabled(enabled) {
  const ids = getSelectedAccountIds();
  if (!ids.length) return;
  Promise.all(ids.map(id=>api.put('/api/accounts/'+id, {enabled}))).then(()=>{
    toast((enabled?'已启用':'已停用')+' '+ids.length+' 个账号', 'good');
    loadAccounts();
  }).catch(()=>toast('批量操作失败','err'));
}
const btnSelEnable = $('#btn-sel-enable'); if (btnSelEnable) btnSelEnable.onclick = ()=>batchSetEnabled(true);
const btnSelDisable = $('#btn-sel-disable'); if (btnSelDisable) btnSelDisable.onclick = ()=>batchSetEnabled(false);
if (btnCheckinSel) btnCheckinSel.onclick = ()=>{
  const ids = getSelectedAccountIds();
  if (!ids.length) { toast('请先勾选账号','err'); return; }
  const enabledIds = ids.filter(id => {
    const a = (window.__accounts || []).find(x => x.id === id);
    return a && !!a.enabled;
  });
  const skipped = ids.length - enabledIds.length;
  if (!enabledIds.length) {
    toast('选中的账号都已停用，请先点击「启用选中」', 'err');
    return;
  }
  startCheckin('/api/checkin/run-accounts', {account_ids: enabledIds}).then(r=>{
    toast((r.message || '已启动手动签到') + (skipped ? `，已跳过 ${skipped} 个停用账号` : ''), 'good');
  }).catch(e=>toast(e.message || '启动失败','err'));
};
async function toggleAccEnabled(id) {
  const a = (window.__accounts||[]).find(x=>x.id===id);
  if (!a) return;
  try {
    await api.put('/api/accounts/'+id, {enabled: !a.enabled});
    toast(a.enabled?'已停用自动签到':'已启用自动签到', 'good');
    loadAccounts();
  } catch(e){ toast('操作失败','err'); }
}
function esc(s) {
  if (s == null) return '';
  var str = String(s);
  // Fast path: nothing to escape
  if (!/[&<>"]/.test(str) && !/'/.test(str)) return str;
  return str.replace(/[&<>"']/g, function(c) {
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
  });
}

let accModal = (()=>{})();
async function populateProxySelect(sel, selectedId=null) {
  // v7.1：下拉用代理 id 作为值，不再把含密码的完整链接塞进 DOM
  let proxies = [];
  try {
    const list = await api.get('/api/proxies');
    proxies = list.filter(p=>p.enabled!==false).map(p => {
      const cc = p.geo_country_code || '';
      const flag = cc ? (String.fromCodePoint(0x1F1E6+cc.charCodeAt(0)-65, 0x1F1E6+cc.charCodeAt(1)-65)) : '🌐';
      const name = p.label || (p.geo_country ? p.geo_country+' '+(p.geo_region||'') : (p.ip||'节点'));
      return { id: p.id, label: `${flag} ${name}${p.ip?' ('+p.ip+':'+p.port+')':''}` };
    });
  } catch(e) { /* 忽略 */ }
  const cur = selectedId == null ? '' : String(selectedId);
  const opt = (v, t) => `<option value="${esc(v)}"${String(v)===cur?' selected':''}>${esc(t)}</option>`;
  sel.innerHTML = opt('', '自动 / 直连') + proxies.map(p => opt(p.id, p.label)).join('');
}

var accModalLoadPromise = null;
function openAccModal(id=null) {
  editingId = id;
  $('#accModalTitle').textContent = id ? '编辑账号' : '添加账号';
  $('#m-name').value = ''; $('#m-cookie').value = ''; $('#m-remark').value = '';
  $('#m-enabled').checked = true;
  populateProxySelect($('#m-proxy'), null);
  accountTopicsCache = [];
  $('#m-topic-checkboxes').innerHTML = '';
  $('#m-topic-status').textContent = '加载中…';
  $('#m-topic-status').className = '';
  if (id) {
    accModalLoadPromise = api.get('/api/accounts/'+id).then(a=>{
      $('#m-name').value = a.name;
      $('#m-cookie').value = '';
      $('#m-cookie').placeholder = '留空保留现有 Cookie；填写新值以替换';
      $('#m-remark').value = a.remark||'';
      $('#m-enabled').checked = !!a.enabled;
      populateProxySelect($('#m-proxy'), a.proxy_id ?? null);
      loadAccountTopicsForEdit(id);
    });
  }
  $('#accModal').hidden = false; document.body.classList.add('modal-open');
}
$('#btn-add-acc').onclick = () => openAccModal();
$('#accModalClose').onclick = $('#accModalCancel').onclick = ()=> {
  $('#accModal').hidden = true;
  document.body.classList.remove('modal-open');
  editingId = null;
  accountTopicsCache = [];
};
// Modal backdrop click-to-close
document.addEventListener('click', function(e) {
  if (e.target.classList.contains('modal-mask') && !e.target.hidden) {
    e.target.hidden = true;
    document.body.classList.remove('modal-open');
  }
});
$('#accModalSave').onclick = async () => {
  if (accModalLoadPromise) await accModalLoadPromise;
  const body = {
    name: $('#m-name').value.trim() || '未命名账号',
    cookie_raw: $('#m-cookie').value.trim(),
    remark: $('#m-remark').value.trim(),
    enabled: $('#m-enabled').checked,
    proxy_id: $('#m-proxy').value ? +$('#m-proxy').value : 0,
  };
  try {
    if (editingId) await api.put('/api/accounts/'+editingId, body);
    else await api.post('/api/accounts', body);
    toast('保存成功', 'good');
    $('#accModal').hidden = true;
    document.body.classList.remove('modal-open');
    loadAccounts(); loadDashboard();
  } catch(e){ toast('保存失败', 'err'); }
};
async function delAcc(id) {
  if (!confirm('确定删除该账号？其签到日志会保留。')) return;
  try { await api.del('/api/accounts/'+id); toast('已删除','good'); loadAccounts(); loadDashboard(); }
  catch(e){ toast('删除失败','err'); }
}
async function verifyAcc(id) {
  toast('校验中…');
  try {
    const r = await api.post(`/api/accounts/${id}/verify`, {});
    toast(r.valid ? '✅ Cookie 有效' : '❌ ' + r.message, r.valid?'good':'err');
  } catch(e){ toast('校验失败','err'); }
}

/* ===== v1.2.0：账号选超话弹窗 ===== */
let topicEditingId = 0;
let topicCache = [];      // 当前账号拉到的全量超话（未保存的选择）
let topicSaved = [];      // 已保存的选择（用于初始化 checkbox）
let topicDirty = false;

function openTopicModal(id) {
  topicEditingId = id;
  topicCache = [];
  topicSaved = [];
  topicDirty = false;
  $('#topicModalTitle').textContent = `选超话 · 账号 #${id}`;
  $('#topicSearch').value = '';
  $('#topicList').innerHTML = '<div class="hint" style="padding:30px;text-align:center;color:var(--muted)">点击「拉取列表」从微博拉取关注超话</div>';
  $('#topicModalHint').textContent = `账号 #${id} · 点击「拉取列表」开始`;
  $('#topicModalCount').textContent = '';
  $('#topicModal').hidden = false;
}

function closeTopicModal() {
  if (topicDirty && !confirm('修改未保存，确定关闭？')) return;
  $('#topicModal').hidden = true;
}

async function fetchTopics() {
  if (!topicEditingId) return;
  toast('拉取中…');
  try {
    const r = await api.post(`/api/accounts/${topicEditingId}/topics/refresh`);
    topicCache = r.topics || [];
    topicSaved = JSON.parse(JSON.stringify(topicCache)); // 备份作为变更对比
    renderTopicList();
    $('#topicModalHint').textContent = `账号 #${topicEditingId} · 共 ${r.total} 个超话（今日已签 ${r.done_count}）`;
    toast(`拉取到 ${r.total} 个超话`, 'good');
  } catch(e) {
    toast(e.message || '拉取失败（检查 Cookie/代理）', 'err');
  }
}

function renderTopicList() {
  const kw = (($('#topicSearch')||{}).value || '').trim().toLowerCase();
  const list = topicCache.filter(t => !kw || (t.name||'').toLowerCase().includes(kw));
  if (!list.length) {
    $('#topicList').innerHTML = '<div class="hint" style="padding:30px;text-align:center;color:var(--muted)">没有匹配的超话</div>';
    $('#topicModalCount').textContent = '';
    return;
  }
  $('#topicList').innerHTML = list.map((t, i) => {
    const statusCls = t.last_status === 'ok' ? 'ok' : t.last_status === 'fail' ? 'bad' : 'done';
    const statusText = t.done ? '今日已签'
      : t.last_status === 'ok' ? '上次 ✔'
      : t.last_status === 'fail' ? '上次 ✘'
      : '新';
    const cb = `<input type="checkbox" data-idx="${topicCache.indexOf(t)}" ${t.enabled?'checked':''} />`;
    return `<label class="topic-row">
      ${cb}
      <span class="topic-name">${esc(t.name||'未命名')}</span>
      <span class="topic-meta"><span class="topic-status ${statusCls}">${statusText}</span></span>
    </label>`;
  }).join('');
  const total = topicCache.length;
  const en = topicCache.filter(t => t.enabled).length;
  $('#topicModalCount').textContent = `已选 ${en} / ${total}`;
}

function setAllEnabled(val) {
  topicCache.forEach(t => { t.enabled = !!val; });
  renderTopicList();
  topicDirty = true;
}

async function saveTopics() {
  if (!topicEditingId) return;
  if (!topicCache.length) {
    toast('请先拉取列表', 'err');
    return;
  }
  try {
    const r = await api.post(`/api/accounts/${topicEditingId}/topics/save-all`,
                              { topics: topicCache });
    toast(`已保存（${r.enabled_count}/${r.count} 启用）`, 'good');
    topicDirty = false;
    $('#topicModal').hidden = true;
  } catch(e) {
    toast('保存失败：' + (e.message || ''), 'err');
  }
}

const btnTopicsFetch = $('#btn-topics-fetch');
if (btnTopicsFetch) btnTopicsFetch.onclick = fetchTopics;
const btnTopicsAll = $('#btn-topics-all');
if (btnTopicsAll) btnTopicsAll.onclick = () => setAllEnabled(true);
const btnTopicsNone = $('#btn-topics-none');
if (btnTopicsNone) btnTopicsNone.onclick = () => setAllEnabled(false);
const btnTopicSave = $('#topicModalSave');
if (btnTopicSave) btnTopicSave.onclick = saveTopics;
const btnTopicCancel = $('#topicModalCancel');
if (btnTopicCancel) btnTopicCancel.onclick = closeTopicModal;
const btnTopicClose = $('#topicModalClose');
if (btnTopicClose) btnTopicClose.onclick = closeTopicModal;
const topicSearchEl = $('#topicSearch');
if (topicSearchEl) topicSearchEl.addEventListener('input', renderTopicList);
// 委托：点击 checkbox 同步到 topicCache
const topicListEl = $('#topicList');
if (topicListEl) topicListEl.addEventListener('change', e => {
  const cb = e.target.closest('input[type=checkbox][data-idx]');
  if (!cb) return;
  const idx = +cb.dataset.idx;
  if (topicCache[idx]) {
    topicCache[idx].enabled = cb.checked;
    topicDirty = true;
    const total = topicCache.length;
    const en = topicCache.filter(t => t.enabled).length;
    $('#topicModalCount').textContent = `已选 ${en} / ${total}`;
  }
});

/* ===== 代理管理 ===== */
let editingProxyId = null;
function flagEmoji(cc) {
  if (!cc || cc.length !== 2) return '🌐';
  const ccU = cc.toUpperCase();
  return String.fromCodePoint(0x1F1E6 + ccU.charCodeAt(0) - 65, 0x1F1E6 + ccU.charCodeAt(1) - 65);
}
function proxyTestHtml(p) {
  if (!p || !p.last_test) return '<span class="ptest-idle">尚未测速</span>';
  var cls = p.last_test === 'ok' ? 't-ok' : 't-bad';
  var icon = p.last_test === 'ok' ? '●' : '●';
  var latency = Number(p.last_latency_ms || 0);
  var detail = p.last_test_message || (p.last_test === 'ok' ? '测试成功' : '测试失败');
  var tested = p.last_test_at ? ' · ' + esc(String(p.last_test_at).slice(5,16)) : '';
  var latencyStr = latency && String(detail).indexOf('ms') < 1 ? ' · ' + latency + ' ms' : '';
  return '<span class="' + cls + '">' + icon + ' ' + esc(detail || '') + latencyStr + tested + '</span>';
}

async function loadProxies() {
  try {
    const list = await api.get('/api/proxies');
    $('#proxyListHint').textContent = list.length ? '' : '添加后，账号管理里可为每个账号指定对应代理（不同节点并行签到）。';
    const proxyBox = $('#proxyList');
    if (!list.length) {
      proxyBox.innerHTML = '<div style="color:var(--muted);padding:16px;text-align:center">尚未添加代理节点，点击「＋ 添加代理」</div>';
      return;
    }
    proxyBox.innerHTML = list.map(p => {
      const flag = flagEmoji(p.geo_country_code);
      const host = p.ip || ((p.url||'').replace(/socks5.*@/,'').replace(/^socks5:\/\//,''));
      const has = p.ip || (p.url||'').includes('socks5');
      const geoHtml = p.geo_country ? `<div class="proxy-geo-line">${flag} ${esc(p.geo_country)} ${esc(p.geo_region||'')}${p.geo_ip?' · '+esc(p.geo_ip):''}</div>` : (has ? '<div class="proxy-geo-line"><span class="badge gray">归属地未识别</span></div>' : '');
      return `<div class="proxy-card ${p.enabled===false?'proxy-disabled':''}" data-id="${p.id}">
        <div class="proxy-top">
          <div class="proxy-flag">${flag}</div>
          <div class="proxy-main">
            <div class="proxy-name">${esc(p.label || (p.geo_country? p.geo_country+' '+p.geo_region : host))} ${p.enabled===false?'<span class="badge gray">停用</span>':''}</div>
            <div class="proxy-meta">${esc(has? host : '请编辑补全')}${p.port?':'+p.port:''}</div>
          </div>
          <div class="proxy-actions">
            <button class="btn btn-ghost btn-sm" data-action="proxy-test" data-id="${p.id}">测试</button>
            <button class="btn btn-ghost btn-sm" data-action="proxy-edit" data-id="${p.id}">编辑</button>
            <button class="btn btn-danger btn-sm" data-action="proxy-delete" data-id="${p.id}">删除</button>
          </div>
        </div>
        ${geoHtml}
        <div class="proxy-test" id="ptest-${p.id}">${proxyTestHtml(p)}</div>
      </div>`;
    }).join('');
  } catch(e){ toast('加载代理失败','err'); }
  // Event delegation for proxy actions
  var proxyListBox = $('#proxyList');
  if (proxyListBox) {
    proxyListBox.onclick = function(e) {
      var btn = e.target.closest('button[data-action]');
      if (!btn) return;
      var id = parseInt(btn.dataset.id);
      var action = btn.dataset.action;
      if (action === 'proxy-test') testProxy(id);
      else if (action === 'proxy-edit') openProxyModal(id);
      else if (action === 'proxy-delete') delProxy(id);
    };
  }
}

function openProxyModal(id=null) {
  editingProxyId = id;
  $('#proxyModalTitle').textContent = id ? '编辑代理' : '添加代理';
  ['p-url','p-ip','p-port','p-user','p-pwd','p-label'].forEach(i=> $('#'+i).value='');
  $('#p-geo').innerHTML=''; $('#p-geo-status').textContent='';
  const pwd = $('#p-pwd');
  pwd.placeholder = id ? '留空表示不修改' : '';
  if (id) {
    api.get('/api/proxies').then(list=>{
      const p = list.find(x=>x.id===id);
      if (!p) return;
      if (p.ip) $('#p-ip').value = p.ip;
      if (p.port) $('#p-port').value = p.port;
      if (p.username) $('#p-user').value = p.username;
      if (p.label) $('#p-label').value = p.label;
      $('#p-geo').innerHTML = p.geo_country ? `<div class="geo-preview-item">${flagEmoji(p.geo_country_code)} ${esc(p.geo_country)} ${esc(p.geo_region||'')}</div>` : '';
    });
  }
  $('#proxyModal').hidden = false; document.body.classList.add('modal-open');
}
$('#btn-proxy-add').onclick = () => openProxyModal();
$('#proxyModalClose').onclick = $('#proxyModalCancel').onclick = ()=> $('#proxyModal').hidden = true;

$('#p-url').oninput = () => {
  const url = $('#p-url').value.trim();
  if (!url.includes('socks5://')) return;
  // 使用更宽松的解析：支持 user:pass@host:port 格式
  const m = url.match(/socks5:\/\/(?:([^:@\/]+):([^@\/]*))?@?([^:\/\s]+):(\d+)/);
  if (m) {
    $('#p-ip').value = m[3]; $('#p-port').value = m[4];
    if (m[1]) $('#p-user').value = decodeURIComponent(m[1]);
    if (m[2]) $('#p-pwd').value = decodeURIComponent(m[2]);
    $('#p-geo-status').textContent = '已解析，点「识别归属地」…';
  }
};
$('#btn-p-detect').onclick = async () => {
  const st = $('#p-geo-status');
  // v7.2：编辑已有代理且没重新填密码时，用 proxy_id 让服务端拿真实链接去探测。
  // 否则表单拼出的链接缺认证信息，代理会直接拒绝，表现为“识别异常”。
  const body = {};
  const pw = $('#p-pwd').value.trim();
  if (editingProxyId && !pw) {
    body.proxy_id = editingProxyId;
  } else {
    const url = buildProxyUrlFromForm() || $('#p-url').value.trim();
    if (!url) { toast('请填写 IP 或链接', 'err'); return; }
    body.url = url;
  }
  st.textContent = '识别中…';
  try {
    const r = await api.post('/api/proxies/detect', body);
    if (r.ok) {
      $('#p-geo').innerHTML = `<div class="geo-preview-item">${flagEmoji(r.country_code)} ${esc(r.country)} ${esc(r.region||'')}（${esc(r.ip)}）</div>`;
      st.textContent = '✅ 识别成功' + (r.latency_ms ? `（${r.latency_ms} ms）` : '');
    } else { $('#p-geo').innerHTML=''; st.textContent = '❌ ' + (r.message||'识别失败'); }
  } catch(e){ st.textContent = '❌ '+e.message; }
};
function buildProxyUrlFromForm() {
  const ip=$('#p-ip').value.trim(), port=$('#p-port').value.trim();
  if (!ip || !port) return '';
  const u=$('#p-user').value.trim(), pw=$('#p-pwd').value.trim();
  return 'socks5://'+(u?encodeURIComponent(u)+(pw?':'+encodeURIComponent(pw):'')+'@':'')+ip+':'+port;
}
$('#proxyModalSave').onclick = async () => {
  const ip = $('#p-ip').value.trim(), port = $('#p-port').value.trim();
  const pw = $('#p-pwd').value.trim();
  const pasted = $('#p-url').value.trim();
  const body = { label: $('#p-label').value.trim() };
  if (editingProxyId && !pw && !pasted) {
    // 只改名称/IP/端口/用户名：不传 url，服务端保留原有密码
    if (ip) body.ip = ip;
    if (port) body.port = +port;
    const u = $('#p-user').value.trim();
    if (u) body.username = u;
    if (!ip && !port) { /* 仅改名，什么都不用带 */ }
  } else {
    const url = buildProxyUrlFromForm() || pasted;
    if (!url) { toast('请填写 IP/端口 或 完整链接', 'err'); return; }
    body.url = url;
  }
  try {
    if (editingProxyId) await api.put('/api/proxies/'+editingProxyId, body);
    else await api.post('/api/proxies', body);
    $('#proxyModal').hidden = true;
  document.body.classList.remove('modal-open');
    toast('保存成功', 'good');
    loadProxies();
  } catch(e){ toast('保存失败：'+e.message, 'err'); }
};
async function delProxy(id) {
  if (!confirm('确定删除该代理？')) return;
  try { await api.del('/api/proxies/'+id); toast('已删除','good'); loadProxies(); }
  catch(e){ toast('删除失败','err'); }
}
async function testProxy(id) {
  const el = $('#ptest-'+id);
  const btn = document.querySelector(`button[data-action="proxy-test"][data-id="${id}"]`);
  if (el) el.innerHTML = '<span class="ptest-running"><i></i> 正在测速…</span>';
  if (btn) { btn.disabled = true; btn.textContent = '测速中'; }
  try {
    const r = await api.post('/api/proxies/'+id+'/test', {});
    if (el) el.innerHTML = `<span class="${r.ok?'t-ok':'t-bad'}">${r.ok?'●':'●'} ${esc(r.message)} · 已保存</span>`;
  } catch(e) {
    if(el) el.innerHTML = `<span class="t-bad">● 测试失败：${esc(e.message || '网络错误')}</span>`;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '测试'; }
  }
}
$('#btn-proxy-test-all').onclick = async () => {
  const btn = $('#btn-proxy-test-all');
  try {
    const list = await api.get('/api/proxies');
    btn.disabled = true; btn.textContent = `测速中 0/${list.length}`;
    for (let i=0; i<list.length; i++) {
      btn.textContent = `测速中 ${i+1}/${list.length}`;
      await testProxy(list[i].id);
    }
    btn.textContent = '🧪 测试全部';
    btn.disabled = false;
  } catch(e) { btn.textContent = '🧪 测试全部'; btn.disabled = false; toast('批量测速失败','err'); }
};

/* ===== 扫码登录添加账号 ===== */
let qrId = null, qrTimer = null, qrImporting = false;
const qrModal = $('#qrModal');

function qrOpen() {
  qrModal.hidden = false;
  document.body.classList.add('modal-open');
  qrTimer && clearInterval(qrTimer);
  loadQr();
}
function qrClose() {
  qrModal.hidden = true;
  document.body.classList.remove('modal-open');
  if (qrTimer) { clearTimeout(qrTimer); qrTimer = null; }
  qrId = null;
  qrImporting = false;
  $('#qrImage').src = '';
  $('#qrBox').classList.remove('loading');
  $('#qrLoading').hidden = true;
  $('#qrStatus').textContent = '正在获取二维码…';
  $('#qrStatus').className = 'qr-status';
}
async function loadQr() {
  qrTimer && clearTimeout(qrTimer);
  qrId = null;
  qrImporting = false;
  $('#qrStatus').textContent = '正在获取二维码…';
  $('#qrStatus').className = 'qr-status';
  $('#qrImportBtn').disabled = true;
  $('#qrImportBtn').textContent = '等待扫码';
  $('#qrRefresh').disabled = true;
  $('#qrName').value = '';
  $('#qrImage').src = '';
  $('#qrBox').classList.add('loading');
  $('#qrLoading').hidden = false;
  try {
    const d = await api.post('/api/accounts/qr/start', {});
    if (!d.session_id) throw new Error('二维码会话创建失败');
    qrId = d.session_id;
    // 优先使用后端渲染的 base64 二维码，避免外链防盗链导致无法显示。
    if (d.image_b64) {
      $('#qrImage').src = 'data:image/png;base64,' + d.image_b64;
    } else if (d.image) {
      $('#qrImage').src = d.image;
    } else {
      throw new Error('二维码数据为空');
    }
    $('#qrBox').classList.remove('loading');
    $('#qrLoading').hidden = true;
    $('#qrStatus').textContent = '请使用微博 App 扫码';
    $('#qrRefresh').disabled = false;
    startQrPoll();
  } catch(e) {
    $('#qrBox').classList.remove('loading');
    $('#qrLoading').hidden = true;
    $('#qrStatus').textContent = '获取二维码失败：' + e.message;
    $('#qrStatus').className = 'qr-status bad';
    $('#qrRefresh').disabled = false;
    $('#qrImportBtn').textContent = '获取失败';
    toast('获取二维码失败', 'err');
  }
}
function startQrPoll() {
  qrTimer && clearTimeout(qrTimer);
  let statusSpeed = 2000;
  const tick = async () => {
    if (!qrId || qrImporting || qrModal.hidden) return;
    try {
      const st = await api.get('/api/accounts/qr/' + encodeURIComponent(qrId) + '/status');
      const message = String(st.message || '');
      if (st.status === 'waiting' && message.includes('已扫码')) {
        $('#qrStatus').textContent = '✅ 已扫码，请在手机上确认';
        $('#qrStatus').className = 'qr-status success';
        $('#qrImportBtn').disabled = true;
        $('#qrImportBtn').textContent = '等待确认';
        statusSpeed = 400;
      } else if (st.status === 'waiting') {
        $('#qrStatus').textContent = message || '等待扫码…';
        $('#qrStatus').className = 'qr-status';
        $('#qrImportBtn').disabled = true;
        $('#qrImportBtn').textContent = '等待扫码';
        statusSpeed = 2000;
      } else if (st.status === 'confirmed') {
        qrTimer && clearTimeout(qrTimer);
        $('#qrStatus').textContent = '✅ 登录成功，正在获取昵称并导入…';
        $('#qrStatus').className = 'qr-status success';
        $('#qrImportBtn').disabled = true;
        $('#qrImportBtn').textContent = '正在导入';
        await doQrImport();
        return;
      } else if (st.status === 'expired' || st.status === 'failed') {
        $('#qrStatus').textContent = message || '二维码已失效，请重新获取';
        $('#qrStatus').className = 'qr-status bad';
        $('#qrImportBtn').disabled = true;
        $('#qrImportBtn').textContent = '二维码已失效';
        return;
      } else {
        $('#qrStatus').textContent = message || '正在确认扫码状态…';
        $('#qrStatus').className = st.status === 'error' ? 'qr-status bad' : 'qr-status';
      }
    } catch(e) {
      $('#qrStatus').textContent = '网络波动，正在自动重试…';
      $('#qrStatus').className = 'qr-status';
      statusSpeed = 2000;
    }
    qrTimer = setTimeout(tick, statusSpeed);
  };
  tick();
}
async function doQrImport() {
  if (!qrId || qrImporting) return;
  qrImporting = true;
  const btn = $('#qrImportBtn');
  btn.disabled = true;
  btn.textContent = '正在获取昵称…';
  try {
    const r = await api.post('/api/accounts/qr/finish', {
      session_id: qrId,
      name: $('#qrName').value.trim()
    });
    toast(r.updated ? '✅ 已覆盖同微博号的原账号：' + r.name : '✅ 账号已导入：' + r.name, 'good');
    qrClose();
    await Promise.all([loadAccounts(), loadDashboard()]);
  } catch(e) {
    toast('自动导入失败：' + e.message, 'err');
    $('#qrStatus').textContent = '导入失败：' + e.message;
    $('#qrStatus').className = 'qr-status bad';
    btn.disabled = false;
    btn.textContent = '重试导入';
  } finally {
    qrImporting = false;
  }
}
$('#btn-qr-add').onclick = qrOpen;
$('#qrModalClose').onclick = qrClose;
$('#qrRefresh').onclick = () => { qrTimer && clearTimeout(qrTimer); loadQr(); };
$('#qrImportBtn').onclick = doQrImport;

/* ===== 批量导入 ===== */
let batchImportModal = (()=>{})();
$('#btn-batch-import').onclick = () => {
  $('#batchImportModal').hidden = false; document.body.classList.add('modal-open');
  $('#batchImportContent').value = '';
  $('#batchImportResult').innerHTML = '';
  $('#batchImportModalSave').disabled = false;
};
$('#batchImportModalClose').onclick = $('#batchImportModalCancel').onclick = () => {
  $('#batchImportModal').hidden = true;
  document.body.classList.remove('modal-open');
  $('#batchImportContent').value = '';
  $('#batchImportResult').innerHTML = '';
};
$('#batchImportModalSave').onclick = async () => {
  const content = $('#batchImportContent').value.trim();
  if (!content) { toast('请输入账号数据', 'err'); return; }
  const btn = $('#batchImportModalSave');
  btn.disabled = true; const old = btn.textContent; btn.textContent = '导入中…';
  try {
    const r = await api.post('/api/accounts/batch-import', { content });
    let html = `<b style="color:var(--green)">✅ 成功导入 ${r.added} 个账号</b>`;
    if (r.skipped) html += `，跳过 ${r.skipped} 个`;
    if (r.errors && r.errors.length) {
      html += '<ul style="text-align:left;max-height:120px;overflow-y:auto;margin:6px 0 0">';
      r.errors.slice(0, 10).forEach(e => { html += `<li style="color:var(--red);font-size:12px">${esc(e)}</li>`; });
      if (r.errors.length > 10) html += `<li style="color:var(--muted);font-size:12px">…还有 ${r.errors.length - 10} 条</li>`;
      html += '</ul>';
    }
    $('#batchImportResult').innerHTML = html;
    if (r.added > 0) {
      setTimeout(() => { $('#batchImportModal').hidden = true; loadAccounts(); loadDashboard(); }, 1500);
    }
  } catch(e) { toast('导入失败', 'err'); }
  finally { btn.disabled = false; btn.textContent = old; }
};

/* ===== 导出/导入 JSON ===== */
$('#btn-export').onclick = async () => {
  try {
    const data = await api.get('/api/accounts/export');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `weibo-accounts-${new Date().toISOString().slice(0,10)}.json`;
    document.body.appendChild(a); a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast(`已导出 ${data.count} 个账号`, 'ok');
  } catch(e) { toast('导出失败', 'err'); }
};

let importData = null;
$('#btn-import').onclick = () => {
  importData = null;
  $('#importFile').value = '';
  $('#importResult').innerHTML = '';
  $('#importModalSave').disabled = true;
  $('#importModal').hidden = false; document.body.classList.add('modal-open');
};
$('#importModalClose').onclick = $('#importModalCancel').onclick = () => {
  $('#importModal').hidden = true;
  document.body.classList.remove('modal-open');
  importData = null;
  $('#importFile').value = '';
  $('#importResult').innerHTML = '';
};
$('#importFile').onchange = (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    try {
      const data = JSON.parse(ev.target.result);
      if (!data.accounts || !Array.isArray(data.accounts)) {
        $('#importResult').innerHTML = '<span style="color:var(--red)">JSON 格式错误：需要 accounts 数组</span>';
        $('#importModalSave').disabled = true;
        return;
      }
      importData = data.accounts;
      $('#importResult').innerHTML = `<span style="color:var(--green)">✓ 检测到 ${data.accounts.length} 个账号，准备导入</span>`;
      $('#importModalSave').disabled = false;
    } catch(err) {
      $('#importResult').innerHTML = '<span style="color:var(--red)">JSON 解析失败</span>';
      $('#importModalSave').disabled = true;
    }
  };
  reader.readAsText(file);
};
$('#importModalSave').onclick = async () => {
  if (!importData) return;
  const btn = $('#importModalSave');
  btn.disabled = true; const old = btn.textContent; btn.textContent = '导入中…';
  try {
    const r = await api.post('/api/accounts/import', { accounts: importData, overwrite: false });
    let html = `<b style="color:var(--green)">✅ 导入完成：新增 ${r.added}，更新 ${r.updated}，跳过 ${r.skipped}</b>`;
    if (r.errors && r.errors.length) {
      html += '<ul style="text-align:left;max-height:120px;overflow-y:auto;margin:6px 0 0">';
      r.errors.slice(0, 10).forEach(e => { html += `<li style="color:var(--red);font-size:12px">${esc(e)}</li>`; });
      if (r.errors.length > 10) html += `<li style="color:var(--muted);font-size:12px">…还有 ${r.errors.length - 10} 条</li>`;
      html += '</ul>';
    }
    $('#importResult').innerHTML = html;
    if (r.added > 0 || r.updated > 0) {
      loadAccounts();
      loadDashboard();
    }
  } catch(e) { toast('导入失败', 'err'); }
  finally { btn.disabled = false; btn.textContent = old; }
};

/* ===== 日志 ===== */
let logCache = [];
let logTotal = 0;
let logOffset = 0;
const LOG_PAGE_SIZE = 100;

async function loadLogs(reset = true) {
  if (reset) {
    logOffset = 0;
    logCache = [];
    $('#logList').innerHTML = '<div style="color:var(--muted);padding:16px">加载中…</div>';
  }
  try {
    const data = await api.get(`/api/logs/paginated?limit=${LOG_PAGE_SIZE}&offset=${logOffset}`);
    logCache = logCache.concat(data.items);
    logTotal = data.total;
    logOffset += data.items.length;
    renderLogs();
  } catch(e){ toast('加载日志失败','err'); }
}

function renderLogs() {
  const list = $('#logList');
  if (!list) return;
  const kw = (($('#logSearch')||{}).value || '').trim().toLowerCase();
  const st = ($('#logFilter')||{}).value || '';
  const rows = (logCache||[]).filter(l => {
    if (st && l.status !== st) return false;
    if (!kw) return true;
    // v1.2.0：允许超话名也参与搜索。
    const hay = ((l.account_name||'') + ' ' + (l.message||'') + ' ' +
                 (l.detail||[]).map(d => d.name || '').join(' ')).toLowerCase();
    return hay.includes(kw);
  });
  const countBox = $('#logCount');
  // "加载更多"按钮：先创建 DOM，再绑定事件（不依赖 logOffset 状态）
  var hasFilter = kw || st; var showMoreBtn = logOffset < logTotal && !hasFilter; if (countBox) {
    var moreBtn = showMoreBtn ? ' · <button class="btn btn-ghost btn-sm" id="btn-load-more">加载更多</button>' : '';
    countBox.innerHTML = '共 ' + logTotal + ' 条，当前显示 ' + rows.length + ' 条' + moreBtn;
    var loadMoreBtn = document.getElementById('btn-load-more');
    if (loadMoreBtn) {
      loadMoreBtn.addEventListener('click', function() {
        loadLogs(false);
      });
    }
  }
  if (!rows.length) {
    list.innerHTML = '<div style="color:var(--muted);padding:20px">' + (logTotal ? '没有匹配的日志' : '暂无签到日志') + '</div>';
    return;
  }
  list.innerHTML = rows.map(l => {
    const t = (l.created_at||'').slice(5,16);
    const badge = l.status==='success' ? '<span class="badge ok">成功</span>'
            : l.status==='failed' ? '<span class="badge bad">失败</span>'
            : '<span class="badge warn">部分</span>';
    const cnt = (l.success!=null && l.total!=null) ? '<span class="log-count">'+l.success+'/'+l.total+'</span>' : '';
    const ch = l.channel ? '<span class="log-chan">'+esc(l.channel)+'</span>' : '';
    const msg = l.message ? '<span class="log-msg">'+esc(l.message)+'</span>' : '';
    // v1.2.0：渲染具体超话名。失败详情才出现（成功项跳过项不展开）。
    const detail = Array.isArray(l.detail) ? l.detail : [];
    const hasFails = detail.some(d => !d.success);
    const expandId = `log-detail-${l.id}`;
    const detailHtml = detail.length ? (
      hasFails
        ? `<div class="log-detail" id="${expandId}">` +
            detail.map(d => {
              const cls = d.success ? 'ok' : 'bad';
              const ico = d.success ? '✔' : '✘';
              return `<span class="tag ${cls}" title="${esc(d.message||'')}">${ico} <b>${esc(d.name||'未知名')}</b></span>`;
            }).join('') +
          `</div>`
        : `<div class="log-detail" id="${expandId}">` +
            `<span class="tag ok"><b>${detail.length} 个超话全部签到成功</b></span>` +
          `</div>`
    ) : '';
    const toggle = detail.length
      ? `<button class="log-toggle" onclick="toggleLogDetail('${expandId}', this)" aria-expanded="${hasFails ? 'true' : 'false'}">${hasFails ? '▼' : '▶'}</button>`
      : '';
    return '<div class="log-simple' + (hasFails ? ' has-fail' : '') + '">' +
      '<span class="log-simple-time">'+esc(t)+'</span>' +
      toggle +
      '<span class="log-simple-name">'+esc(l.account_name||'')+'</span>' +
      badge + cnt + ch + msg +
    '</div>' + detailHtml;
  }).join('');
}

// v1.2.0：折叠/展开某行超话详情。
function toggleLogDetail(id, btn) {
  const el = document.getElementById(id);
  if (!el) return;
  const hidden = el.style.display === 'none';
  el.style.display = hidden ? '' : 'none';
  btn.setAttribute('aria-expanded', hidden ? 'true' : 'false');
  btn.textContent = hidden ? '▼' : '▶';
}
const btnRefreshLogs = $('#btn-refresh-logs');
if (btnRefreshLogs) btnRefreshLogs.onclick = loadLogs;
const logSearchEl = $('#logSearch');
if (logSearchEl) logSearchEl.addEventListener('input', renderLogs);
const logFilterEl = $('#logFilter');
if (logFilterEl) logFilterEl.addEventListener('change', renderLogs);
const btnClearLogs = $('#btn-clear-logs');
if (btnClearLogs) btnClearLogs.onclick = async () => {
  if (!confirm('确定清空全部签到日志？此操作不可恢复。')) return;
  try {
    const r = await api.del('/api/logs');
    toast('已清空 ' + (r.removed||0) + ' 条日志', 'good');
    loadLogs(); loadDashboard();
  } catch(e){ toast('清空失败','err'); }
};

/* ===== 设置 ===== */
let settingsCache = {};
async function loadSettings() {
  try {
    settingsCache = await api.get('/api/settings');
    setVal('s-tg_enabled', settingsCache.tg_enabled==='1');
    $('#s-tg_bot_token').value = settingsCache.tg_bot_token||'';
    $('#s-tg_user_id').value = settingsCache.tg_user_id||'';
    setVal('s-schedule_enabled', settingsCache.schedule_enabled==='1');
    $('#s-schedule_cron').value = settingsCache.schedule_cron||'0 7 * * *';
    setVal('s-anti_ban_enabled', settingsCache.anti_ban_enabled==='1');
    $('#s-anti_ban_wait_min').value = settingsCache.anti_ban_wait_min||'120';
    $('#s-anti_ban_wait_max').value = settingsCache.anti_ban_wait_max||'300';
    $('#s-anti_ban_window_hour').value = settingsCache.anti_ban_window_hour||'7';
    setVal('s-proxy_force', settingsCache.proxy_force==='1');
    setVal('s-proxy_fallback', settingsCache.proxy_fallback!=='0');
    $('#s-checkin_delay_min').value = settingsCache.checkin_delay_min||'3';
    $('#s-checkin_delay_max').value = settingsCache.checkin_delay_max||'8';
    setVal('s-tg_quote_enabled', settingsCache.tg_quote_enabled!=='0');
    setVal('s-tg_only_on_change', settingsCache.tg_only_on_change==='1');
    setVal('s-tg_silent', settingsCache.tg_silent==='1');
    const retEl = $('#s-log_retention_days');
    if (retEl) retEl.value = settingsCache.log_retention_days||'30';
    // 1.3.0 AI
    $('#s-ai_base_url').value = settingsCache.ai_base_url||'';
    $('#s-ai_api_key').value = settingsCache.ai_api_key||'';
    $('#s-ai_model').value = settingsCache.ai_model||'gpt-4o-mini';
    // 每日超话推送
    setVal('s-topics_daily_push', settingsCache.topics_daily_push==='1');
    $('#s-topics_daily_push_cron').value = settingsCache.topics_daily_push_cron||'0 8 * * *';
    // 签到后自动刷新超话
    setVal('s-auto_refresh_topics', settingsCache.auto_refresh_topics==='1');
    setVal('s-cookie_auto_refresh', settingsCache.cookie_auto_refresh!=='0');
    $('#s-cookie_refresh_interval_hours').value = settingsCache.cookie_refresh_interval_hours||'12';
    $('#s-cookie_renew_before_days').value = settingsCache.cookie_renew_before_days||'3';
    // 推送模式：all / selected
    if ($('#s-topics_daily_push_mode')) {
      $('#s-topics_daily_push_mode').value = settingsCache.topics_daily_push_mode||'all';
    }
  } catch(e){ toast('加载设置失败','err'); }
}

function setVal(id, checked) { const el = $('#'+id); if (el) el.checked = !!checked; }
function collectSettings() {
  const val = (id, dflt='') => { const el = $('#'+id); return el ? el.value : dflt; };
  const chk = (id) => { const el = $('#'+id); return el && el.checked ? '1':'0'; };
  return {
    tg_enabled: chk('s-tg_enabled'),
    tg_bot_token: val('s-tg_bot_token').trim(),
    tg_user_id: val('s-tg_user_id').trim(),
    tg_quote_enabled: chk('s-tg_quote_enabled'),
    tg_only_on_change: chk('s-tg_only_on_change'),
    tg_silent: chk('s-tg_silent'),
    schedule_enabled: chk('s-schedule_enabled'),
    schedule_cron: val('s-schedule_cron').trim(),
    anti_ban_enabled: chk('s-anti_ban_enabled'),
    anti_ban_wait_min: val('s-anti_ban_wait_min'),
    anti_ban_wait_max: val('s-anti_ban_wait_max'),
    anti_ban_window_hour: val('s-anti_ban_window_hour'),
    proxy_force: chk('s-proxy_force'),
    proxy_fallback: chk('s-proxy_fallback'),
    checkin_delay_min: val('s-checkin_delay_min'),
    checkin_delay_max: val('s-checkin_delay_max'),
    log_retention_days: val('s-log_retention_days','30'),
    // 1.3.0 AI 总结
    ai_base_url: val('s-ai_base_url').trim(),
    ai_api_key: val('s-ai_api_key').trim(),
    ai_model: val('s-ai_model').trim() || 'gpt-4o-mini',
    // 每日超话推送
    topics_daily_push: chk('s-topics_daily_push'),
    topics_daily_push_cron: val('s-topics_daily_push_cron').trim() || '0 8 * * *',
    topics_daily_push_mode: val('s-topics_daily_push_mode').trim() || 'all',
    // 签到后自动刷新超话
    auto_refresh_topics: chk('s-auto_refresh_topics'),
    cookie_auto_refresh: chk('s-cookie_auto_refresh'),
    cookie_refresh_interval_hours: val('s-cookie_refresh_interval_hours','12'),
    cookie_renew_before_days: val('s-cookie_renew_before_days','3'),
  };
}
$('#btn-save-all').onclick = async () => {
  const status = $('#saveStatus');
  status.textContent = '保存中…'; status.className='save-status';
  try {
    settingsCache = await api.post('/api/settings', collectSettings());
    await api.post('/api/settings/reload-schedule', {});
    status.textContent = '✅ 已保存'; status.className='save-status ok';
    setTimeout(()=>status.textContent='',2500);
  } catch(e){ status.textContent='保存失败'; status.className='save-status'; }
};
var saveScheduleBtn = $('#btn-save-schedule');
if (saveScheduleBtn) saveScheduleBtn.onclick = async () => {
  try {
    await api.post('/api/settings', collectSettings());
    toast('定时配置已保存','good');
  } catch(e){ toast('保存失败','err'); }
};
$('#btn-test-tg').onclick = async () => {
  toast('发送测试中…');
  try {
    await api.post('/api/settings', collectSettings());
    const r = await api.post('/api/notify/test', {});
    toast(r.ok ? '✅ 测试消息已发送' : '❌ 发送失败，请检查配置', r.ok?'good':'err');
  } catch(e){ toast('发送失败','err'); }
};

/* ===== 立即签到 + 运行状态轮询 ===== */
let checkinStarting = false;
function setCheckinStarting(starting) {
  checkinStarting = starting;
  $('#btn-run').disabled = starting;
  if (starting) $('#btn-checkin-selected').disabled = true;
  else updateSelCount();
}
async function startCheckin(path, body={}) {
  if (checkinStarting) return {ok: true, attached: true, message: '正在连接签到任务'};
  setCheckinStarting(true);
  $('#runModal').hidden = false;
  document.body.classList.add('modal-open');
  $('#runBar').style.width='0%';
  resetRunModal();
  try {
    const result = await api.post(path, body);
    pollRun();
    return result;
  } catch(e) {
    if (e.status === 409) {
      $('#runInfo').textContent='已有任务正在运行，正在同步进度…';
      pollRun();
      return {ok: true, attached: true, message: '已连接到正在运行的签到任务'};
    }
    $('#runInfo').textContent='启动失败：'+(e.message||'请求失败');
    throw e;
  } finally {
    setCheckinStarting(false);
  }
}
$('#btn-run').onclick = () => startCheckin('/api/checkin/run').catch(e=>toast(e.message||'启动失败','err'));
$('#runModalClose').onclick = closeRunModal;
$('#runModalBackground').onclick = closeRunModal;

let pollTimer;
let runFinished = false;
function resetRunModal() {
  runFinished = false;
  $('#runTitle').textContent='正在准备签到';
  $('#runInfo').textContent='正在启动签到任务…';
  $('#runPercent').textContent='0%';
  $('#runBar').style.width='0%';
  $('#runProgress').setAttribute('aria-valuenow','0');
  $('#runAccountCount').textContent='0 / 0';
  $('#runSuccessCount').textContent='0';
  $('#runFailCount').textContent='0';
  $('#runTaskId').textContent='';
  $('#runCurrent').innerHTML='<span class="run-current-dot"></span><span>等待调度器分配账号</span>';
  $('#runLines').innerHTML='<div class="run-empty">任务开始后，这里会显示每个账号的结果</div>';
  $('#runStateBadge').className='run-state-badge running';
  $('#runStateBadge').textContent='运行中';
  updateRunStages('prepare');
}
function updateRunStages(stage) {
  const order=['prepare','accounts','checkin','done'], current=order.indexOf(stage);
  $$('.run-stage').forEach(el=>{
    const index=order.indexOf(el.dataset.stage);
    el.classList.toggle('active',index===current);
    el.classList.toggle('complete',index<current);
  });
}
function renderRunAccount(account) {
  const success=account.status==='success', partial=account.status==='partial';
  const label=success?'成功':partial?'部分完成':'失败';
  const topics=(account.results||[]).map(t=>`${esc(t.name||'超话')} · ${t.success?'成功':'失败'}${t.rank?' · 第 '+esc(t.rank)+' 名':''}`).join('<br>');
  return `<div class="run-account ${success?'success':partial?'partial':'failed'}"><div class="run-account-head"><strong>${esc(account.name||'未命名账号')}</strong><span>${label}</span></div><div class="run-account-stats">${account.success||0} 成功 · ${account.fail||0} 失败 · ${esc(account.channel||'直连')}</div><div class="run-account-message">${esc(account.message||'')}</div>${topics?'<details><summary>查看超话结果</summary><div>'+topics+'</div></details>':''}</div>`;
}
function renderRunProgress(run) {
  const percent=Math.max(0,Math.min(100,Number(run.progress)||0));
  $('#runPercent').textContent=percent+'%';
  $('#runBar').style.width=percent+'%';
  $('#runProgress').setAttribute('aria-valuenow',String(percent));
  $('#runAccountCount').textContent=`${run.accounts_done||0} / ${run.accounts_total||0}`;
  $('#runSuccessCount').textContent=run.success||0;
  $('#runFailCount').textContent=run.fail||0;
  $('#runTaskId').textContent=run.task_id?'任务 '+run.task_id:'';
  updateRunStages(run.stage||'accounts');
  if(run.current_account) $('#runCurrent').innerHTML='<span class="run-current-dot"></span><span>正在处理 <strong>'+esc(run.current_account)+'</strong></span>';
  else if(run.accounts_done) $('#runCurrent').innerHTML='<span class="run-current-dot"></span><span>正在汇总本次签到结果</span>';
  $('#runLines').innerHTML=(run.detail||[]).length ? run.detail.map(renderRunAccount).join('') : '<div class="run-empty">账号正在验证，结果将在完成后显示</div>';
  $('#runInfo').textContent=`已处理 ${run.accounts_done||0} / ${run.accounts_total||0} 个账号`;
}
function renderRunFinished(summary) {
  runFinished=true;
  const labels={success:'签到完成',partial:'部分完成',failed:'签到失败',skipped:'任务已跳过'};
  $('#runTitle').textContent=labels[summary.status]||'任务结束';
  $('#runStateBadge').className='run-state-badge '+summary.status;
  $('#runStateBadge').textContent=labels[summary.status]||summary.status;
  $('#runPercent').textContent='100%'; $('#runBar').style.width='100%';
  $('#runProgress').setAttribute('aria-valuenow','100');
  $('#runAccountCount').textContent=`${summary.accounts||0} / ${summary.accounts||0}`;
  $('#runSuccessCount').textContent=summary.success||0;
  $('#runFailCount').textContent=summary.fail||0;
  $('#runInfo').textContent=summary.message==='完成'?'本次任务已完成':summary.message||'任务结束';
  $('#runCurrent').innerHTML='<span class="run-current-dot"></span><span>'+((summary.fail||0)?'请查看失败账号的说明':'所有账号均已处理完成')+'</span>';
  $('#runLines').innerHTML=(summary.detail||[]).length ? summary.detail.map(renderRunAccount).join('') : '<div class="run-empty">'+esc(summary.message||'本次没有需要签到的账号或超话')+'</div>';
  updateRunStages('done');
  $('#runModalBackground').textContent='关闭';
}
function closeRunModal() {
  $('#runModal').hidden=true;
  document.body.classList.remove('modal-open');
  if(pollTimer) { clearTimeout(pollTimer); pollTimer=null; }
}
function pollRun() {
  clearTimeout(pollTimer);
  api.get('/api/checkin/status').then(s=>{
    if (s.running && s.run) {
      renderRunProgress(s.run);
      pollTimer = setTimeout(pollRun, 1500);
    } else if (s.run && (s.run.status === 'done' || s.run.stage === 'done')) {
      renderRunFinished(s.run);
      loadDashboard(); loadAccounts(); loadLogs();
    } else {
      // 结束
      $('#runBar').style.width='100%';
      api.get('/api/checkin/last').then(l=>{
        const sm = l.summary;
        if (sm) {
          renderRunFinished(sm);
        }
        loadDashboard(); loadAccounts(); loadLogs();
      });
      clearTimeout(pollTimer);
    }
  }).catch(()=>{ clearTimeout(pollTimer); });
}

/* ===== 版本 ===== */
async function loadVersion() {
  try {
    const h = await api.get('/api/health');
    const el = document.getElementById('app-version');
    if (el && h && h.version) el.textContent = 'v' + h.version;
  } catch(e) { /* 忽略，保留占位 */ }
}

/* ===== 健康检查 ===== */
$('#btn-health').onclick = async () => {
  try {
    const h = await api.get('/api/health');
    toast(`服务正常 · v${h.version} · 上次签到 ${h.time}`, 'good');
  } catch(e){ toast('服务异常','err'); }
};

/* ===== 账户：当前用户 / 退出 / 改密 ===== */
async function loadMe() {
  try {
    const me = await api.get('/api/auth/me');
    $('#btn-user').title = me.username || '未登录';
    $('#btn-user').textContent = '👤 ' + (me.username || '');
  } catch(e) { /* 401 已处理 */ }
}
$('#btn-user').onclick = () => {
  document.querySelector('.nav-item[data-view="settings"]').click();
};
$('#btn-logout').onclick = async () => {
  if (window._dashInterval) { clearInterval(window._dashInterval); window._dashInterval = null; }
  if (schedTimer) { clearInterval(schedTimer); schedTimer = null; }
  try { await api.post('/api/auth/logout', {}); } catch(e){}
  location.href = '/login.html';
};
$('#btn-change-pwd').onclick = async () => {
  const oldP = $('#p-old').value, newP = $('#p-new').value;
  const st = $('#pwd-status');
  if (!oldP || !newP) { st.textContent = '请填写原密码和新密码'; return; }
  if (newP.length < 6) { st.textContent = '新密码至少 6 位'; return; }
  st.textContent = '提交中…';
  try {
    const r = await api.post('/api/auth/change-password', { old_password: oldP, new_password: newP });
    st.textContent = '✅ ' + (r.message||'已修改');
    setTimeout(()=> location.href='/login.html', 1200);
  } catch(e) {
    st.textContent = e.message || '修改失败';
  }
};

/* ===== 超话管理（1.3.0） ===== */
var topicsCache = [];
var currentTopicId = null;
var currentTopicName = '';
var currentPosts = [];
var isLoadingPosts = false;
var isLoadingList = false;
var currentRequestId = 0;
var allFetchedPosts = [];
function renderFilteredPosts() {
  const keyword = ($('#topicPostSearch').value || '').toLowerCase();
  const hideReposts = $('#topicHideReposts').checked;
  currentPosts = allFetchedPosts.filter(p => (!keyword || postFullText(p).toLowerCase().includes(keyword)) && (!hideReposts || !p.retweeted));
  window.__currentPosts = currentPosts;
  renderPosts(currentPosts);
  $('#topicFeedMeta').textContent = `显示 ${currentPosts.length} / ${allFetchedPosts.length} 条`;
}
$('#topicPostSearch').oninput = renderFilteredPosts;
$('#topicHideReposts').onchange = renderFilteredPosts;
$('#topicFetchCount').onchange = () => { if(currentTopicId) openTopicDetail(currentTopicId, document.querySelector('.topic-list-item.active'), true); };
$('#topicSort').onchange = () => { if(currentTopicId) openTopicDetail(currentTopicId, document.querySelector('.topic-list-item.active'), true); };
$('#analysisHours').onchange = () => { $('#analysisStats').hidden=true; };

async function loadTopics(reset = true) {
  if (reset) {
    $('#topicsList').innerHTML = skeleton(4);
  }
  try {
    const data = await api.get('/api/topics/all?limit=200');
    topicsCache = data.items || [];
    var hint = $('#topicsHint');
    if (hint) hint.textContent = '共 ' + (data.total || 0) + ' 个去重超话';
    var search = $('#topicsSearch');
    if (search && !search.dataset.bound) {
      search.dataset.bound = '1';
      search.addEventListener('input', function() { filterTopicList(); });
    }
    if (!topicsCache.length) {
      $('#topicsList').innerHTML = '<div style="color:var(--muted);padding:20px;text-align:center">暂无超话记录。<br>点击「↻ 刷新」从账号关注列表拉取。</div>';
      return;
    }
    renderTopicList(topicsCache);
  } catch(e) {
    console.error('loadTopics error:', e);
    toast('加载超话失败: ' + (e.message || ''), 'err');
    $('#topicsList').innerHTML = '<div style="color:var(--danger);padding:20px;text-align:center">加载失败<br><span style="font-size:11px">' + esc(e.message || '') + '</span></div>';
  }
}

function filterTopicList() {
  var query = ($('#topicsSearch') || {}).value;
  query = (query || '').trim().toLocaleLowerCase();
  var filtered = !query ? topicsCache : topicsCache.filter(function(topic) {
    return (topic.name || '').toLocaleLowerCase().includes(query) ||
      (topic.topic_id || '').toLocaleLowerCase().includes(query);
  });
  renderTopicList(filtered);
  var hint = $('#topicsHint');
  if (hint) hint.textContent = query ? '匹配 ' + filtered.length + ' / ' + topicsCache.length + ' 个超话' : '共 ' + topicsCache.length + ' 个去重超话';
}

function renderTopicList(topics) {
  const box = $('#topicsList');
  if (!box) return;
  if (!topics || !topics.length) {
    box.innerHTML = '<div style="color:var(--muted);padding:20px;text-align:center">暂无超话记录</div>';
    return;
  }
  box.innerHTML = topics.map(function(t) {
    if (!t) return '';
    var avatar = esc(t.avatar_url || '');
    var avatarHtml = avatar
      ? '<img src="' + avatar + '" class="topic-list-avatar" alt="" onerror="this.onerror=null;this.src=\'/default-avatar.svg\'" />'
      : '<div class="topic-list-avatar">💬</div>';
    var name = t.name || t.topic_id || '未知超话';
    var members = t.member_count ? '<span>👥 ' + t.member_count + '</span>' : '';
    var updated = t.updated_at ? '<span>' + esc(String(t.updated_at).slice(5,16)) + '</span>' : '';
    var isActive = t.topic_id === currentTopicId ? ' active' : '';
    var pushEnabled = t.push_enabled === 1;
    var div = document.createElement('div');
    div.className = 'topic-list-item' + isActive;
    div.setAttribute('role', 'button');
    div.tabIndex = 0;
    div.dataset.id = t.topic_id || '';
    div.dataset.name = name;
    div.innerHTML =
      avatarHtml +
      '<div class="topic-list-info">' +
        '<div class="topic-list-name" title="' + esc(name) + '">' + esc(name) + '</div>' +
        '<div class="topic-list-meta">' + [members, updated].filter(Boolean).join(' · ') + '</div>' +
      '</div>' +
      '<label class="topic-push-toggle" title="每日推送此超话">' +
        '<input type="checkbox" ' + (pushEnabled ? 'checked' : '') + ' />' +
        '<span class="dot ' + (pushEnabled ? 'a' : '') + '"></span>' +
      '</label>';
    return div.outerHTML;
  }).join('');
  // 事件委托：点击列表项打开详情
  box.onclick = function(e) {
    const item = e.target.closest('.topic-list-item');
    if (!item) return;
    const toggle = e.target.closest('.topic-push-toggle');
    if (toggle) return; // 推送开关有自己的处理
    openTopicDetail(item.dataset.id, item);
  };
  box.onkeydown = function(e) {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.topic-list-item')) {
      e.preventDefault();
      openTopicDetail(e.target.dataset.id, e.target);
    }
  };
  // 绑定推送开关事件
  box.querySelectorAll('.topic-push-toggle input').forEach(function(inp) {
    inp.onchange = function() {
      const item = inp.closest('.topic-list-item');
      toggleTopicPush(item.dataset.id, inp.checked);
      const dot = inp.nextElementSibling;
      if (dot) dot.className = 'dot ' + (inp.checked ? 'a' : '');
    };
  });
}

async function toggleTopicPush(topicId, enabled) {
  // 先更新本地数据（topicsCache 是数组）
  var item = (topicsCache || []).find(t => t.topic_id === topicId);
  var oldValue = item ? item.push_enabled : 0;
  if (item) item.push_enabled = enabled ? 1 : 0;
  try {
    await api.patch('/api/topics/push/' + encodeURIComponent(topicId), { push_enabled: enabled ? 1 : 0 });
  } catch(e) {
    toast('保存失败', 'err');
    // 回滚本地数据
    if (item) item.push_enabled = oldValue;
    // 回勾：通过遍历找到对应的 checkbox
    var items = document.querySelectorAll('.topic-list-item');
    for (var i = 0; i < items.length; i++) {
      if (items[i].dataset.id === topicId) {
        var inp = items[i].querySelector('input[type=checkbox]');
        if (inp) inp.checked = !enabled;
        var dot = inp ? inp.nextElementSibling : null;
        if (dot) dot.className = 'dot ' + (!enabled ? 'a' : '');
        break;
      }
    }
  }
}

async function openTopicDetail(topicId, el, forceRefresh = false) {
  currentTopicId = topicId;
  var requestId = ++currentRequestId;
  
  // 从 data-name 属性获取名称
  var nameFromAttr = el ? el.getAttribute('data-name') : '';
  var cached = (topicsCache || []).find(function(t) { return t.topic_id === topicId; });
  currentTopicName = nameFromAttr || (cached ? cached.name : topicId);

  // 高亮当前选中
  document.querySelectorAll('.topic-list-item').forEach(item => {
    item.classList.toggle('active', item.dataset.id === topicId);
  });

  $('#topicDetailTitle').textContent = currentTopicName;
  var topicDesc = (cached && cached.description) ? esc(cached.description) : '';
  var topicMembers = (cached && cached.member_count) ? ('👥 ' + cached.member_count) : '';
  var headerHtml = '<h3>' + esc(currentTopicName) + '</h3>';
  headerHtml += '<div class="meta">ID: ' + esc(topicId) + ' · <a href="https://weibo.com/page/' + esc(topicId) + '" target="_blank" rel="noopener">在微博打开 ↗</a>';
  if (topicMembers) headerHtml += ' · ' + topicMembers;
  headerHtml += '</div>';
  if (topicDesc) headerHtml += '<div class="topic-desc">' + topicDesc + '</div>';
  headerHtml += '<div class="topic-toolbar">';
  headerHtml += '<button class="btn btn-ghost btn-sm" id="btn-push-tg" title="推送 AI 总结到 TG">📮 推送到 TG</button>';
  headerHtml += '</div>';
  $('#topicDetailHeader').innerHTML = headerHtml;
  $('#topicPosts').innerHTML = skeleton(4);
  $('#aiSummaryContent').innerHTML = '<div class="ai-placeholder"><span class="ai-placeholder-icon">✨</span><p>点击「生成总结」按钮，AI 将自动分析超话帖子内容</p></div>';
  currentPosts = [];
  allFetchedPosts = [];
  $('#topicFeedMeta').textContent = '正在获取帖子…';
  $('#analysisStatus').textContent = '等待生成总结';
  $('#analysisStats').hidden = true;
  $('#btn-copy-summary').disabled = true;

  // 绑定动态按钮事件（必须在 innerHTML 设置后）
  var pushTgBtn = $('#btn-push-tg');
  if (pushTgBtn) {
    pushTgBtn.onclick = function() {
      if (!currentPosts || !currentPosts.length) { toast('没有帖子数据', 'warn'); return; }
      var text = currentPosts.map(function(p, i) { return '[' + (i+1) + '] ' + (p.user?.screen_name || '未知') + ': ' + postFullText(p); }).join('\n');
      toast('推送中…');
      api.post('/api/topics/push_tg', { text: text, topic_name: currentTopicName }).then(function(r) {
        toast(r.ok ? '✅ 已推送到 TG' : ('❌ ' + (r.error || '推送失败')), r.ok ? 'good' : 'err');
      }).catch(function() { toast('推送失败', 'err'); });
    };
  }
  var topicRefreshBtn = $('#btn-topic-refresh');
  if (topicRefreshBtn) {
    topicRefreshBtn.onclick = function() {
      if (!currentTopicId) { toast('请先选择超话', 'warn'); return; }
      if (isLoadingPosts) return;
      isLoadingPosts = true;
      var items = document.querySelectorAll('.topic-list-item');
      var el = null;
      for (var k=0; k<items.length; k++) {
        if (items[k].dataset.id === currentTopicId) { el = items[k]; break; }
      }
      openTopicDetail(currentTopicId, el, true).then(function() {
        toast('已刷新', 'good');
        isLoadingPosts = false;
      }).catch(function() { isLoadingPosts = false; });
    };
  }
  try {
    const count = $('#topicFetchCount').value || 30;
    const sort = $('#topicSort').value || 'latest';
    const url = '/api/topics/posts/' + encodeURIComponent(topicId) + '?count='+count+'&pages=3&sort='+sort + (forceRefresh ? '&force=true' : '');
    const data = await api.get(url);
    if (requestId !== currentRequestId) return;
    allFetchedPosts = data.posts || [];
    currentPosts = allFetchedPosts;
    if (currentPosts.length) renderFilteredPosts();
    $('#topicFeedMeta').textContent = `显示 ${currentPosts.length} 条 · ${data.cached ? '缓存 '+String(data.fetched_at||'').slice(5,16) : '实时抓取'}${data.pages ? ' · '+data.pages+' 页' : ''}`;
    if (!currentPosts.length) {
      const err = data.error || '未知错误';
      const tried = data.tried ? `（已尝试 ${data.tried} 个端点）` : '';
      $('#topicPosts').innerHTML = '<div style="color:var(--muted);padding:20px;text-align:center">暂无帖子数据<br><span style="font-size:11px">' + esc(err) + tried + '</span></div>';
      return;
    }
    // 显示缓存状态
    if (data.cached) {
      const header = $('#topicDetailHeader');
      const cacheHint = document.createElement('span');
      cacheHint.className = 'badge gray';
      cacheHint.style.marginLeft = '8px';
      cacheHint.textContent = '缓存: ' + (data.fetched_at ? data.fetched_at.slice(5,16) : '未知');
      header.appendChild(cacheHint);
    }
    // 显示来源（公开访问 or 账号）
    if (data.account_name) {
      const header = $('#topicDetailHeader');
      const srcHint = document.createElement('span');
      srcHint.className = 'badge acc';
      srcHint.style.marginLeft = '8px';
      srcHint.textContent = '来源: ' + data.account_name;
      header.appendChild(srcHint);
    }
  } catch(e) {
    if (requestId !== currentRequestId) return;
    $('#topicPosts').innerHTML = '<div style="color:var(--danger);padding:20px;text-align:center">拉取失败：' + esc(e.message || '') + '</div>';
  }
}

function linkifyText(text) {
  if (!text) return '';
  let html = text;
  // #话题# 标签 → 链接
  html = html.replace(/#([^#\s]+)#/g, function(match, topic) {
    return '<a href="https://s.weibo.com/weibo?q=' + encodeURIComponent(match) + '" target="_blank" rel="noopener noreferrer" class="topic-link">' + match + '</a>';
  });
  // URL → 短链接显示（完整 URL 保留在 href）
  // 先转义 HTML 特殊字符，避免 < > 等破坏链接
  html = html.replace(/(?<!['"=])https?:\/\/[^\s<>"]+/g, function(url) {
    // 去掉尾部标点（但不包括 URL 内部的可能属于地址的字符）
    var trimmed = url.replace(/[.,;!?)]+$/, '');
    var extra = url.slice(trimmed.length);
    var display = trimmed;
    try {
      var u = new URL(trimmed);
      var path = u.pathname + u.search;
      if (path.length > 20) {
        display = u.host + '/…';
      } else {
        display = trimmed.length > 60 ? trimmed.slice(0, 30) + '…' : trimmed;
      }
    } catch(e) {
      display = trimmed.length > 60 ? trimmed.slice(0, 30) + '…' : trimmed;
    }
    return '<a href="' + esc(trimmed) + '" target="_blank" rel="noopener noreferrer" class="topic-link">' + esc(display) + '</a>' + esc(extra);
  });
  return html;
}

function postDisplayText(p) {
  // 后端会把纯转发（"转发微博"）合并为 "//@原作者: 原博内容"；
  // 这种合并结果不再重复展示，改由引用框呈现。
  var rt = p.retweeted;
  var raw = p.text || '';
  if (rt && rt.text) {
    var merged = (rt.user && rt.user.screen_name ? '//@' + rt.user.screen_name + ': ' : '') + rt.text;
    if (raw === merged) return '';
  }
  return raw;
}

// 供 AI 总结 / TG 推送使用：正文 + 被转发原博内容
function postFullText(p) {
  var t = p.text || '';
  var rt = p.retweeted;
  if (rt && rt.text && t.indexOf(rt.text) === -1) {
    var quote = (rt.user && rt.user.screen_name ? '@' + rt.user.screen_name + '：' : '') + rt.text;
    t = t ? (t + '【原博：' + quote + '】') : quote;
  }
  return t;
}

function renderPosts(posts) {
  const box = $('#topicPosts');
  if (!box) return;
  box.innerHTML = posts.map((p, idx) => {
    const avatar = esc(p.user?.profile_image_url || '/default-avatar.svg');
    const userName = esc(p.user?.screen_name || '未知');
    const time = esc(p.created_at || '');
    const mid = esc(p.mid || '');
    const rawText = postDisplayText(p);
    const text = linkifyText(esc(rawText));
    const isLong = rawText.length > 120;
    const textId = 'post-text-' + idx;
    // 图片 URL 通过 data-src 存储，避免 onclick 字符串注入
    const pics = (p.pics || []).map((url) => {
      const safeUrl = esc(url);
      return '<img src="' + safeUrl + '" alt="" loading="lazy" referrerpolicy="no-referrer" data-lightbox="' + safeUrl + '" onerror="this.style.display=\'none\'" />';
    }).join('');
    const picsHtml = pics ? '<div class="topic-post-pics">' + pics + '</div>' : '';
    const source = esc(p.source || '');
    const sourceHtml = source ? '<span class="topic-post-source">来自 ' + source + '</span>' : '';
    const rt = p.retweeted;
    const quoteHtml = (rt && rt.text) ?
      '<div class="topic-post-quote">' +
        (rt.user && rt.user.screen_name ? '<span class="topic-post-quote-user">@' + esc(rt.user.screen_name) + '</span>' : '') +
        '<div class="topic-post-quote-text">' + linkifyText(esc(rt.text)) + '</div>' +
      '</div>' : '';
    return '<div class="topic-post" data-idx="' + idx + '">' +
      '<div class="topic-post-header">' +
        '<img class="topic-post-avatar" src="' + avatar + '" alt="" onerror="this.onerror=null;this.src=\'/default-avatar.svg\'" />' +
        '<div class="topic-post-user-info">' +
          '<span class="topic-post-user">' + userName + '</span>' +
          sourceHtml +
        '</div>' +
        '<span class="topic-post-time">' + time + '</span>' +
      '</div>' +
      (rawText ?
        '<div class="topic-post-text' + (isLong ? ' topic-post-collapsed' : '') + '" id="' + textId + '">' +
          (isLong ? linkifyText(esc(rawText.slice(0, 120))) : text) +
        '</div>' +
        (isLong ? '<button class="btn btn-ghost btn-sm topic-post-expand" data-target="' + textId + '">展开全文</button>' : '')
        : '') +
      quoteHtml +
      picsHtml +
      '<div class="topic-post-actions">' +
        '<span>🔁 ' + (p.reposts_count || 0) + '</span>' +
        '<span>💬 ' + (p.comments_count || 0) + '</span>' +
        '<span>❤️ ' + (p.attitudes_count || 0) + '</span>' +
        (p.url ? '<a href="' + esc(p.url) + '" target="_blank" rel="noopener" class="topic-post-link">原文 ↗</a>' : '') +
      '</div>' +
    '</div>';
  }).join('');
}

function toggleExpand(id) {
  var el = document.getElementById(id);
  if (!el) return;
  var btn = el.parentElement.querySelector('.topic-post-expand');
  var isCollapsed = el.classList.contains('topic-post-collapsed');
  var idx = parseInt(id.replace('post-text-', ''));
  var p = window.__currentPosts && window.__currentPosts[idx];
  if (!p) return;
  if (isCollapsed) {
    // 展开：显示完整内容（带链接）
    el.classList.remove('topic-post-collapsed');
    el.innerHTML = linkifyText(esc(postDisplayText(p)));
    if (btn) btn.textContent = '收起';
  } else {
    // 收起：截断显示（同样带链接，保持视觉一致）
    var full = postDisplayText(p);
    el.classList.add('topic-post-collapsed');
    var truncated = full.length > 120 ? full.slice(0, 120) : full;
    el.innerHTML = linkifyText(esc(truncated)) + '<span class="topic-ellipsis">…</span>';
    if (btn) btn.textContent = '展开全文';
  }
}

function openLightbox(url) {
  if (!url) return;
  var lb = document.createElement('div');
  lb.className = 'lightbox';
  lb.innerHTML = '<div class="lightbox-img" style="--img-url:url(\'' + url.replace(/'/g, "\\'") + '\')"></div><button class="lightbox-close">×</button>';
  document.body.appendChild(lb);
  lb.addEventListener('click', closeLightbox);
  setTimeout(function() { lb.classList.add('show'); }, 10);
  document._activeLightbox = lb;
}
function closeLightbox() {
  var lb = document._activeLightbox || document.querySelector('.lightbox');
  if (lb) {
    lb.classList.remove('show');
    document._activeLightbox = null;
    setTimeout(function() { lb.remove(); }, 200);
  }
}
document.addEventListener('keydown', function(e) {
  if (e.key === 'Escape' && document._activeLightbox) closeLightbox();
});


// TG 推送按钮事件已在 openTopicDetail 内绑定


// AI 思考过程折叠块：思考中展开流式显示，完成后自动折叠为一条；
// 用户手动展开/收起后不再被程序强制改变；中断/出错同样收尾。
function createReasoningBlock(initialText) {
  const details = document.createElement('details');
  details.className = 'ai-reasoning is-thinking';
  details.open = true;
  const summary = document.createElement('summary');
  summary.textContent = '💭 思考中…';
  const bodyEl = document.createElement('div');
  bodyEl.className = 'ai-reasoning-body';
  details.append(summary, bodyEl);
  let text = '';
  let manual = false;
  let programmatic = false;
  details.addEventListener('toggle', () => { if (!programmatic) manual = true; });
  function setOpen(value) {
    programmatic = true;
    details.open = value;
    // toggle 事件异步触发，下一帧再解除标记
    requestAnimationFrame(() => { programmatic = false; });
  }
  const block = {
    el: details,
    get text() { return text; },
    append(chunk) {
      if (!chunk) return;
      text += chunk;
      bodyEl.textContent = text;
      bodyEl.scrollTop = bodyEl.scrollHeight;
    },
    finish(state) {  // state: 'done' | 'error' | 'abort'
      if (block._finished) return;
      block._finished = true;
      details.classList.remove('is-thinking');
      const label = state === 'done' ? '思考过程'
        : state === 'abort' ? '思考过程（已中断）' : '思考过程（出错）';
      summary.textContent = '💭 ' + label + ' · ' + text.length + ' 字';
      if (!manual) setOpen(false);
    },
  };
  if (initialText) { block.append(initialText); block.finish('done'); }
  return block;
}

// AI 总结：统一消费后端事件，JSON 降级也必须显示正文。
let latestSummary = '';
let analysisController = null;
function analysisError(message) {
  $('#aiSummaryContent').innerHTML = '<div class="ai-summary-error">'+esc(message)+'</div>';
  $('#analysisStatus').textContent = '生成失败，可点击重试';
  $('#btn-retry-summary').disabled = false;
}
function consumeSseBlock(block, onEvent) {
  const data = block.split('\n').filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trim()).join('\n');
  if (!data || data === '[DONE]') return;
  try { onEvent(JSON.parse(data)); } catch(e) { console.warn('Invalid AI event', data); }
}
async function consumeEventStream(response, onEvent) {
  const reader=response.body.getReader(), decoder=new TextDecoder();
  let buffer='';
  while(true) {
    const {value,done}=await reader.read();
    if(done) break;
    buffer += decoder.decode(value,{stream:true}).replace(/\r\n/g,'\n').replace(/\r/g,'\n');
    let split;
    while((split=buffer.indexOf('\n\n'))>=0) { consumeSseBlock(buffer.slice(0,split),onEvent); buffer=buffer.slice(split+2); }
  }
  buffer += decoder.decode();
  if(buffer.trim()) consumeSseBlock(buffer,onEvent);
}
async function generateSummary() {
  if(!currentTopicId) { toast('请先选择超话', 'warn'); return; }
  if(analysisController) analysisController.abort();
  const topicId=currentTopicId, button=$('#btn-ai-summary');
  analysisController=new AbortController();
  latestSummary=''; button.disabled=true; button.innerHTML='<span class="btn-spinner"></span>分析中';
  $('#btn-copy-summary').disabled=true; $('#btn-retry-summary').disabled=true;
  $('#analysisStatus').textContent='正在抓取最新帖子并整理样本…';
  $('#aiSummaryContent').innerHTML='<div class="ai-summary-loading"><span class="qr-spinner"></span> 正在准备分析样本</div>';
  try {
    const resp=await fetch('/api/topics/analyze/'+encodeURIComponent(topicId),{method:'POST',headers:{'Content-Type':'application/json'},signal:analysisController.signal,
      body:JSON.stringify({count:+$('#topicFetchCount').value||30,pages:3,hours:+$('#analysisHours').value||0,keyword:$('#analysisKeyword').value.trim(),hide_reposts:$('#topicHideReposts').checked})});
    const type=resp.headers.get('content-type')||'';
    if(!resp.ok||!type.includes('text/event-stream')) {
      const result=await resp.json();
      if(!resp.ok||!result.ok) throw new Error(result.error||result.detail||`请求失败 ${resp.status}`);
      latestSummary=result.summary||'';
      if(result.stats) showAnalysisStats(result.stats);
      if(!latestSummary) throw new Error('AI 没有返回正文，请重试');
      const doneDiv=document.createElement('div'); doneDiv.className='ai-summary-text';
      doneDiv.innerHTML=formatAiSummary(latestSummary);
      const nodes=result.reasoning ? [createReasoningBlock(result.reasoning).el, doneDiv] : [doneDiv];
      $('#aiSummaryContent').replaceChildren(...nodes);
    } else {
      const summaryDiv=document.createElement('div'); summaryDiv.className='ai-summary-text streaming';
      $('#aiSummaryContent').replaceChildren(summaryDiv);
      let error='';
      let reasoningBlock=null;
      try {
        await consumeEventStream(resp,event=>{
          if(event.stats) showAnalysisStats(event.stats);
          if(event.reasoning) {
            if(!reasoningBlock) {
              reasoningBlock=createReasoningBlock();
              summaryDiv.before(reasoningBlock.el);
            }
            reasoningBlock.append(event.reasoning);
            $('#analysisStatus').textContent=`AI 思考中 · ${reasoningBlock.text.length} 字`;
          }
          if(event.text) {
            latestSummary+=event.text;
            summaryDiv.innerHTML=formatAiSummary(latestSummary);
            $('#analysisStatus').textContent=`AI 正在输出 · ${latestSummary.length} 字`;
          }
          if(event.error) error=event.error;
        });
      } catch(streamErr) {
        if(reasoningBlock) reasoningBlock.finish(streamErr.name==='AbortError' ? 'abort' : 'error');
        throw streamErr;
      } finally {
        if(reasoningBlock) reasoningBlock.finish(error ? 'error' : 'done');
        summaryDiv.classList.remove('streaming');
      }
      if(error) throw new Error(error);
      if(!latestSummary.trim()) throw new Error('AI 服务没有返回正文，请重试或切换非流式兼容接口');
    }
    $('#analysisStatus').textContent='总结完成 · 样本与正文已更新';
    $('#btn-copy-summary').disabled=false;
  } catch(e) {
    if(e.name==='AbortError') $('#analysisStatus').textContent='已取消本次分析';
    else if(latestSummary.trim() || $('#aiSummaryContent').querySelector('.ai-reasoning')) {
      const errDiv=document.createElement('div'); errDiv.className='ai-summary-error';
      errDiv.textContent=e.message||'生成失败';
      $('#aiSummaryContent').appendChild(errDiv);
      $('#analysisStatus').textContent='生成中断，已保留已生成部分';
      $('#btn-retry-summary').disabled=false;
    }
    else analysisError(e.message||'生成失败');
  } finally {
    analysisController=null; button.disabled=false; button.textContent='✨ 生成总结';
  }
}
function showAnalysisStats(stats) {
  $('#analysisStats').hidden=false;
  $('#analysisStats').innerHTML=`<span><b>${stats.posts||0}</b> 去重帖子</span><span><b>${stats.authors||0}</b> 作者</span><span><b>${stats.likes||0}</b> 点赞</span><span><b>${stats.comments||0}</b> 评论</span>`;
}
$('#btn-ai-summary').onclick=generateSummary;
$('#btn-retry-summary').onclick=generateSummary;
$('#btn-copy-summary').onclick=async()=>{
  try { await navigator.clipboard.writeText(latestSummary); toast('摘要已复制','good'); }
  catch(e) { toast('复制失败，请手动选择文本','err'); }
};

// 格式化 AI 总结文本（Markdown → HTML，支持流式逐字显示）
function formatAiSummary(text) {
  if (!text) return '';
  var html = esc(text);
  // Bold (handle incomplete ** during streaming)
  // Only render ** when both opening and closing are present
  html = html.replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>');
  // Remove any remaining unclosed ** to avoid rendering artifacts
  html = html.replace(/\*\*/g, '');
  // Headers (process ### before ##)
  html = html.replace(/^### (.+)$/gm, '<h3>$1</h3>');
  html = html.replace(/^## (.+)$/gm, '<h2>$1</h2>');
  // List items: wrap consecutive <li> in <ul>
  html = html.replace(/(<li>.*<\/li>(\n|$))+/gm, function(match) {
    return '<ul>' + match.replace(/^\n|\n$/g, '') + '</ul>';
  });
  html = html.replace(/^- (.+)$/gm, '<li>$1</li>');
  // Code
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  // Line breaks
  html = html.replace(/\n/g, '<br>');
  return html;
}

// 刷新帖子事件已在 openTopicDetail 内绑定

// 更新超话列表 - 刷新按钮（获取最新数据）
$('#btn-topics-refresh').onclick = async () => {
  if (isLoadingList) return;
  isLoadingList = true;
  const btn = $('#btn-topics-refresh');
  btn.disabled = true; btn.textContent = '刷新中…';
  const list = $('#topicsList');
  if (list) list.innerHTML = '<div class="loading-progress"><div class="loading-bar"><div class="loading-bar-inner" style="width:20%"></div></div><div class="loading-text">正在刷新超话列表...</div></div>';
  try {
    const r = await api.post('/api/topics/refresh_all', {});
    if (r.ok && !(r.errors && r.total === 0)) {
      var msg = r.message || '刷新完成';
      if (r.errors) msg += '（' + r.errors + ' 个账号失败）';
      toast(msg, 'good');
    } else {
      toast(r.message || r.error || '刷新失败', 'err');
    }
  } catch(e) {
    console.error('refresh_all error:', e);
    toast('刷新失败: ' + (e.message || ''), 'err');
  } finally {
    isLoadingList = false;
    btn.disabled = false; btn.textContent = '↻ 刷新';
  }
  setTimeout(function() { loadTopics(); }, 100);
};

$('#btn-topics-clear').onclick = async () => {
  if (!confirm('确定清空全部超话记录？此操作不可恢复。')) return;
  try {
    const r = await api.del('/api/topics/all');
    toast('已清空 ' + (r.removed||0) + ' 条超话记录', 'good');
    currentTopicId = null;
    currentPosts = [];
    loadTopics();
  } catch(e) { toast('清空失败', 'err'); }
};

// 设置页 AI 配置
$('#btn-test-ai').onclick = async () => {
  const st = $('#ai-test-status');
  st.textContent = '测试中…';
  try {
    const r = await api.post('/api/topics/ai_summary', { text: '测试连接', topic_name: '测试', stream: false });
    if (r.ok) {
      st.textContent = '✅ 连接正常';
      st.style.color = 'var(--success)';
    } else {
      st.textContent = '❌ ' + (r.error || '失败');
      st.style.color = 'var(--danger)';
    }
  } catch(e) {
    st.textContent = '❌ ' + e.message;
    st.style.color = 'var(--danger)';
  }
};

// 账号管理弹窗里的超话选择模块
let accountTopicsCache = [];

async function loadAccountTopicsForEdit(accountId) {
  const statusEl = $('#m-topic-status');
  const cbBox = $('#m-topic-checkboxes');
  if (!statusEl || !cbBox) return;
  statusEl.textContent = '加载中…';
  statusEl.className = '';
  cbBox.innerHTML = '';
  try {
    const r = await api.get('/api/topics/cache/' + accountId);
    if (r.cached && r.topics && r.topics.length) {
      accountTopicsCache = r.topics;
      statusEl.textContent = '缓存于 ' + (r.cached_at ? r.cached_at.slice(5,16) : '未知') + '，共 ' + r.topics.length + ' 个超话';
      statusEl.className = 'ok';
      renderTopicCheckboxes();
    } else {
      statusEl.textContent = '尚未缓存，点击「刷新」获取';
      statusEl.className = '';
      accountTopicsCache = [];
    }
  } catch(e) {
    statusEl.textContent = '加载失败：' + (e.message || '未知错误');
    statusEl.className = 'err';
    accountTopicsCache = [];
  }
}

function renderTopicCheckboxes() {
  const cbBox = $('#m-topic-checkboxes');
  if (!cbBox) return;
  cbBox.innerHTML = accountTopicsCache.map((t, i) => {
    const name = esc(t.name || t.id);
    const id = esc(t.id || '');
    const done = t.done ? '<span class="tc-status">✓ 已签</span>' : '';
    return `<label class="topic-checkbox-item" data-idx="${i}">
      <input type="checkbox" value="${id}" checked />
      <span class="tc-name" title="${name}">${name}</span>
      ${done}
    </label>`;
  }).join('');
  cbBox.querySelectorAll('.topic-checkbox-item').forEach(label => {
    label.addEventListener('click', e => {
      if (e.target.tagName === 'INPUT') return;
      const cb = label.querySelector('input[type=checkbox]');
      cb.checked = !cb.checked;
      label.classList.toggle('checked', cb.checked);
    });
    const cb = label.querySelector('input[type=checkbox]');
    label.classList.toggle('checked', cb.checked);
    cb.addEventListener('change', () => label.classList.toggle('checked', cb.checked));
  });
}

$('#m-topic-refresh').onclick = async () => {
  if (!editingId) {
    toast('请先保存账号后再刷新超话', 'warn');
    return;
  }
  const btn = $('#m-topic-refresh');
  btn.disabled = true; btn.textContent = '刷新中…';
  try {
    const r = await api.post('/api/topics/refresh', { account_id: editingId });
    accountTopicsCache = r.topics || [];
    $('#m-topic-status').textContent = `已刷新，共 ${r.count} 个超话`;
    $('#m-topic-status').className = 'ok';
    renderTopicCheckboxes();
    toast('刷新完成', 'good');
  } catch(e) {
    toast('刷新失败：' + e.message, 'err');
    $('#m-topic-status').textContent = '刷新失败：' + e.message;
    $('#m-topic-status').className = 'err';
  } finally {
    btn.disabled = false; btn.textContent = '↻ 刷新';
  }
};

function collectSelectedTopics() {
  const checked = $('#m-topic-checkboxes').querySelectorAll('input[type=checkbox]:checked');
  return Array.from(checked).map(cb => cb.value);
}


/* ===== 交互微动效 ===== */
// 按钮涟漪反馈
document.addEventListener('click', function(e){
  var btn = e.target.closest('.btn');
  if (!btn || btn.disabled) return;
  var r = btn.querySelector('.ripple');
  if (!r) { r = document.createElement('span'); r.className='ripple'; btn.appendChild(r); }
  r.classList.remove('go');
  var rect = btn.getBoundingClientRect();
  r.style.left = (e.clientX - rect.left) + 'px';
  r.style.top  = (e.clientY - rect.top) + 'px';
  void r.offsetWidth;
  r.classList.add('go');
});

// 弹窗通用 Esc 关闭
document.addEventListener('keydown', function(e){
  if (e.key === 'Escape') {
    var open = document.querySelectorAll('.modal-mask:not([hidden])');
    if (open.length) {
      open[open.length-1].hidden = true;
      document.body.classList.remove('modal-open');
    }
  }
});

// 滚动揭示
var revealObserver = null;
function setupReveal() {
  if (revealObserver) return;
  if (!window.IntersectionObserver) {
    document.querySelectorAll('.reveal').forEach(function(el){ el.classList.add('in'); });
    return;
  }
  revealObserver = new IntersectionObserver(function(entries){
    entries.forEach(function(en){ if (en.isIntersecting) { en.target.classList.add('in'); revealObserver.unobserve(en.target); } });
  }, {threshold:0.12});
  document.querySelectorAll('.reveal').forEach(function(el){ revealObserver.observe(el); });
}
function observeNewReveal(root){
  if (!window.IntersectionObserver) { (root||document).querySelectorAll('.reveal:not(.in)').forEach(function(el){ el.classList.add('in'); }); return; }
  if (!revealObserver) { setupReveal(); return; }
  (root||document).querySelectorAll('.reveal:not(.in)').forEach(function(el){ revealObserver.observe(el); });
}

/* ===== 初始化 ===== */
loadVersion();
loadMe();
loadDashboard();
setupReveal();
window._dashInterval = setInterval(()=>{ if (!$('#view-dashboard').hidden) loadDashboard(); }, 30000);

// 一次性事件委托：超话帖子 Lightbox + 展开按钮
var topicPostsBox = document.getElementById('topicPosts');
if (topicPostsBox) {
  topicPostsBox.addEventListener('click', function(e) {
    var img = e.target.closest('[data-lightbox]');
    if (img) openLightbox(img.dataset.lightbox);
    var expandBtn = e.target.closest('.topic-post-expand');
    if (expandBtn) toggleExpand(expandBtn.dataset.target);
  });
}

/* ===== v1.4.0 AI 刷微博 ===== */
var BROWSE_SOURCE_LABEL = {home:'关注', recommend:'推荐', hot:'热搜', search:'搜索', topic:'超话', user:'主页'};
var browseState = {
  accountId: null,
  accounts: [],
  source: 'home',
  cursor: '',
  hasMore: false,
  posts: [],
  loading: false,
  q: '',
  topicId: '',
  uid: '',
  sort: 'time',
  topicsLoaded: false,
  aiText: '',
  aiBusy: false,
  reader: {text: '', mode: '', mid: ''},
  feedSeq: 0, hotSeq: 0, topicsSeq: 0, commentsSeq: 0, archiveSeq: 0,
  statsSeq: 0, readerSeq: 0, curateSeq: 0, feedAbort: null, readerAbort: null,
  pendingActions: {}, pushBusy: false,
};

function browseEscape(value) {
  return esc(value == null ? '' : String(value));
}

/* 微博图床有防盗链：经本站图片代理加载，避免头像/配图 403 */
function browseImage(url, fallback) {
  const value = String(url || '');
  if (!value) return fallback || '/default-avatar.svg';
  if (value.charAt(0) === '/') return value;
  if (!/^https?:\/\//i.test(value)) return fallback || '/default-avatar.svg';
  return '/api/topics/img?url=' + encodeURIComponent(value);
}

async function browseRequest(path, options) {
  const response = await fetch(path, options || {});
  if (response.status === 401) { gotoLogin(); throw new Error('未登录'); }
  let data = null;
  try { data = await response.json(); } catch (e) { data = null; }
  if (!response.ok) {
    const message = (data && (data.detail || data.error)) || ('请求失败 ' + response.status);
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return data == null ? {} : data;
}

function browsePostJson(path, body, signal) {
  return browseRequest(path, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body || {}),
    signal: signal || undefined,
  });
}

function browseSafeHref(url) {
  var value = String(url || '');
  return /^https:\/\//i.test(value) ? value : '#';
}

function browseNum(value) {
  var n = Number(value || 0);
  if (!isFinite(n) || n < 0) n = 0;
  if (n >= 100000000) return (n / 100000000).toFixed(1).replace(/\.0$/, '') + '亿';
  if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + '万';
  return String(Math.round(n));
}

function browseCloseModal(id) {
  var modal = document.getElementById(id);
  if (modal) modal.hidden = true;
  var anyOpen = ['browseCommentsModal','browseArchiveModal','browseReaderModal','browseCenterModal']
    .some(function (mid) { var el = document.getElementById(mid); return el && !el.hidden; });
  if (!anyOpen) document.body.classList.remove('modal-open');
}

function browseScrollBehavior() {
  return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}

function browseIsAbort(error) {
  return error && (error.name === 'AbortError' || /aborted/i.test(error.message || ''));
}

function browseAccount() {
  return (browseState.accounts || []).find(function (item) { return item.id === browseState.accountId; }) || null;
}

function browseCookieLabel(status) {
  var map = {healthy: ['ok', '健康'], expiring: ['warn', '临期'], expired: ['bad', '已过期'], network: ['warn', '网络异常'], error: ['bad', '异常'], unknown: ['gray', '待校验']};
  var pair = map[status] || map.unknown;
  return '<span class="badge ' + pair[0] + '">' + pair[1] + '</span>';
}

function updateBrowseAccountStatus() {
  const box = $('#browseAccountStatus');
  if (!box) return;
  const account = browseAccount();
  if (!account) { box.textContent = '还没有账号，请先到「账号管理」扫码添加'; return; }
  box.innerHTML = browseCookieLabel(account.cookie_status) +
    '<span>以「' + browseEscape(account.name) + '」的身份刷博</span>';
}

function renderBrowseAccounts() {
  const select = $('#browseAccount');
  if (!select) return;
  select.innerHTML = browseState.accounts.map(function (account) {
    return '<option value="' + account.id + '">' + browseEscape(account.name) + (account.enabled ? '' : '（已停用）') + '</option>';
  }).join('');
  select.value = String(browseState.accountId || '');
}

function browseRememberAccount(id) {
  try { localStorage.setItem('wcm-browse-account', String(id)); } catch (e) {}
}

async function loadBrowse() {
  const seq = ++browseState.feedSeq;
  try {
    const accounts = await api.get('/api/accounts');
    if (seq !== browseState.feedSeq) return;
    browseState.accounts = Array.isArray(accounts) ? accounts : [];
    if (!browseState.accounts.length) {
      renderBrowseAccounts();
      $('#browseAccountStatus').textContent = '还没有账号，请先到「账号管理」添加';
      $('#browseFeed').innerHTML = '<div class="ai-placeholder"><span class="ai-placeholder-icon">👥</span><p>先添加一个微博账号，再回来刷博</p></div>';
      return;
    }
    if (!browseState.accountId || !browseState.accounts.some(function (a) { return a.id === browseState.accountId; })) {
      let saved = 0;
      try { saved = Number(localStorage.getItem('wcm-browse-account') || 0); } catch (e) { saved = 0; }
      browseState.accountId = browseState.accounts.some(function (a) { return a.id === saved; })
        ? saved : browseState.accounts[0].id;
    }
    renderBrowseAccounts();
    updateBrowseAccountStatus();
    loadBrowseStats();
    if (!browseState.posts.length && browseState.source !== 'hot') await browseFetchFeed(true);
  } catch (e) {
    toast('加载刷博账号失败：' + (e.message || ''), 'err');
  }
}

function resetBrowseAiPanel(message) {
  browseState.aiText = '';
  $('#browseAiModel').textContent = '';
  $('#browseAiBody').innerHTML = '<div class="ai-placeholder"><span class="ai-placeholder-icon">✨</span><p>' +
    browseEscape(message || '换个信息源后，点「AI 精选」重新分析') + '</p></div>';
  $('#browseCopyAi').disabled = true;
  $('#browsePushTg').disabled = true;
}

function browseSetSource(source) {
  if (browseState.source !== source) { resetBrowseAiPanel(); browseState.curateSeq++; }
  browseState.source = source;
  browseState.cursor = '';
  browseState.posts = [];
  browseState.hasMore = false;
  $$('.browse-source').forEach(function (btn) {
    btn.classList.toggle('active', btn.dataset.source === source);
    btn.setAttribute('aria-pressed', btn.dataset.source === source ? 'true' : 'false');
  });
  $('#browseFeedTitle').textContent = BROWSE_SOURCE_LABEL[source] || source;
  const hotMode = source === 'hot';
  $('#browseHotPanel').hidden = !hotMode;
  $('#browseFeed').hidden = hotMode;
  $('#browseFeed').scrollTop = 0;
  const onlyNew = $('#browseOnlyNew');
  if (onlyNew) {
    onlyNew.disabled = source !== 'home';
    onlyNew.closest('.browse-check').title = source === 'home' ? '' : '只看新内容仅适用于关注信息源';
  }
  $('#browseLoadMore').hidden = true;
  renderBrowseSourceExtra();
  if (hotMode) {
    $('#browseFeedMeta').textContent = '热搜每 3 分钟更新一次，点词条查看相关微博';
    loadBrowseHot(false);
    return;
  }
  if (source === 'topic' && !browseState.topicsLoaded) { loadBrowseTopics(); return; }
  if (source === 'topic' && !browseState.topicId) {
    $('#browseFeed').innerHTML = '<div class="ai-placeholder"><span class="ai-placeholder-icon">💬</span><p>选择一个超话，看看里面的最新讨论</p></div>';
    $('#browseFeedMeta').textContent = '超话列表来自账号关注';
    return;
  }
  if (source === 'search' && !browseState.q) {
    $('#browseFeed').innerHTML = '<div class="ai-placeholder"><span class="ai-placeholder-icon">🔍</span><p>输入关键词或从热搜里挑一个开始搜</p></div>';
    $('#browseFeedMeta').textContent = '搜索会按页加载';
    return;
  }
  if (source === 'user' && !browseState.uid) {
    $('#browseFeed').innerHTML = '<div class="ai-placeholder"><span class="ai-placeholder-icon">👤</span><p>输入 UID 查看某个人的主页</p></div>';
    $('#browseFeedMeta').textContent = '主页按页加载';
    return;
  }
  browseFetchFeed(true);
}

function renderBrowseSourceExtra() {
  const box = $('#browseSourceExtra');
  if (!box) return;
  if (browseState.source === 'search') {
    box.innerHTML = '<input id="browseSearchInput" placeholder="输入关键词，回车搜索" maxlength="100" autocomplete="off" value="' + browseEscape(browseState.q) + '" />' +
      '<button type="button" class="btn btn-primary btn-sm" id="browseSearchGo">搜索</button>';
    const input = $('#browseSearchInput');
    const goSearch = function () {
      browseState.q = input.value.trim().slice(0, 100);
      if (!browseState.q) { toast('请输入搜索关键词', 'warn'); input.focus(); return; }
      browseFetchFeed(true);
    };
    input.onkeydown = function (event) { if (event.key === 'Enter' && !event.isComposing) goSearch(); };
    $('#browseSearchGo').onclick = goSearch;
  } else if (browseState.source === 'topic') {
    box.innerHTML = '<select id="browseTopicSelect"><option value="">加载关注超话…</option></select>' +
      '<select id="browseTopicSort"><option value="time">最新发帖</option><option value="hot">热门</option></select>';
    $('#browseTopicSelect').onchange = function (event) {
      browseState.topicId = event.target.value;
      if (browseState.topicId) browseFetchFeed(true);
    };
    $('#browseTopicSort').onchange = function (event) {
      browseState.sort = event.target.value;
      if (browseState.topicId) browseFetchFeed(true);
    };
    $('#browseTopicSort').value = browseState.sort || 'time';
    if (browseState.topicsLoaded) renderBrowseTopicOptions(browseState.topics || []);
  } else if (browseState.source === 'user') {
    box.innerHTML = '<input id="browseUidInput" placeholder="微博 UID（纯数字）" inputmode="numeric" maxlength="25" autocomplete="off" value="' + browseEscape(browseState.uid) + '" />' +
      '<button type="button" class="btn btn-primary btn-sm" id="browseUidGo">查看主页</button>';
    const input = $('#browseUidInput');
    const goUser = function () {
      browseState.uid = input.value.trim();
      if (!/^\d{1,25}$/.test(browseState.uid)) { toast('请输入纯数字微博 UID', 'warn'); input.focus(); return; }
      browseFetchFeed(true);
    };
    input.onkeydown = function (event) { if (event.key === 'Enter' && !event.isComposing) goUser(); };
    $('#browseUidGo').onclick = goUser;
  } else {
    box.innerHTML = '';
  }
}

async function loadBrowseTopics() {
  const select = $('#browseTopicSelect');
  const accountId = browseState.accountId;
  if (!accountId) return;
  const seq = ++browseState.topicsSeq;
  if (select) { select.disabled = true; select.innerHTML = '<option value="">加载关注超话…</option>'; }
  try {
    const data = await browseRequest('/api/browse/topics?account_id=' + accountId);
    if (seq !== browseState.topicsSeq || accountId !== browseState.accountId) return;
    browseState.topics = data.topics || [];
    browseState.topicsLoaded = true;
    if (browseState.topicId && !browseState.topics.some(function (t) { return t.id === browseState.topicId; })) {
      browseState.topicId = '';
    }
    renderBrowseTopicOptions(browseState.topics);
    if (browseState.source === 'topic' && !browseState.topicId) {
      $('#browseFeed').innerHTML = '<div class="ai-placeholder"><span class="ai-placeholder-icon">💬</span><p>' +
        (browseState.topics.length ? '选择一个超话，看看里面的最新讨论' : '这个账号还没有关注超话') + '</p></div>';
      $('#browseFeedMeta').textContent = '超话列表来自账号关注';
    }
  } catch (e) {
    if (seq !== browseState.topicsSeq) return;
    toast('超话列表加载失败：' + (e.message || ''), 'err');
    const current = $('#browseTopicSelect');
    if (current) current.innerHTML = '<option value="">加载失败，点刷新重试</option>';
  } finally {
    const current = $('#browseTopicSelect');
    if (current && seq === browseState.topicsSeq) current.disabled = false;
  }
}

function renderBrowseTopicOptions(topics) {
  const select = $('#browseTopicSelect');
  if (!select) return;
  if (!topics.length) { select.innerHTML = '<option value="">没有关注的超话</option>'; return; }
  select.innerHTML = '<option value="">选择超话…</option>' + topics.map(function (topic) {
    return '<option value="' + browseEscape(topic.id) + '">' + browseEscape(topic.name) + (topic.done ? '（今日已签）' : '') + '</option>';
  }).join('');
  if (browseState.topicId) select.value = browseState.topicId;
}

async function loadBrowseHot(force) {
  const list = $('#browseHotList');
  const accountId = browseState.accountId;
  if (!list || !accountId) return;
  const seq = ++browseState.hotSeq;
  const refreshBtn = $('#browseHotRefresh');
  if (refreshBtn) refreshBtn.disabled = true;
  list.innerHTML = '<div class="hint" style="padding:8px">加载热搜…</div>';
  try {
    const data = await browseRequest('/api/browse/hot_search?account_id=' + accountId + (force ? '&refresh=true' : ''));
    if (seq !== browseState.hotSeq || accountId !== browseState.accountId) return;
    const items = data.items || [];
    if (data.warning) toast(data.warning, 'warn');
    if (!items.length) {
      list.innerHTML = '<div class="browse-comment-empty">热搜暂不可用 <button type="button" class="btn btn-ghost btn-sm" data-browse-retry="hot">重试</button></div>';
      return;
    }
    list.innerHTML = items.slice(0, 50).map(function (item, index) {
      return '<button type="button" class="browse-hot-item' + (index < 3 ? ' top' : '') + '" data-word="' + browseEscape(item.word) + '" title="' + browseEscape(item.word) + '">' +
        '<span class="rank">' + browseEscape(item.rank || index + 1) + '</span>' +
        '<span class="word">' + browseEscape(item.word) + '</span>' +
        '<span class="heat">' + browseEscape(item.heat ? browseNum(item.heat) : '') + '</span>' +
        '</button>';
    }).join('');
    list.onclick = function (event) {
      if (event.target.closest('[data-browse-retry]')) { loadBrowseHot(true); return; }
      const button = event.target.closest('.browse-hot-item');
      if (!button) return;
      browseState.q = button.dataset.word || '';
      browseSetSource('search');
    };
  } catch (e) {
    if (seq !== browseState.hotSeq) return;
    list.innerHTML = '<div class="browse-comment-empty">' + browseEscape(e.message || '热搜加载失败') +
      ' <button type="button" class="btn btn-ghost btn-sm" data-browse-retry="hot">重试</button></div>';
    list.onclick = function (event) {
      if (event.target.closest('[data-browse-retry]')) loadBrowseHot(true);
    };
  } finally {
    if (refreshBtn && seq === browseState.hotSeq) refreshBtn.disabled = false;
  }
}

async function browseFetchFeed(reset) {
  if (!browseState.accountId) { toast('请先选择刷博账号', 'err'); return; }
  if (!reset && browseState.loading) return;
  if (browseState.source === 'hot') { loadBrowseHot(false); return; }
  if (browseState.source === 'topic' && !browseState.topicId) { toast('请先选择一个超话', 'warn'); return; }
  if (browseState.source === 'user' && !/^\d{1,25}$/.test(browseState.uid || '')) { toast('请输入纯数字微博 UID', 'warn'); return; }
  if (browseState.source === 'search' && !browseState.q) { toast('请输入搜索关键词', 'warn'); return; }
  const seq = ++browseState.feedSeq;
  if (browseState.feedAbort) browseState.feedAbort.abort();
  const controller = window.AbortController ? new AbortController() : null;
  browseState.feedAbort = controller;
  browseState.loading = true;
  const feed = $('#browseFeed');
  const moreBtn = $('#browseLoadMore');
  const refreshBtn = $('#browseRefresh');
  const previousScroll = reset ? 0 : feed.scrollTop;
  feed.hidden = false;
  if (moreBtn) { moreBtn.disabled = true; moreBtn.textContent = reset ? '加载更多' : '加载中…'; }
  if (refreshBtn) refreshBtn.disabled = true;
  if (reset) {
    browseState.cursor = '';
    browseState.posts = [];
    browseState.hasMore = false;
    feed.innerHTML = skeleton(4);
    if (moreBtn) moreBtn.hidden = true;
    $('#browseFeedMeta').textContent = '正在加载…';
  }
  const body = {
    account_id: browseState.accountId,
    source: browseState.source,
    count: 20,
    cursor: reset ? '' : browseState.cursor,
    q: browseState.q,
    topic_id: browseState.topicId,
    uid: browseState.uid,
    sort: browseState.sort,
    unread: browseState.source === 'home' && !!(($('#browseOnlyNew') || {}).checked) && reset,
  };
  try {
    const data = await browsePostJson('/api/browse/feed', body, controller ? controller.signal : null);
    if (seq !== browseState.feedSeq) return;
    const incoming = data.posts || [];
    let added = 0;
    if (reset) {
      browseState.posts = incoming;
      added = incoming.length;
    } else {
      const seen = {};
      browseState.posts.forEach(function (post) { seen[post.mid] = true; });
      incoming.forEach(function (post) {
        if (!seen[post.mid]) { seen[post.mid] = true; browseState.posts.push(post); added++; }
      });
    }
    const nextCursor = data.cursor || '';
    browseState.hasMore = !!data.has_more && incoming.length > 0 && nextCursor !== body.cursor && added > 0;
    browseState.cursor = nextCursor;
    renderBrowseFeed();
    feed.scrollTop = previousScroll;
    $('#browseFeedMeta').textContent = browseState.posts.length + ' 条 · ' +
      (data.fetched_at ? '更新于 ' + String(data.fetched_at).slice(5, 16) : '') +
      (browseState.source === 'home' && body.unread ? ' · 只看新内容' : '') +
      (!reset && added === 0 && incoming.length ? ' · 本页均为已显示内容' : '');
    if (moreBtn) moreBtn.hidden = !browseState.hasMore;
    loadBrowseStats();
  } catch (e) {
    if (seq !== browseState.feedSeq || browseIsAbort(e)) return;
    if (reset) {
      feed.innerHTML = '<div class="ai-placeholder"><span class="ai-placeholder-icon">⚠️</span><p>' +
        browseEscape(e.message || '加载失败') + '</p>' +
        '<button type="button" class="btn btn-primary btn-sm" data-browse-retry="feed">重试</button></div>';
      $('#browseFeedMeta').textContent = '加载失败';
    } else if (moreBtn) {
      moreBtn.hidden = false;
    }
    toast(e.message || '信息流加载失败', 'err');
  } finally {
    if (seq === browseState.feedSeq) {
      browseState.loading = false;
      if (moreBtn) { moreBtn.disabled = false; moreBtn.textContent = '加载更多'; }
      if (refreshBtn) refreshBtn.disabled = false;
    }
  }
}

function browseTextHtml(post, collapsed) {
  const raw = post.text || '';
  const limit = 200;
  const text = collapsed && raw.length > limit ? raw.slice(0, limit) + '…' : raw;
  return linkifyText(esc(text));
}

function browsePostCard(post) {
  const author = post.author || {};
  const stats = post.stats || {};
  const isLong = (post.text || '').length > 200;
  const score = Number(post.ai_score || 0);
  const scoreClass = score >= 70 ? '' : score >= 40 ? ' mid' : ' low';
  const scoreLabel = post.ai_fallback ? '热度 ' : 'AI ';
  const scoreHtml = score > 0
    ? '<span class="browse-score ' + scoreClass.trim() + '" title="' + browseEscape(post.ai_reason || (post.ai_fallback ? '本地热度排序' : 'AI 评分')) + '">' + scoreLabel + score + '</span>'
    : '';
  const tags = (post.tags || []).slice(0, 4).map(function (tag) {
    return '<button class="browse-tag" data-tag="' + browseEscape(tag) + '">#' + browseEscape(tag) + '#</button>';
  }).join('');
  const pics = (post.pics || []).slice(0, 9).map(function (url) {
    const safe = browseEscape(browseImage(url));
    return '<img src="' + safe + '" alt="微博配图，点击查看大图" tabindex="0" role="button" loading="lazy" referrerpolicy="no-referrer" data-browse-lightbox="' + safe + '" onerror="this.classList.add(\'browse-img-broken\');this.alt=\'图片加载失败\'" />';
  }).join('');
  const video = post.video && post.video.cover
    ? '<a class="browse-video" href="' + browseEscape(browseSafeHref(post.video.url)) + '" target="_blank" rel="noopener">' +
        '<img src="' + browseEscape(browseImage(post.video.cover)) + '" alt="" loading="lazy" />' +
        '<span class="play">▶</span>' +
        (post.video.title ? '<span class="caption">' + browseEscape(post.video.title) + '</span>' : '') +
      '</a>' : '';
  const quote = post.retweeted && post.retweeted.text
    ? '<div class="browse-quote"><b>@' + browseEscape((post.retweeted.author || {}).name || '原作者') + '</b>：' +
        linkifyText(esc(String(post.retweeted.text).slice(0, 400))) + '</div>' : '';
  const liked = !!post.liked;
  const favorited = !!post.favorited;
  return '<article class="browse-post' + (post.is_new ? ' is-new' : '') + '" data-mid="' + browseEscape(post.mid) + '">' +
    '<header class="browse-post-head">' +
      '<img class="browse-avatar" src="' + browseEscape(browseImage(author.avatar, '/default-avatar.svg')) + '" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src=\'/default-avatar.svg\'" />' +
      '<div class="browse-meta">' +
        '<div class="browse-author">' + (author.id
          ? '<button type="button" class="browse-author-btn" data-author-uid="' + browseEscape(author.id) + '" title="看 TA 的主页">' + browseEscape(author.name || '未知用户') + '</button>'
          : browseEscape(author.name || '未知用户')) +
          (author.verified ? '<span class="verified" title="认证账号">✔</span>' : '') +
          (post.is_new ? '<span class="browse-new-badge">新</span>' : '') +
        '</div>' +
        '<div class="browse-submeta">' +
          (post.source ? '<span>' + browseEscape(post.source) + '</span>' : '') +
          (post.region ? '<span>' + browseEscape(post.region) + '</span>' : '') +
          (post.is_repost ? '<span>转发</span>' : '') +
        '</div>' +
      '</div>' +
      '<time class="browse-time">' + browseEscape(String(post.created_at || '').slice(5, 16)) + '</time>' +
    '</header>' +
    (post.text ? '<div class="browse-text' + (isLong ? ' is-collapsed' : '') + '">' + browseTextHtml(post, true) + '</div>' +
      (isLong ? '<button type="button" class="btn btn-ghost btn-sm browse-expand" data-action="expand" aria-expanded="false">展开全文</button>' : '') : '') +
    quote +
    (pics ? '<div class="browse-pics' + ((post.pics || []).length === 1 ? ' single' : '') + '">' + pics + '</div>' : '') +
    video +
    (tags ? '<div class="browse-tags">' + tags + '</div>' : '') +
    '<footer class="browse-post-foot">' +
      '<span class="stat">🔁 ' + browseNum(stats.reposts) + '</span>' +
      '<span class="stat">💬 ' + browseNum(stats.comments) + '</span>' +
      '<span class="stat">❤️ ' + browseNum(stats.likes) + '</span>' +
      scoreHtml +
      '<span class="browse-post-actions">' +
        '<button class="browse-act" data-action="explain">AI 解读</button>' +
        '<button class="browse-act" data-action="comments">评论</button>' +
        '<button class="browse-act' + (liked ? ' on' : '') + '" data-action="like">' + (liked ? '已赞' : '点赞') + '</button>' +
        '<button class="browse-act' + (favorited ? ' on' : '') + '" data-action="favorite">' + (favorited ? '已收藏' : '收藏') + '</button>' +
        '<a class="browse-act" href="' + browseEscape(browseSafeHref(post.url)) + '" target="_blank" rel="noopener">原文 ↗</a>' +
      '</span>' +
    '</footer>' +
  '</article>';
}

function renderBrowseFeed() {
  const feed = $('#browseFeed');
  if (!feed) return;
  if (!browseState.posts.length) {
    feed.innerHTML = '<div class="ai-placeholder"><span class="ai-placeholder-icon">🫧</span><p>这一页没有内容，换个信息源或稍后再试</p>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-browse-retry="feed">重新加载</button></div>';
    return;
  }
  feed.innerHTML = browseState.posts.map(browsePostCard).join('');
}

function browseFindPost(mid) {
  return browseState.posts.find(function (post) { return post.mid === mid; });
}

async function browseAction(mid, action, button) {
  const post = browseFindPost(mid);
  if (!post) return;
  const pendingKey = mid + ':' + action;
  if (browseState.pendingActions[pendingKey]) return;
  browseState.pendingActions[pendingKey] = true;
  const stateAction = action === 'like' ? (post.liked ? 'unlike' : 'like') : (post.favorited ? 'unfavorite' : 'favorite');
  if (button) { button.disabled = true; }
  try {
    const result = await browsePostJson('/api/browse/action', {
      account_id: browseState.accountId, mid: mid, action: stateAction,
    });
    post.liked = action === 'like' ? !!result.liked : post.liked;
    post.favorited = action === 'favorite' ? !!result.favorited : post.favorited;
    document.querySelectorAll('.browse-post[data-mid="' + mid + '"] [data-action="' + action + '"]').forEach(function (el) {
      el.classList.toggle('on', action === 'like' ? !!post.liked : !!post.favorited);
      el.textContent = action === 'like' ? (post.liked ? '已赞' : '点赞') : (post.favorited ? '已收藏' : '收藏');
    });
    toast(result.message || '操作成功', 'good');
    loadBrowseStats();
  } catch (e) {
    toast(e.message || '操作失败', 'err');
  } finally {
    delete browseState.pendingActions[pendingKey];
    if (button) { button.disabled = false; }
  }
}

/* ---------- 评论 / 浏览历史 / 早报存档 ---------- */
let browseCommentsMid = '';

async function browseShowComments(mid) {
  browseCommentsMid = mid;
  const seq = ++browseState.commentsSeq;
  const accountId = browseState.accountId;
  $('#browseCommentsTitle').textContent = '评论';
  $('#browseCommentsPost').innerHTML = '<div class="ai-summary-loading"><span class="qr-spinner"></span> 正在读取微博与评论</div>';
  $('#browseCommentsMeta').textContent = '';
  $('#browseCommentsList').innerHTML = '';
  $('#browseCommentsHint').textContent = '评论来自微博，按当前热度/最新混合返回';
  $('#browseCommentsOpen').href = 'https://weibo.com/detail/' + encodeURIComponent(mid);
  $('#browseCommentsModal').hidden = false;
  document.body.classList.add('modal-open');
  const commentsCloseBtn = $('#browseCommentsClose');
  if (commentsCloseBtn) commentsCloseBtn.focus();
  const aiBtn = $('#browseCommentsAi');
  if (aiBtn) aiBtn.disabled = true;
  try {
    const data = await browseRequest('/api/browse/post/' + encodeURIComponent(mid) +
      '?account_id=' + accountId + '&comments=20');
    if (seq !== browseState.commentsSeq) return;
    renderBrowseComments(data.post || {}, data.comments || []);
    if (data.warning) $('#browseCommentsHint').textContent = data.warning;
    if (aiBtn) aiBtn.disabled = false;
  } catch (e) {
    if (seq !== browseState.commentsSeq) return;
    $('#browseCommentsPost').innerHTML = '<div class="ai-summary-error">' + browseEscape(e.message || '读取失败') + '</div>';
    $('#browseCommentsList').innerHTML = '<div class="browse-comment-empty"><button type="button" class="btn btn-ghost btn-sm" id="browseCommentsRetry">重试</button></div>';
    const retry = $('#browseCommentsRetry');
    if (retry) retry.onclick = function () { browseShowComments(mid); };
  }
}

function renderBrowseComments(post, comments) {
  const author = post.author || {};
  const stats = post.stats || {};
  $('#browseCommentsPost').innerHTML =
    '<div class="cp-head"><b>' + browseEscape(author.name || '未知用户') + '</b>' +
      '<span>' + browseEscape(String(post.created_at || '').slice(5, 16)) + '</span>' +
      '<span>🔁 ' + browseNum(stats.reposts) + ' · 💬 ' + browseNum(stats.comments) + ' · ❤️ ' + browseNum(stats.likes) + '</span>' +
    '</div>' + linkifyText(esc(String(post.text || '').slice(0, 600)));
  $('#browseCommentsMeta').textContent = comments.length ? ('评论样本 · ' + comments.length + ' 条') : '暂时没有取到评论';
  if (!comments.length) {
    $('#browseCommentsList').innerHTML = '<div class="browse-comment-empty">没有评论样本，可能评论已关闭或接口限流</div>';
    return;
  }
  $('#browseCommentsList').innerHTML = comments.map(function (item) {
    const user = item.author || {};
    return '<div class="browse-comment">' +
      '<div class="browse-comment-head"><b>' + browseEscape(user.name || '匿名') + '</b>' +
        '<span>' + browseEscape(String(item.created_at || '').slice(5, 16)) + '</span>' +
        '<span class="likes">❤️ ' + browseNum(item.likes) + '</span></div>' +
      '<div>' + linkifyText(esc(item.text || '')) + '</div>' +
    '</div>';
  }).join('');
}

async function browseOpenArchive(kind) {
  browseState.archiveKind = kind;
  const seq = ++browseState.archiveSeq;
  const accountId = browseState.accountId;
  $('#browseArchiveTitle').textContent = kind === 'history' ? '浏览历史' : '早报存档';
  $('#browseArchiveEyebrow').textContent = kind === 'history' ? '最近读过' : 'AI 早报';
  const list = $('#browseArchiveList');
  list.innerHTML = '<div class="ai-summary-loading"><span class="qr-spinner"></span> 正在读取记录</div>';
  $('#browseArchiveModal').hidden = false;
  document.body.classList.add('modal-open');
  try {
    if (kind === 'history') {
      const data = await browseRequest('/api/browse/history?account_id=' + accountId + '&limit=50');
      if (seq !== browseState.archiveSeq) return;
      const items = data.items || [];
      if (!items.length) {
        list.innerHTML = '<div class="browse-comment-empty">还没有浏览记录，先去刷几条微博</div>';
        return;
      }
      list.innerHTML = items.map(function (item) {
        const post = item.post || {};
        const author = post.author || {};
        return '<button class="browse-archive-item" data-mid="' + browseEscape(item.mid) + '">' +
          '<span class="browse-archive-main"><b>' + browseEscape(author.name || '未知作者') + '</b>' +
            '<p>' + browseEscape(String(post.text || '').slice(0, 140)) + '</p></span>' +
          '<span class="browse-archive-meta">' + browseEscape(String(post.created_at || '').slice(5, 16)) + '<br>' +
            (item.ai_score ? '<span class="browse-score">AI ' + item.ai_score + '</span>' : '') + '</span>' +
        '</button>';
      }).join('');
      list.onclick = function (event) {
        const button = event.target.closest('.browse-archive-item');
        if (!button) return;
        browseCloseModal('browseArchiveModal');
        browseShowComments(button.dataset.mid);
      };
    } else {
      const data = await browseRequest('/api/browse/digests?account_id=' + accountId + '&limit=30');
      if (seq !== browseState.archiveSeq) return;
      const items = data.items || [];
      if (!items.length) {
        list.innerHTML = '<div class="browse-comment-empty">还没有早报，点「AI 早报」生成第一份</div>';
        return;
      }
      list.innerHTML = items.map(function (item, index) {
        return '<button class="browse-archive-item" data-idx="' + index + '">' +
          '<span class="browse-archive-main"><b>' + browseEscape(item.title || 'AI 微博早报') + '</b>' +
            '<p>' + browseEscape(String(item.summary || '').replace(/[#*\n]/g, ' ').slice(0, 160)) + '</p></span>' +
          '<span class="browse-archive-meta">' + browseEscape(String(item.created_at || '').slice(5, 16)) + '</span>' +
        '</button>';
      }).join('');
      list.onclick = function (event) {
        const button = event.target.closest('.browse-archive-item');
        if (!button) return;
        const item = items[Number(button.dataset.idx)];
        if (!item) return;
        browseCloseModal('browseArchiveModal');
        browseReaderOpen('早报存档', item.title || 'AI 微博早报', String(item.created_at || '').slice(5, 16));
        $('#browseReaderBody').innerHTML = formatAiSummary(item.summary || '');
        browseState.reader.text = item.summary || '';
        browseState.reader.mode = 'digest';
        $('#browseReaderBadge').className = 'run-state-badge success';
        $('#browseReaderBadge').textContent = '存档';
        $('#browseDraftComment').hidden = true;
        const copyBtn = $('#browseReaderCopy');
        const pushBtn = $('#browseReaderPush');
        if (copyBtn) copyBtn.disabled = !item.summary;
        if (pushBtn) pushBtn.disabled = !item.summary;
        $('#browseReaderModal').dataset.mid = '';
      };
    }
  } catch (e) {
    if (seq !== browseState.archiveSeq) return;
    list.innerHTML = '<div class="ai-summary-error">' + browseEscape(e.message || '读取记录失败') + '</div>';
  }
}

/* ===== v1.4.1 消息中心 / 账号中心 ===== */
var BROWSE_CENTER_TABS = {
  messages: [['mentions', '@我'], ['comments', '收到的评论'], ['likes', '收到的赞'], ['dm', '私信']],
  social: [['following', '我关注的'], ['fans', '粉丝']],
  favorites: [['favorites', '我的收藏']],
  search: [['search', '找用户']],
};
var browseCenterState = {group: 'messages', tab: 'mentions', page: 1, hasMore: false, q: '', loading: false, seq: 0, profileSeq: 0, seen: {}};

function browseCenterTitle(group) {
  return {messages: '消息中心', social: '关注 / 粉丝', favorites: '我的收藏', search: '找用户'}[group] || '账号中心';
}

async function browseOpenCenter(group) {
  if (!browseState.accountId) { toast('请先选择刷博账号', 'err'); return; }
  browseCenterState.group = group;
  browseCenterState.tab = (BROWSE_CENTER_TABS[group] || [['mentions']])[0][0];
  browseCenterState.page = 1;
  browseCenterState.seen = {};
  const searchInput = $('#browseCenterSearchInput');
  if (searchInput) searchInput.value = group === 'search' ? browseCenterState.q : '';
  $('#browseCenterTitle').textContent = browseCenterTitle(group);
  $('#browseCenterModal').hidden = false;
  document.body.classList.add('modal-open');
  const centerCloseBtn = $('#browseCenterClose');
  if (centerCloseBtn) centerCloseBtn.focus();
  renderBrowseCenterTabs();
  loadBrowseCenterProfile();
  loadBrowseCenterList(true);
}

function renderBrowseCenterTabs() {
  const tabs = BROWSE_CENTER_TABS[browseCenterState.group] || [];
  $('#browseCenterTabs').innerHTML = tabs.map(function (pair) {
    return '<button class="browse-center-tab' + (pair[0] === browseCenterState.tab ? ' active' : '') +
      '" data-tab="' + pair[0] + '">' + pair[1] + '</button>';
  }).join('');
  $('#browseCenterSearch').hidden = browseCenterState.group !== 'search';
  $$('#browseCenterTabs .browse-center-tab').forEach(function (btn) {
    btn.onclick = function () {
      if (browseCenterState.tab === btn.dataset.tab && !browseCenterState.loading) return;
      browseCenterState.tab = btn.dataset.tab;
      browseCenterState.page = 1;
      browseCenterState.seen = {};
      renderBrowseCenterTabs();
      loadBrowseCenterList(true);
    };
  });
}

async function loadBrowseCenterProfile() {
  const box = $('#browseCenterProfile');
  const accountId = browseState.accountId;
  const seq = ++browseCenterState.profileSeq;
  box.innerHTML = '<span class="hint">正在读取账号资料…</span>';
  try {
    const data = await browseRequest('/api/browse/me?account_id=' + accountId);
    if (seq !== browseCenterState.profileSeq || accountId !== browseState.accountId) return;
    const p = data.profile || {};
    box.innerHTML = '<img src="' + browseEscape(browseImage(p.avatar)) + '" alt="" />' +
      '<div><div class="bc-name">' + browseEscape(p.name || '微博账号') + (p.verified ? ' ✓' : '') + '</div>' +
      '<div class="bc-sub">关注 ' + (p.following_count || 0) + ' · 粉丝 ' + (p.followers || 0) +
      ' · 微博 ' + browseNum(p.statuses) + (p.description ? '<br>' + browseEscape(p.description) : '') + '</div></div>';
  } catch (e) {
    if (seq !== browseCenterState.profileSeq) return;
    box.innerHTML = '<span class="hint">资料读取失败：' + browseEscape(e.message || '') + '</span>';
  }
}

function browseCenterUserItem(user) {
  return '<button class="browse-center-item" data-uid="' + browseEscape(user.id) + '">' +
    '<img src="' + browseEscape(browseImage(user.avatar)) + '" alt="" />' +
    '<span class="browse-center-main"><b>' + browseEscape(user.name || '未知用户') + (user.verified ? ' ✓' : '') + '</b>' +
    '<p>' + browseEscape(user.description || user.verified_reason || '') + '</p></span>' +
    '<span class="browse-center-side">粉丝 ' + browseNum(user.followers) + '<br>' +
    (user.following ? '已关注' : (user.follow_me ? '关注了你' : '')) + '</span></button>';
}

function browseCenterMessageItem(item) {
  const author = item.author || {};
  const clickable = item.mid ? 'button' : 'div';
  return '<' + clickable + ' class="browse-center-item"' + (item.mid ? ' data-mid="' + browseEscape(item.mid) + '"' : '') + '>' +
    '<img src="' + browseEscape(browseImage(author.avatar)) + '" alt="" />' +
    '<span class="browse-center-main"><b>' + browseEscape(author.name || '未知用户') + '</b>' +
    '<p>' + browseEscape(item.text || item.post_text || '') + '</p></span>' +
    '<span class="browse-center-side">' + browseEscape(String(item.created_at || '').slice(5, 16)) +
    (item.unread ? '<br><span class="browse-center-unread">' + item.unread + '</span>' : '') + '</span></' + clickable + '>';
}

async function loadBrowseCenterList(reset, append) {
  if (!append && browseCenterState.loading && !reset) return;
  const seq = ++browseCenterState.seq;
  const accountId = browseState.accountId;
  const group = browseCenterState.group;
  const tab = browseCenterState.tab;
  const page = append ? browseCenterState.page + 1 : 1;
  const list = $('#browseCenterList');
  const meta = $('#browseCenterMeta');
  const moreBtn = $('#browseCenterMore');
  browseCenterState.loading = true;
  if (moreBtn) { moreBtn.disabled = true; moreBtn.textContent = append ? '加载中…' : '加载更多'; }
  $$('#browseCenterTabs .browse-center-tab').forEach(function (btn) { btn.disabled = true; });
  if (reset) {
    browseCenterState.page = 1;
    browseCenterState.seen = {};
    list.innerHTML = '<div class="ai-summary-loading"><span class="qr-spinner"></span> 正在读取</div>';
    meta.textContent = '';
    if (moreBtn) moreBtn.hidden = true;
  }
  try {
    let data;
    let html = '';
    let count = 0;
    let totalText = '';
    if (group === 'messages') {
      data = await browseRequest('/api/browse/messages?account_id=' + accountId + '&kind=' + tab + '&page=' + page);
      const items = (data.items || []).filter(function (item) {
        const key = 'm:' + (item.id || item.mid || (item.author || {}).id + ':' + item.text);
        if (browseCenterState.seen[key]) return false;
        browseCenterState.seen[key] = true;
        return true;
      });
      count = items.length;
      html = items.map(browseCenterMessageItem).join('');
      totalText = '第 ' + page + ' 页' + (data.unread ? ' · 未读 ' + data.unread : '');
    } else if (group === 'favorites') {
      data = await browseRequest('/api/browse/favorites?account_id=' + accountId + '&page=' + page);
      const posts = (data.posts || []).filter(function (post) {
        const key = 'p:' + post.mid;
        if (browseCenterState.seen[key]) return false;
        browseCenterState.seen[key] = true;
        return true;
      });
      count = posts.length;
      html = posts.map(function (post) {
        return browseCenterMessageItem({mid: post.mid, author: post.author, text: post.text, created_at: post.created_at});
      }).join('');
      totalText = '第 ' + page + ' 页收藏';
    } else {
      const q = group === 'search' ? browseCenterState.q : '';
      if (group === 'search' && !q) {
        meta.textContent = '输入昵称关键词后搜索，点击用户可看其主页微博';
        list.innerHTML = '<div class="browse-comment-empty">先输入关键词</div>';
        browseCenterState.hasMore = false;
        if (moreBtn) moreBtn.hidden = true;
        return;
      }
      data = await browseRequest('/api/browse/social?account_id=' + accountId +
        '&kind=' + tab + '&page=' + page + (q ? '&q=' + encodeURIComponent(q) : ''));
      const users = (data.users || []).filter(function (user) {
        const key = 'u:' + user.id;
        if (!user.id || browseCenterState.seen[key]) return false;
        browseCenterState.seen[key] = true;
        return true;
      });
      count = users.length;
      html = users.map(browseCenterUserItem).join('');
      totalText = '共 ' + browseNum(data.total || users.length) + ' 人 · 第 ' + page + ' 页，点击看主页微博';
    }
    if (seq !== browseCenterState.seq || accountId !== browseState.accountId) return;
    browseCenterState.page = page;
    browseCenterState.hasMore = !!data.has_more && count > 0;
    if (append) {
      if (html) list.insertAdjacentHTML('beforeend', html);
      if (!count) browseCenterState.hasMore = false;
    } else {
      list.innerHTML = html || ('<div class="browse-comment-empty">' +
        (group === 'favorites' ? '还没有收藏的微博，刷博时点「收藏」即可' : '暂时没有内容') + '</div>');
    }
    meta.textContent = (append || count) ? totalText : '暂时没有内容';
    if (moreBtn) moreBtn.hidden = !browseCenterState.hasMore;
    list.onclick = function (event) {
      const userBtn = event.target.closest('[data-uid]');
      if (userBtn) {
        browseCloseModal('browseCenterModal');
        browseState.uid = userBtn.dataset.uid;
        browseSetSource('user');
        return;
      }
      const postBtn = event.target.closest('[data-mid]');
      if (postBtn) {
        browseCloseModal('browseCenterModal');
        browseShowComments(postBtn.dataset.mid);
      }
    };
  } catch (e) {
    if (seq !== browseCenterState.seq) return;
    if (append) {
      toast(e.message || '加载更多失败', 'err');
      if (moreBtn) moreBtn.hidden = false;
    } else {
      meta.textContent = '';
      list.innerHTML = '<div class="ai-summary-error">' + browseEscape(e.message || '读取失败') + '</div>' +
        '<div class="browse-comment-empty"><button type="button" class="btn btn-ghost btn-sm" id="browseCenterRetry">重试</button></div>';
      const retry = $('#browseCenterRetry');
      if (retry) retry.onclick = function () { loadBrowseCenterList(true); };
      if (moreBtn) moreBtn.hidden = true;
    }
  } finally {
    if (seq === browseCenterState.seq) {
      browseCenterState.loading = false;
      if (moreBtn) { moreBtn.disabled = false; moreBtn.textContent = '加载更多'; }
      $$('#browseCenterTabs .browse-center-tab').forEach(function (btn) { btn.disabled = false; });
    }
  }
}

function browseReaderOpen(eyebrow, title, sub) {
  $('#browseReaderEyebrow').textContent = eyebrow;
  $('#browseReaderTitle').textContent = title;
  $('#browseReaderSub').textContent = sub || '';
  const body = $('#browseReaderBody');
  body.innerHTML = '<div class="ai-summary-loading"><span class="qr-spinner"></span> 正在请求 AI</div>';
  body.classList.remove('streaming');
  $('#browseReaderBadge').className = 'run-state-badge running';
  $('#browseReaderBadge').textContent = '生成中';
  $('#browseDraftComment').hidden = true;
  const copyBtn = $('#browseReaderCopy');
  const pushBtn = $('#browseReaderPush');
  if (copyBtn) copyBtn.disabled = true;
  if (pushBtn) pushBtn.disabled = true;
  browseState.reader = {text: '', mode: '', mid: ''};
  $('#browseReaderModal').hidden = false;
  document.body.classList.add('modal-open');
}

function browseReaderClose() {
  browseState.readerSeq++;
  if (browseState.readerAbort) browseState.readerAbort.abort();
  browseCloseModal('browseReaderModal');
}

async function browseStreamInto(path, payload, mode, mid) {
  const body = $('#browseReaderBody');
  const seq = ++browseState.readerSeq;
  if (browseState.readerAbort) browseState.readerAbort.abort();
  const controller = window.AbortController ? new AbortController() : null;
  browseState.readerAbort = controller;
  browseState.reader.mode = mode;
  browseState.reader.mid = mid || '';
  body.classList.add('streaming');
  const stopBtn = $('#browseReaderStop');
  if (stopBtn) stopBtn.hidden = false;
  let text = '';
  let reasoningBlock = null;
  const contentDiv = document.createElement('div');
  contentDiv.className = 'browse-reader-content';
  let mounted = false;
  const ensureMounted = function () {
    if (!mounted) { mounted = true; body.replaceChildren(contentDiv); }
  };
  try {
    const response = await fetch(path, {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
      signal: controller ? controller.signal : undefined,
    });
    if (response.status === 401) { gotoLogin(); throw new Error('未登录'); }
    const type = response.headers.get('content-type') || '';
    if (!response.ok || !type.includes('text/event-stream')) {
      let data = null;
      try { data = await response.json(); } catch (e) { data = null; }
      throw new Error((data && (data.detail || data.error)) || ('请求失败 ' + response.status));
    }
    let error = '';
    await consumeEventStream(response, function (event) {
      if (seq !== browseState.readerSeq) return;
      if (event.reasoning) {
        ensureMounted();
        if (!reasoningBlock) {
          reasoningBlock = createReasoningBlock();
          contentDiv.before(reasoningBlock.el);
        }
        reasoningBlock.append(event.reasoning);
        body.scrollTop = body.scrollHeight;
      }
      if (event.text) {
        ensureMounted();
        text += event.text;
        contentDiv.innerHTML = formatAiSummary(text);
        body.scrollTop = body.scrollHeight;
      }
      if (event.error) error = event.error;
    });
    if (reasoningBlock) reasoningBlock.finish(error ? 'error' : 'done');
    if (seq !== browseState.readerSeq) return text;
    if (error && !text.trim()) throw new Error(error);
    if (!text.trim()) throw new Error('AI 没有返回正文，请重试');
    browseState.reader.text = text;
    $('#browseReaderBadge').className = 'run-state-badge success';
    $('#browseReaderBadge').textContent = error ? '部分完成' : '完成';
    if (error) toast('AI 输出中断，已保留已生成部分：' + error, 'warn');
    const copyBtn = $('#browseReaderCopy');
    const pushBtn = $('#browseReaderPush');
    if (copyBtn) copyBtn.disabled = false;
    if (pushBtn) pushBtn.disabled = false;
    return text;
  } catch (e) {
    if (reasoningBlock) reasoningBlock.finish(browseIsAbort(e) ? 'abort' : 'error');
    if (seq !== browseState.readerSeq || browseIsAbort(e)) return text;
    ensureMounted();
    if (text.trim()) contentDiv.innerHTML = formatAiSummary(text);
    const errDiv = document.createElement('div');
    errDiv.className = 'ai-summary-error';
    errDiv.textContent = (e.message || '生成失败') + '，可关闭后重试';
    body.appendChild(errDiv);
    if (text.trim()) {
      browseState.reader.text = text;
      const copyBtn = $('#browseReaderCopy');
      const pushBtn = $('#browseReaderPush');
      if (copyBtn) copyBtn.disabled = false;
      if (pushBtn) pushBtn.disabled = false;
    }
    $('#browseReaderBadge').className = 'run-state-badge failed';
    $('#browseReaderBadge').textContent = text.trim() ? '部分完成' : '失败';
    throw e;
  } finally {
    if (seq === browseState.readerSeq) {
      body.classList.remove('streaming');
      const stopBtn = $('#browseReaderStop');
      if (stopBtn) stopBtn.hidden = true;
    }
  }
}

async function browseExplain(mid) {
  const post = browseFindPost(mid);
  const author = (post && (post.author || {}).name) || '这条微博';
  const timeText = post ? String(post.created_at || '').slice(5, 16) : '将实时读取原文';
  browseReaderOpen('AI 解读', '这条微博值不值得看？', author + ' · ' + timeText);
  $('#browseReaderModal').dataset.mid = mid;
  try {
    const text = await browseStreamInto('/api/browse/ai/explain',
      {account_id: browseState.accountId, mid: mid, comments: 8}, 'explain', mid);
    if (text && browseState.reader.mid === mid) $('#browseDraftComment').hidden = false;
  } catch (e) { /* 已在弹窗内提示 */ }
}

async function browseDigest() {
  if (!browseState.accountId) { toast('请先选择账号', 'err'); return; }
  if (browseState.source === 'search' && !browseState.q) { toast('请先输入搜索关键词', 'warn'); return; }
  if (browseState.source === 'topic' && !browseState.topicId) { toast('请先选择一个超话', 'warn'); return; }
  if (browseState.source === 'user' && !/^\d{1,25}$/.test(browseState.uid || '')) { toast('请输入纯数字微博 UID', 'warn'); return; }
  const source = browseState.source === 'hot' ? 'hot' : browseState.source;
  const sampleLabel = source === 'hot' ? '热搜 + 推荐' : ('样本 ' + browseState.posts.length + ' 条');
  browseReaderOpen('AI 早报', '今天微博上发生了什么？', BROWSE_SOURCE_LABEL[source] + ' · ' + sampleLabel);
  $('#browseReaderModal').dataset.mid = '';
  try {
    await browseStreamInto('/api/browse/ai/digest', {
      account_id: browseState.accountId, source: source, count: 40,
      q: browseState.q, topic_id: browseState.topicId, uid: browseState.uid, sort: browseState.sort,
    }, 'digest', '');
  } catch (e) { /* 弹窗内已提示 */ }
}

async function browseDraftComment() {
  const mid = $('#browseReaderModal').dataset.mid;
  if (!mid) return;
  const button = $('#browseDraftComment');
  button.disabled = true;
  const body = $('#browseReaderBody');
  try {
    const data = await browsePostJson('/api/browse/ai/comment', {account_id: browseState.accountId, mid: mid});
    if (!data.ok) { toast(data.error || '生成失败', 'err'); return; }
    const existing = body.querySelector('.browse-draft');
    if (existing) existing.remove();
    const draft = document.createElement('div');
    draft.className = 'browse-draft';
    draft.innerHTML = (data.reasoning
        ? '<details class="ai-reasoning"><summary>💭 思考过程 · ' + String(data.reasoning).length +
          ' 字</summary><div class="ai-reasoning-body">' + browseEscape(data.reasoning) + '</div></details>'
        : '') +
      '<p><b>AI 评论草稿</b>（' + browseEscape(data.tone || '自然') + ' · 风险 ' + browseEscape(data.risk || 'medium') + '）</p>' +
      '<textarea id="browseDraftText">' + browseEscape(data.comment) + '</textarea>' +
      '<p class="hint">评论不会自动发送。复制后到微博手动发布，或按自己的语气改一改。</p>' +
      '<div class="form-actions"><button class="btn btn-ghost btn-sm" id="browseDraftCopy">复制草稿</button></div>';
    body.appendChild(draft);
    draft.scrollIntoView({block: 'nearest'});
    const copyBtn = draft.querySelector('#browseDraftCopy');
    copyBtn.onclick = async function () {
      try {
        await navigator.clipboard.writeText(draft.querySelector('#browseDraftText').value);
        toast('评论草稿已复制', 'good');
      } catch (e) { toast('复制失败，请手动选择文本', 'err'); }
    };
  } catch (e) {
    toast(e.message || '生成失败', 'err');
  } finally {
    button.disabled = false;
  }
}

async function browseCurate() {
  if (!browseState.accountId) { toast('请先选择账号', 'err'); return; }
  if (browseState.aiBusy) return;
  const hotMode = browseState.source === 'hot';
  if (!browseState.posts.length && !hotMode) {
    toast('先加载一页信息流，再让 AI 精选', 'warn');
    return;
  }
  browseState.aiBusy = true;
  const seq = ++browseState.curateSeq;
  const accountId = browseState.accountId;
  const sourceSnapshot = browseState.source;
  const button = $('#browseAiCurate');
  const old = button.innerHTML;
  button.disabled = true;
  button.innerHTML = '<span class="btn-spinner"></span>分析中';
  $('#browseAiBody').innerHTML = '<div class="ai-summary-loading"><span class="qr-spinner"></span> ' +
    (hotMode ? '正在读取推荐流作为热搜样本' : ('正在读这 ' + Math.min(browseState.posts.length, 40) + ' 条微博')) + '</div>';
  try {
    const mids = hotMode ? [] : browseState.posts.slice(0, 40).map(function (post) { return post.mid; });
    const data = await browsePostJson('/api/browse/ai/curate', {
      account_id: browseState.accountId,
      source: hotMode ? 'recommend' : browseState.source,
      count: 40,
      q: browseState.q,
      topic_id: browseState.topicId,
      uid: browseState.uid,
      sort: browseState.sort,
      mids: mids,
      focus: ($('#browseAiFocus').value || '').trim(),
    });
    if (seq !== browseState.curateSeq || accountId !== browseState.accountId || sourceSnapshot !== browseState.source) return;
    if (!data.ok) throw new Error(data.error || 'AI 精选失败');
    renderBrowseCurate(data);
    if (window.innerWidth <= 1280) {
      const panel = document.querySelector('.browse-ai');
      if (panel) panel.scrollIntoView({behavior: browseScrollBehavior(), block: 'start'});
    }
  } catch (e) {
    if (seq !== browseState.curateSeq) return;
    $('#browseAiBody').innerHTML = '<div class="ai-summary-error">' + browseEscape(e.message || 'AI 精选失败') + '</div>';
    toast(e.message || 'AI 精选失败', 'err');
    if (window.innerWidth <= 1280) {
      const panel = document.querySelector('.browse-ai');
      if (panel) panel.scrollIntoView({behavior: browseScrollBehavior(), block: 'start'});
    }
  } finally {
    if (seq === browseState.curateSeq) browseState.aiBusy = false;
    button.disabled = false;
    button.innerHTML = old;
  }
}

function renderBrowseCurate(data) {
  const picks = data.picks || [];
  const themes = data.themes || [];
  const fallback = !!data.fallback;
  $('#browseAiModel').textContent = fallback ? '本地热度排序' : (data.model ? ('模型 ' + data.model) : '');
  let html = '';
  if (data.reasoning) {
    html += '<details class="ai-reasoning"><summary>💭 思考过程 · ' + String(data.reasoning).length +
      ' 字</summary><div class="ai-reasoning-body">' + browseEscape(data.reasoning) + '</div></details>';
  }
  if (data.overview) html += '<div class="browse-overview">' + browseEscape(data.overview) + '</div>';
  if (data.fallback_reason) html += '<div class="browse-fallback">' + browseEscape(data.fallback_reason) + '</div>';
  if (themes.length) {
    html += '<div class="browse-themes">' + themes.map(function (theme) {
      return '<span class="browse-theme"><b>' + browseEscape(theme.title) + '</b> · ' + browseEscape(theme.summary) + '</span>';
    }).join('') + '</div>';
  }
  if (!picks.length) {
    html += '<div class="ai-placeholder"><span class="ai-placeholder-icon">🫧</span><p>这批内容里没有特别值得推荐的，换个信息源试试</p></div>';
  } else {
    html += '<div class="browse-picks">' + picks.map(function (pick, index) {
      const post = pick.post || {};
      const author = (post.author || {}).name || '未知作者';
      const text = String(post.text || '').replace(/\s+/g, ' ').slice(0, 90);
      return '<div class="browse-pick" role="button" tabindex="0" aria-label="定位到这条微博" data-mid="' + browseEscape(pick.mid) + '">' +
        '<div class="browse-pick-head"><strong>' + (index + 1) + '. ' + browseEscape(author) + '</strong>' +
          '<span class="browse-score ' + (pick.score >= 70 ? '' : pick.score >= 40 ? 'mid' : 'low') + '">' + (fallback ? '热度 ' : 'AI ') + pick.score + '</span></div>' +
        '<div class="browse-pick-reason">' + browseEscape(pick.reason) + '</div>' +
        '<div class="browse-pick-text">' + browseEscape(text) + (text.length >= 90 ? '…' : '') + '</div>' +
        '</div>';
    }).join('') + '</div>';
  }
  $('#browseAiBody').innerHTML = html;

  const lines = [fallback ? '信息流精选（本地热度排序）' : ('AI 精选 · ' + (data.model || ''))];
  if (data.overview) lines.push(data.overview);
  picks.forEach(function (pick, index) {
    const post = pick.post || {};
    lines.push((index + 1) + '. ' + ((post.author || {}).name || '') + '（AI ' + pick.score + '）' + pick.reason);
  });
  browseState.aiText = lines.join('\n');
  $('#browseCopyAi').disabled = false;
  $('#browsePushTg').disabled = false;

  $('#browseAiBody').querySelectorAll('.browse-pick').forEach(function (el) {
    el.onkeydown = function (event) {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); el.click(); }
    };
    el.onclick = function () {
      const card = document.querySelector('.browse-post[data-mid="' + el.dataset.mid + '"]');
      if (!card) { browseExplain(el.dataset.mid); return; }
      card.scrollIntoView({behavior: browseScrollBehavior(), block: 'center'});
      card.classList.add('flash');
      setTimeout(function () { card.classList.remove('flash'); }, 1600);
    };
  });

  picks.forEach(function (pick) {
    const post = browseFindPost(pick.mid);
    if (post) {
      post.ai_score = pick.score;
      post.ai_reason = pick.reason;
      post.ai_tags = pick.tags || [];
      post.ai_fallback = fallback;
    }
    document.querySelectorAll('.browse-post[data-mid="' + pick.mid + '"]').forEach(function (card) {
      const foot = card.querySelector('.browse-post-foot');
      if (!foot) return;
      let chip = foot.querySelector('.browse-score');
      if (!chip) {
        chip = document.createElement('span');
        const anchor = foot.querySelector('.browse-post-actions');
        foot.insertBefore(chip, anchor);
      }
      chip.className = 'browse-score ' + (pick.score >= 70 ? '' : pick.score >= 40 ? 'mid' : 'low');
      chip.textContent = (fallback ? '热度 ' : 'AI ') + pick.score;
      chip.title = pick.reason || '';
    });
  });
  loadBrowseStats();
}

async function loadBrowseStats() {
  const accountId = browseState.accountId;
  const seq = ++browseState.statsSeq;
  if (!accountId) { $('#browseStats').innerHTML = ''; return; }
  try {
    const data = await browseRequest('/api/browse/stats?account_id=' + accountId);
    if (seq !== browseState.statsSeq || accountId !== browseState.accountId) return;
    $('#browseStats').innerHTML =
      '<span>已读 <b>' + browseNum(data.posts) + '</b></span>' +
      '<span>AI 评分 <b>' + browseNum(data.scored) + '</b></span>' +
      '<span>互动 <b>' + browseNum(data.actions) + '</b></span>';
  } catch (e) {
    if (seq === browseState.statsSeq) $('#browseStats').innerHTML = '<span>统计暂不可用</span>';
  }
}

async function browseCopyAi() {
  if (!browseState.aiText) return;
  try { await navigator.clipboard.writeText(browseState.aiText); toast('已复制', 'good'); }
  catch (e) { toast('复制失败，请手动选择', 'err'); }
}

async function browsePushAi() {
  if (!browseState.aiText || browseState.pushBusy) return;
  browseState.pushBusy = true;
  const btn = $('#browsePushTg');
  if (btn) btn.disabled = true;
  try {
    const data = await browsePostJson('/api/browse/push_tg', {
      account_id: browseState.accountId, title: 'AI 刷微博 · 精选', text: browseState.aiText,
    });
    toast(data.message || (data.ok ? '已推送' : '推送失败'), data.ok ? 'good' : 'err');
  } catch (e) { toast(e.message || '推送失败', 'err'); }
  finally { browseState.pushBusy = false; if (btn) btn.disabled = !browseState.aiText; }
}

/* 事件绑定 */
(function bindBrowseEvents() {
  const accountSelect = $('#browseAccount');
  if (accountSelect) {
    accountSelect.onchange = function () {
      browseState.accountId = Number(accountSelect.value) || null;
      browseRememberAccount(browseState.accountId);
      browseState.posts = [];
      browseState.cursor = '';
      browseState.hasMore = false;
      browseState.topicId = '';
      browseState.topicsLoaded = false;
      browseState.topics = [];
      browseState.feedSeq++; browseState.hotSeq++; browseState.topicsSeq++;
      browseState.commentsSeq++; browseState.archiveSeq++; browseState.statsSeq++;
      browseState.curateSeq++;
      if (browseState.feedAbort) browseState.feedAbort.abort();
      browseCenterState.seq++; browseCenterState.profileSeq++;
      resetBrowseAiPanel('账号已切换，点「AI 精选」重新分析');
      $('#browseStats').innerHTML = '';
      $('#browseFeed').innerHTML = skeleton(4);
      $('#browseLoadMore').hidden = true;
      updateBrowseAccountStatus();
      loadBrowseStats();
      renderBrowseSourceExtra();
      if (browseState.source === 'hot') loadBrowseHot(false);
      else if (browseState.source === 'topic') loadBrowseTopics();
      else browseFetchFeed(true);
    };
  }
  $$('.browse-source').forEach(function (button) {
    button.onclick = function () {
      if (button.dataset.source !== browseState.source) browseSetSource(button.dataset.source);
    };
  });
  const refresh = $('#browseRefresh');
  if (refresh) refresh.onclick = function () {
    if (browseState.source === 'hot') { loadBrowseHot(true); return; }
    if (browseState.source === 'topic' && !browseState.topicsLoaded) { loadBrowseTopics(); return; }
    browseFetchFeed(true);
  };
  const onlyNew = $('#browseOnlyNew');
  if (onlyNew) onlyNew.onchange = function () {
    if (browseState.source === 'home') { resetBrowseAiPanel('样本已变化，点「AI 精选」重新分析'); browseFetchFeed(true); }
  };
  const more = $('#browseLoadMore');
  if (more) more.onclick = function () { browseFetchFeed(false); };
  const hotRefresh = $('#browseHotRefresh');
  if (hotRefresh) hotRefresh.onclick = function () { loadBrowseHot(true); };
  const curate = $('#browseAiCurate');
  if (curate) curate.onclick = browseCurate;
  const digest = $('#browseAiDigest');
  if (digest) digest.onclick = browseDigest;
  const copyAi = $('#browseCopyAi');
  if (copyAi) copyAi.onclick = browseCopyAi;
  const pushAi = $('#browsePushTg');
  if (pushAi) pushAi.onclick = browsePushAi;

  const feed = $('#browseFeed');
  if (feed) {
    feed.addEventListener('click', function (event) {
      if (event.target.closest('[data-browse-retry]')) { browseFetchFeed(true); return; }
      const authorBtn = event.target.closest('[data-author-uid]');
      if (authorBtn) {
        browseState.uid = authorBtn.dataset.authorUid;
        browseSetSource('user');
        return;
      }
      const image = event.target.closest('[data-browse-lightbox]');
      if (image) { openLightbox(image.dataset.browseLightbox); return; }
      const tag = event.target.closest('.browse-tag');
      if (tag) {
        browseState.q = tag.dataset.tag || '';
        browseSetSource('search');
        return;
      }
      const button = event.target.closest('button[data-action]');
      if (!button) return;
      const card = button.closest('.browse-post');
      if (!card) return;
      const mid = card.dataset.mid;
      const action = button.dataset.action;
      if (action === 'expand') {
        const text = card.querySelector('.browse-text');
        if (!text) return;
        const post = browseFindPost(mid);
        const collapsed = text.classList.toggle('is-collapsed');
        text.innerHTML = post ? browseTextHtml(post, collapsed) : text.innerHTML;
        button.textContent = collapsed ? '展开全文' : '收起';
        button.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      } else if (action === 'explain') {
        browseExplain(mid);
      } else if (action === 'comments') {
        browseShowComments(mid);
      } else if (action === 'like' || action === 'favorite') {
        browseAction(mid, action, button);
      }
    });
  }

  const readerClose = $('#browseReaderClose');
  const readerDone = $('#browseReaderDone');
  if (readerClose) readerClose.onclick = browseReaderClose;
  if (readerDone) readerDone.onclick = browseReaderClose;
  const readerCopy = $('#browseReaderCopy');
  if (readerCopy) readerCopy.onclick = async function () {
    try { await navigator.clipboard.writeText(browseState.reader.text || ''); toast('已复制', 'good'); }
    catch (e) { toast('复制失败，请手动选择', 'err'); }
  };
  const readerPush = $('#browseReaderPush');
  if (readerPush) readerPush.onclick = async function () {
    const text = browseState.reader.text || '';
    if (!text) { toast('还没有可推送的内容', 'warn'); return; }
    if (browseState.pushBusy) return;
    browseState.pushBusy = true;
    readerPush.disabled = true;
    try {
      const data = await browsePostJson('/api/browse/push_tg', {
        account_id: browseState.accountId, title: browseState.reader.mode === 'digest' ? 'AI 微博早报' : 'AI 微博解读', text: text,
      });
      toast(data.message || (data.ok ? '已推送' : '推送失败'), data.ok ? 'good' : 'err');
    } catch (e) { toast(e.message || '推送失败', 'err'); }
    finally { browseState.pushBusy = false; readerPush.disabled = !browseState.reader.text; }
  };
  const readerStop = $('#browseReaderStop');
  if (readerStop) readerStop.onclick = function () {
    browseState.readerSeq++;
    if (browseState.readerAbort) browseState.readerAbort.abort();
    readerStop.hidden = true;
    $('#browseReaderBody').classList.remove('streaming');
    $('#browseReaderBadge').className = 'run-state-badge failed';
    $('#browseReaderBadge').textContent = '已停止';
  };
  const draft = $('#browseDraftComment');
  if (draft) draft.onclick = browseDraftComment;

  const centerBtn = $('#browseCenterBtn');
  if (centerBtn) centerBtn.onclick = function () { browseOpenCenter('messages'); };
  const socialBtn = $('#browseSocialBtn');
  if (socialBtn) socialBtn.onclick = function () { browseOpenCenter('social'); };
  const favoritesBtn = $('#browseFavoritesBtn');
  if (favoritesBtn) favoritesBtn.onclick = function () { browseOpenCenter('favorites'); };
  const findUserBtn = $('#browseFindUserBtn');
  if (findUserBtn) findUserBtn.onclick = function () { browseOpenCenter('search'); };
  const centerClose = $('#browseCenterClose');
  if (centerClose) centerClose.onclick = function () {
    browseCenterState.seq++;
    browseCenterState.profileSeq++;
    browseCenterState.loading = false;
    browseCloseModal('browseCenterModal');
  };
  const centerMore = $('#browseCenterMore');
  if (centerMore) centerMore.onclick = function () {
    if (!browseCenterState.loading) loadBrowseCenterList(false, true);
  };
  const centerSearchGo = $('#browseCenterSearchGo');
  const centerSearchInput = $('#browseCenterSearchInput');
  function browseCenterDoSearch() {
    browseCenterState.q = centerSearchInput ? centerSearchInput.value.trim().slice(0, 60) : '';
    browseCenterState.page = 1;
    browseCenterState.seen = {};
    loadBrowseCenterList(true);
  }
  if (centerSearchGo) centerSearchGo.onclick = browseCenterDoSearch;
  if (centerSearchInput) centerSearchInput.onkeydown = function (event) {
    if (event.key === 'Enter' && !event.isComposing) browseCenterDoSearch();
  };
  ['browseCommentsModal','browseArchiveModal','browseReaderModal','browseCenterModal'].forEach(function (id) {
    const modal = document.getElementById(id);
    if (!modal) return;
    modal.addEventListener('click', function (event) {
      if (event.target !== modal) return;
      if (id === 'browseReaderModal') browseReaderClose();
      else if (id === 'browseCenterModal') {
        browseCenterState.seq++; browseCenterState.profileSeq++; browseCloseModal(id);
      } else browseCloseModal(id);
    });
    modal.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && id === 'browseReaderModal') browseReaderClose();
      if (event.key !== 'Tab') return;
      const focusable = Array.from(modal.querySelectorAll(
        'button:not([disabled]):not([hidden]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]'
      )).filter(function (el) { return el.offsetParent !== null; });
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });
  });
  const historyBtn = $('#browseHistoryBtn');
  if (historyBtn) historyBtn.onclick = function () { browseOpenArchive('history'); };
  const digestsBtn = $('#browseDigestsBtn');
  if (digestsBtn) digestsBtn.onclick = function () { browseOpenArchive('digests'); };
  const archiveClose = $('#browseArchiveClose');
  if (archiveClose) archiveClose.onclick = function () {
    $('#browseArchiveModal').hidden = true;
    document.body.classList.remove('modal-open');
  };
  const commentsClose = $('#browseCommentsClose');
  if (commentsClose) commentsClose.onclick = function () {
    $('#browseCommentsModal').hidden = true;
    document.body.classList.remove('modal-open');
  };
  const commentsAi = $('#browseCommentsAi');
  if (commentsAi) commentsAi.onclick = function () {
    $('#browseCommentsModal').hidden = true;
    if (browseCommentsMid) browseExplain(browseCommentsMid);
  };
})();
