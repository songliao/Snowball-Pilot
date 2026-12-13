'use strict';
const byId = id => document.getElementById(id);
const all = selector => [...document.querySelectorAll(selector)];
const root = document.documentElement;

function updateTheme() {
  const dark = root.dataset.theme === 'dark';
  byId('theme').querySelector('use').setAttribute('href', dark ? '#sun' : '#moon');
  byId('theme').setAttribute('aria-label', dark ? '切换浅色主题' : '切换深色主题');
}
byId('theme').onclick = () => {
  root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem('sbp_theme', root.dataset.theme); } catch {}
  updateTheme();
};
updateTheme();

// 只使用仓库定义的下载链接。未识别出架构时保留手动选择。
async function recommend() {
  const ua = navigator.userAgent;
  let id;
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) {
    id = 'ios';
  } else if (/Windows/i.test(ua)) {
    id = 'setup';
  } else if (/Macintosh|Mac OS X/.test(ua)) {
    const hints = await navigator.userAgentData?.getHighEntropyValues?.(['architecture']);
    if (hints?.architecture === 'arm') id = 'arm';
    if (hints?.architecture === 'x86') id = 'intel';
  }
  if (!id) return;
  const item = byId(id);
  item.classList.add('recommended');
  byId('primary').href = item.href;
  byId('primary').querySelector('span').textContent = {
    ios:'加入公测', arm:'下载 Mac 版', intel:'下载 Mac 版', setup:'下载 Windows 版'
  }[id];
  byId('primary').title = item.textContent;
  byId('alternative').href = '#download';
  byId('alternative').firstChild.textContent = '所有平台';
}
recommend().catch(() => {});
fetch('https://api.github.com/repos/songliao/Snowball-Pilot/releases/latest')
  .then(res => res.ok ? res.json() : null)
  .then(release => {
    if (/^v\d+\.\d+\.\d+$/.test(release?.tag_name)) byId('version').textContent = release.tag_name;
  }).catch(() => {});

// 静态演示，不读取用户持仓或真实行情。
// 与客户端一致，行情采用红涨绿跌，合约提醒另外按事件类型配色。
const quotes = [
  ['沪深 300','4,128.36','+0.86%', [9,12,11,18,14,17,12,15,13,17,20,18,23,19,24,25,22,27,26,32,30,36,35,39]],
  ['中证 500','6,241.52','+1.23%', [8,14,10,15,11,19,18,24,23,26,19,21,16,20,22,21,28,31,29,36,33,37,34,40]],
  ['中证 1000','6,305.78','−0.42%', [33,29,36,32,34,30,31,23,22,26,23,20,14,21,17,22,18,20,13,15,10,12,7,10]],
  ['上证 50','2,806.15','+0.58%', [12,15,11,9,13,17,15,19,18,23,26,21,20,17,22,26,24,31,33,29,32,36,32,38]]
];
byId('quotes').innerHTML = quotes.map(([name,price,change,values],i) => {
  const line = values.map((y,x) => x*4 + ',' + (44-y)).join(' ');
  return `<div class="${change.startsWith('+')?'up':'down'}"><small>${name}</small>
    <strong>${price}</strong>${change}
    <svg viewBox="0 0 92 46" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="shade${i}" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".24"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
      <polygon stroke="none" points="0,46 ${line} 92,46" fill="url(#shade${i})"/>
      <polyline points="${line}"/>
    </svg></div>`;
}).join('');

const reminders = [
  ['中证 1000 · 雪球','敲入','每日观察','距敲入线 3.16%'],
  ['沪深 300 · 雪球','敲出','今天 · 06 月 18 日','已突破敲出线'],
  ['上证 50 · 凤凰','派息','今天 · 06 月 18 日','已站上派息线'],
  ['中证 500 · 雪球','敲出','今天 · 06 月 18 日','距敲出线 1.24%'],
  ['沪深 300 · 凤凰','派息','06 月 22 日','距派息线 2.08%']
];
function showReminders(filter) {
  const tones = {敲出:'positive',派息:'info',敲入:'negative'};
  byId('alerts').innerHTML = reminders.filter(row => filter === '全部' || row[1] === filter)
    .map(([name,type,date,note]) => `<div class="row"><b>${name}</b><b class="tag ${tones[type]}">${type}${type==='敲入'?'预警':'观察'}</b><span>${date}</span><span>${note}</span></div>`).join('');
}
showReminders('全部');
const samples = {
  events:['按观察日查看近期安排，提前核对每笔合约的障碍价。',[
    ['观察日期','合约编号','事件','障碍价'],['06 月 18 日','SB-018','敲出观察','4,100.00'],
    ['06 月 18 日','PH-006','派息观察','2,650.00'],['06 月 18 日','SB-026','敲出观察','6,318.92'],
    ['06 月 22 日','PH-012','派息观察','4,214.23']]],
  positions:['按结构和状态查看合约，这里展示部分存续持仓。',[
    ['合约编号','标的','结构','状态'],['SB-018','沪深 300','雪球','存续中'],
    ['PH-006','上证 50','凤凰','存续中'],['SB-026','中证 500','雪球','存续中'],['PH-012','沪深 300','凤凰','存续中'],['SB-030','中证 1000','雪球','已敲入']]],
  analysis:['按标的查看存续合约的分布，了解持仓集中度。',[
    ['标的','合约数','名义本金','本金占比'],['沪深 300','6 笔','480 万','37.50%'],
    ['中证 500','5 笔','400 万','31.25%'],['中证 1000','3 笔','240 万','18.75%'],['上证 50','2 笔','160 万','12.50%']]],
  checks:['用历史收盘价复核已过观察日的记录。核对后再更新合约状态。',[
    ['合约编号','观察日','检查项目','结果'],['SB-011','06 月 12 日','敲出记录','待核对'],
    ['PH-003','06 月 15 日','派息记录','待核对'],['SB-023','06 月 16 日','敲入记录','已核对']]]
};
function selectButtons(selector, action) {
  const buttons = all(selector);
  buttons.forEach(button => {
    button.onclick = () => {
      buttons.forEach(other => other.setAttribute('aria-pressed', String(button === other)));
      action(button);
    };
  });
}
selectButtons('#filters button', button => showReminders(button.textContent));
selectButtons('[data-view]', button => {
  const key = button.dataset.view;
  const main = key === 'overview';
  byId('view-title').textContent = button.textContent;
  byId('overview').hidden = byId('mask').hidden = !main;
  byId('detail').hidden = main;
  if (main) return;
  const [intro, rows] = samples[key];
  byId('detail').innerHTML = `<p>${intro}</p><div class="rows">${rows.map(row =>
    '<div class="row">'+row.map(cell => '<span>'+cell+'</span>').join('')+'</div>').join('')}</div>`;
});
const money = all('[data-money]').map(node => [node,node.textContent]);
byId('mask').onclick = function() {
  const hidden = this.getAttribute('aria-pressed') !== 'true';
  this.setAttribute('aria-pressed',String(hidden));
  this.lastChild.textContent = hidden ? '显示金额' : '隐藏金额';
  money.forEach(([node,value]) => node.textContent = hidden ? '••••••' : value);
};
