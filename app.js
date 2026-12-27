// ============================================================
// 付氏菜谱 · 前端逻辑 app.js
// 数据层：Supabase（PostgreSQL + Realtime）
// 隔离机制：所有读写强制带 family_code 过滤
// 依赖：supabase-js v2（本地 supabase.js 引入）
// ============================================================

// ---------- 0. 初始化 Supabase 客户端 ----------
const { createClient } = window.supabase;
const db = createClient(
  window.FAMILY_MENU_CONFIG.supabaseUrl,
  window.FAMILY_MENU_CONFIG.supabaseAnonKey
);

// ---------- 0.5 家庭码：从 URL 或 localStorage 读取 ----------
/**
 * 家庭码来源优先级：
 * 1. URL 参数 ?f=XXXX
 * 2. localStorage 里存的
 * 3. config.js 里的 defaultFamilyCode
 * 首次读取后统一存进 localStorage，方便下次直接用
 */
function resolveFamilyCode() {
  const urlCode = new URLSearchParams(location.search).get('f');
  const stored = localStorage.getItem('family_code');
  const code = (urlCode || stored || window.FAMILY_MENU_CONFIG.defaultFamilyCode || '').toUpperCase();
  if (code) localStorage.setItem('family_code', code);
  return code;
}
const FAMILY_CODE = resolveFamilyCode();

// ---------- 1. 全局状态 ----------
let dishes = [];
let reviews = [];
let orders = {};
let currentCategory = '全部';
let currentDishId = null;
let calYear = new Date().getFullYear(), calMonthIdx = new Date().getMonth();
let statMode = 'all', statYear = new Date().getFullYear(), statMonth = new Date().getMonth(), statDay = new Date().getDate();
let historyExpanded = false;
let editingDishId = null;
let pendingDishImage = null;
let pendingImage = null;

const EMOJIS = ['🍅','🥘','🍜','🥗','🍲','🍳','🥟','🍚'];
const COLORS = ['#fde8d8','#f5dcd0','#e3eef5','#e6f2e0','#f7ecd8'];

// ---------- 2. 工具函数 ----------
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 1400);
}
function fmtDate(d) { return `${d.getMonth()+1}月${d.getDate()}日`; }
function pad2(n) { return String(n).padStart(2, '0'); }
function dishById(id) { return dishes.find(d => d.id === id); }
function unitCost(d) { return d.costs.reduce((s, c) => s + Number(c.cost || 0), 0); }

// ---------- 3. 视图切换 ----------
function showView(name) {
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  document.getElementById('view-' + name).classList.add('active');
  const tabbar = document.getElementById('tabbar');
  if (name === 'detail') {
    tabbar.style.display = 'none';
  } else {
    tabbar.style.display = 'flex';
    document.querySelectorAll('.tab-item').forEach(t =>
      t.classList.toggle('active', t.dataset.tab === name));
  }
  document.getElementById('fabBtn').style.display = name === 'menu' ? 'flex' : 'none';
  if (name === 'menu') renderMenu();
  if (name === 'table') renderTable();
  if (name === 'me') renderMe();
  window.scrollTo(0, 0);
}

// ---------- 4. 数据加载（全部带 family_code 过滤） ----------
async function loadDishes() {
  // 只拉当前家庭码的菜品
  const { data: dishRows, error: e1 } = await db
    .from('dishes')
    .select('*')
    .eq('family_code', FAMILY_CODE)
    .order('created_at', { ascending: true });
  if (e1) { console.error(e1); toast('加载菜品失败'); return; }

  // 只拉当前家庭码的成本明细
  const { data: costRows, error: e2 } = await db
    .from('dish_costs')
    .select('*')
    .eq('family_code', FAMILY_CODE);
  if (e2) { console.error(e2); toast('加载成本明细失败'); return; }

  // 只拉当前家庭码的食用记录
  const { data: logRows } = await db
    .from('meal_logs')
    .select('*')
    .eq('family_code', FAMILY_CODE);

  const costMap = {};
  (costRows || []).forEach(c => {
    if (!costMap[c.dish_id]) costMap[c.dish_id] = [];
    costMap[c.dish_id].push(c);
  });

  const logMap = {};
  (logRows || []).forEach(l => {
    if (!logMap[l.dish_id]) logMap[l.dish_id] = [];
    logMap[l.dish_id].push(l.date);
  });

  dishes = (dishRows || []).map(d => ({
    ...d,
    costs: costMap[d.id] || [],
    logs: (logMap[d.id] || []).sort().reverse(),
  }));
}

async function loadReviews(dishId) {
  const { data, error } = await db
    .from('reviews')
    .select('*')
    .eq('dish_id', dishId)
    .eq('family_code', FAMILY_CODE)
    .order('created_at', { ascending: false });
  if (error) { console.error(error); return []; }
  return data || [];
}

// ---------- 5. 菜单页渲染 ----------
function renderMenu() {
  const cats = ['全部', '荤菜', '素菜', '汤羹', '主食'];
  document.getElementById('categoryTabs').innerHTML = cats.map(c =>
    `<div class="cat-tab ${c === currentCategory ? 'active' : ''}" onclick="setCategory('${c}')">${c}</div>`
  ).join('');

  const list = currentCategory === '全部'
    ? dishes
    : dishes.filter(d => d.category === currentCategory);

  document.getElementById('dishGrid').innerHTML = list.map(d => {
    const last = d.logs.length ? d.logs[0] : '还没做过';
    const qty = orders[d.id] || 0;
    const thumb = d.image ? `<img src="${d.image}">` : d.emoji;
    return `<div class="dish-card">
      <div class="dish-thumb" style="background:${d.color}" onclick="openDetail(${d.id})">
        ${thumb}<div class="dish-cost-badge">¥${unitCost(d)}</div>
      </div>
      ${qty ? `<div class="qty-badge">已点 ${qty}</div>` : ''}
      <div class="dish-body">
        <div class="dish-name" onclick="openDetail(${d.id})">${d.name}</div>
        <div class="dish-last"><span class="dot"></span>最近：${last}</div>
        <button class="add-btn" onclick="changeQty(${d.id},1)">＋ 点菜</button>
      </div>
    </div>`;
  }).join('');
}
function setCategory(c) { currentCategory = c; renderMenu(); }
function changeQty(id, delta) {
  orders[id] = Math.max(0, (orders[id] || 0) + delta);
  if (orders[id] === 0) delete orders[id];
  renderMenu();
}

// ---------- 6. 餐桌页 ----------
const VAGUE_WORDS = ['适量','少量','少许','若干','一点','些许','按需'];
function isVagueAmount(amount) {
  if (!amount) return true;
  return VAGUE_WORDS.some(w => amount.includes(w));
}
function parseAmount(amount) {
  if (!amount) return null;
  const m = amount.match(/^(\d+(?:\.\d+)?)(.*)$/);
  if (!m) return null;
  return { num: parseFloat(m[1]), unit: m[2] || '' };
}
function mergeAmount(entries) {
  const totalQty = entries.reduce((s, e) => s + e.qty, 0);
  if (entries.some(e => isVagueAmount(e.amount))) return { text: '适量', qty: totalQty };
  const parsed = entries.map(e => parseAmount(e.amount));
  if (parsed.some(p => !p)) return { text: '适量', qty: totalQty };
  const unit = parsed[0].unit;
  if (parsed.every(p => p.unit === unit)) {
    const total = entries.reduce((s, e, i) => s + parsed[i].num * e.qty, 0);
    return { text: `${total}${unit}`, qty: totalQty };
  }
  const parts = entries.map((e, i) => `${parsed[i].num * e.qty}${parsed[i].unit}`);
  return { text: parts.join(' + '), qty: totalQty };
}

function renderTable() {
  const today = new Date();
  document.getElementById('tableDate').textContent =
    `${today.getFullYear()}年${today.getMonth()+1}月${today.getDate()}日 · 星期${'日一二三四五六'[today.getDay()]}`;

  const entries = Object.entries(orders).filter(([, q]) => q > 0);
  const orderEl = document.getElementById('orderList');
  if (!entries.length) {
    orderEl.innerHTML = `<div style="font-size:13px;color:var(--muted);padding:10px 0;">还没有点菜，去菜单页点几道吧</div>`;
  } else {
    orderEl.innerHTML = entries.map(([id, qty]) => {
      const d = dishById(Number(id));
      return `<div class="order-row">
        <div class="order-info">
          <div class="order-emoji" style="background:${d.color}">${d.image ? `<img src="${d.image}">` : d.emoji}</div>
          <div><div class="order-name">${d.name}</div><div class="order-cost">单份 ¥${unitCost(d)}</div></div>
        </div>
        <div class="qty-control">
          <button class="qty-btn" onclick="changeQty(${d.id},-1)">−</button>
          <span class="qty-num">${qty}</span>
          <button class="qty-btn" onclick="changeQty(${d.id},1)">＋</button>
        </div>
      </div>`;
    }).join('');
  }

  const ingMap = {}, seaMap = {};
  entries.forEach(([id, qty]) => {
    const d = dishById(Number(id));
    d.costs.filter(c => c.type === 'ingredient').forEach(c => {
      if (!ingMap[c.name]) ingMap[c.name] = [];
      ingMap[c.name].push({ amount: c.amount, qty });
    });
    d.costs.filter(c => c.type === 'seasoning').forEach(c => {
      if (!seaMap[c.name]) seaMap[c.name] = [];
      seaMap[c.name].push({ amount: c.amount, qty });
    });
  });

  const renderPrep = (map, emptyText) => {
    if (!Object.keys(map).length) return `<div style="font-size:12px;color:var(--muted);">${emptyText}</div>`;
    return Object.entries(map).map(([name, list]) => {
      const merged = mergeAmount(list);
      return `<div class="cost-row"><span class="name">${name}</span><span class="qty-col" style="color:var(--accent);font-weight:600;">${merged.text}</span></div>`;
    }).join('');
  };
  document.getElementById('prepIngredient').innerHTML = entries.length
    ? renderPrep(ingMap, '所选菜品没有配菜记录') : '点菜后自动生成';
  document.getElementById('prepSeasoning').innerHTML = entries.length
    ? renderPrep(seaMap, '所选菜品没有佐料记录') : '点菜后自动生成';

  const costEl = document.getElementById('costSummary');
  if (!entries.length) {
    costEl.innerHTML = `<div style="font-size:12px;color:var(--muted);">点菜后自动计算</div>`;
  } else {
    let total = 0;
    const lines = entries.map(([id, qty]) => {
      const d = dishById(Number(id));
      const unit = unitCost(d), sub = unit * qty;
      total += sub;
      return `<div class="summary-line"><span>${d.emoji} ${d.name} ¥${unit} × ${qty}份</span><span class="amt">¥${sub}</span></div>`;
    }).join('');
    costEl.innerHTML = lines + `<div class="summary-line total"><span>合计</span><span class="amt">¥${total}</span></div>`;
  }
}
function clearOrders() { orders = {}; renderTable(); toast('已清空'); }

// ---------- 7. 详情页 ----------
async function openDetail(id) {
  currentDishId = id;
  historyExpanded = false;
  const d = dishById(id);
  if (!d) return;

  const hero = document.getElementById('detailHero');
  hero.style.background = d.color;
  hero.innerHTML = d.image ? `<img src="${d.image}" alt="${d.name}">` : d.emoji;
  document.getElementById('detailName').textContent = d.name;
  document.getElementById('detailCost').textContent = '¥' + unitCost(d);
  document.getElementById('detailMeta').textContent =
    `${d.category} · 做过 ${d.logs.length} 次 · 最近 ${d.logs[0] || '—'}`;

  renderDetailHistory();

  const ing = d.costs.filter(c => c.type === 'ingredient');
  const sea = d.costs.filter(c => c.type === 'seasoning');
  let costHtml = '';
  if (ing.length) costHtml += `<div class="cost-type-label">配菜</div>` +
    ing.map(c => `<div class="cost-row"><span class="name">${c.name}<small>${c.amount || ''}</small></span><span class="qty-col">${c.qty || '-'}</span><span class="amt">¥${c.cost}</span></div>`).join('');
  if (sea.length) costHtml += `<div class="cost-type-label">佐料</div>` +
    sea.map(c => `<div class="cost-row"><span class="name">${c.name}<small>${c.amount || ''}</small></span><span class="qty-col">${c.qty || '-'}</span><span class="amt">¥${c.cost}</span></div>`).join('');
  costHtml += `<div class="cost-row total"><span class="name">单份成本</span><span class="amt">¥${unitCost(d)}</span></div>`;
  document.getElementById('detailCostBox').innerHTML = costHtml;

  document.getElementById('detailRecipe').innerHTML = (d.recipe || [])
    .map((s, i) => `<div class="recipe-step"><span class="step-num">${i + 1}</span><span>${s}</span></div>`).join('');

  reviews = await loadReviews(id);
  renderReviews();
  showView('detail');
}

function renderDetailHistory() {
  const d = dishById(currentDishId);
  const histEl = document.getElementById('detailHistory');
  if (!d.logs.length) {
    histEl.innerHTML = `<div style="font-size:12px;color:var(--muted);">还没有记录，去“我的”日历里补记</div>`;
    return;
  }
  const sorted = [...d.logs].sort().reverse();
  const shown = historyExpanded ? sorted : sorted.slice(0, 3);
  let html = shown.map(dateStr => {
    const others = dishes.filter(x => x.id !== d.id && x.logs.includes(dateStr));
    const otherText = others.length ? `当天还有：${others.map(x => x.name).join('、')}` : '';
    return `<div class="history-item"><span class="history-date">${dateStr}</span><span class="history-other">${otherText}</span></div>`;
  }).join('');
  if (sorted.length > 3) {
    html += `<button class="history-more" onclick="toggleHistory()">${historyExpanded ? '收起' : '查看完整历史（共' + sorted.length + '条）'}</button>`;
  }
  histEl.innerHTML = html;
}
function toggleHistory() { historyExpanded = !historyExpanded; renderDetailHistory(); }

function renderReviews() {
  const el = document.getElementById('reviewList');
  if (!reviews.length) {
    el.innerHTML = `<div style="font-size:12px;color:var(--muted);padding:8px 0;">还没有评论，来做第一个吧</div>`;
    return;
  }
  el.innerHTML = reviews.map(r => `
    <div class="review-item">
      <div class="review-head"><span class="review-author">${r.author || '我'}</span><span class="review-time">${(r.created_at || '').slice(5, 10)}</span></div>
      <div class="review-text">${r.content}</div>
      ${r.image ? `<div class="review-img"><img src="${r.image}"></div>` : ''}
    </div>`).join('');
}

function mockUploadImage() {
  const input = document.createElement('input');
  input.type = 'file'; input.accept = 'image/*';
  input.onchange = e => {
    const f = e.target.files[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = () => { pendingImage = r.result; toast('已选择成品图'); };
    r.readAsDataURL(f);
  };
  input.click();
}

async function submitReview() {
  const input = document.getElementById('reviewInput');
  const text = input.value.trim();
  if (!text && !pendingImage) { toast('写点什么或传张图吧'); return; }
  const { error } = await db.from('reviews').insert({
    dish_id: currentDishId,
    author: '我',
    content: text || '（晒图）',
    image: pendingImage,
    family_code: FAMILY_CODE,          // ← 写入家庭码
  });
  if (error) { console.error(error); toast('发布失败'); return; }
  input.value = ''; pendingImage = null;
  reviews = await loadReviews(currentDishId);
  renderReviews();
  toast('已发布');
}

// ---------- 8. 编辑 / 删除菜品 ----------
function openEditDish() {
  const d = dishById(currentDishId);
  if (!d) return;
  editingDishId = d.id;
  pendingDishImage = d.image || null;
  document.getElementById('modalTitle').textContent = '编辑菜品';
  document.getElementById('newName').value = d.name;
  document.getElementById('newCategory').value = d.category;
  document.getElementById('newRecipe').value = (d.recipe || []).join('\n');
  renderImgPreview();
  document.getElementById('ingredientRows').innerHTML = '';
  document.getElementById('seasoningRows').innerHTML = '';
  d.costs.filter(c => c.type === 'ingredient').forEach(c => addCostRow('ingredient', c));
  d.costs.filter(c => c.type === 'seasoning').forEach(c => addCostRow('seasoning', c));
  if (!d.costs.some(c => c.type === 'ingredient')) addCostRow('ingredient');
  if (!d.costs.some(c => c.type === 'seasoning')) addCostRow('seasoning');
  document.getElementById('addModal').classList.add('show');
}

async function deleteDish() {
  const d = dishById(currentDishId);
  if (!d) return;
  if (!confirm(`确定删除「${d.name}」吗？`)) return;
  // 级联删除：dish_costs / meal_logs / reviews 会随 dishes 自动清（外键 on delete cascade）
  const { error } = await db.from('dishes').delete()
    .eq('id', currentDishId)
    .eq('family_code', FAMILY_CODE);
  if (error) { console.error(error); toast('删除失败'); return; }
  delete orders[currentDishId];
  toast('已删除：' + d.name);
  showView('menu');
  await loadDishes();
  renderMenu();
}

// ---------- 9. 我的页：菜品合计 ----------
function renderTotalDishes() {
  document.getElementById('totalDishNum').textContent = dishes.length;
  const catCount = {};
  dishes.forEach(d => catCount[d.category] = (catCount[d.category] || 0) + 1);
  const order = ['荤菜', '素菜', '汤羹', '主食'];
  document.getElementById('totalBreakdown').innerHTML =
    order.filter(c => catCount[c]).map(c => `${c} ${catCount[c]} 道`).join(' · ') || '还没有菜品';
}

// ---------- 10. 家庭同步（同步功能保留，实际隔离靠 family_code） ----------
function genFamilyCode() {
  // 显示当前家庭码，方便发给对方
  const el = document.getElementById('syncStatus');
  el.textContent = `当前家庭码：${FAMILY_CODE}（对方用带 ?f=${FAMILY_CODE} 的链接打开即可）`;
  el.className = 'sync-status connected';
  toast('家庭码：' + FAMILY_CODE);
}
function joinFamily() {
  const code = prompt('输入对方的 8 位家庭码：');
  if (code) {
    const c = code.trim().toUpperCase();
    localStorage.setItem('family_code', c);
    // 把码写进 URL 并刷新，让所有查询切到新码
    location.href = `${location.pathname}?f=${c}`;
  }
}
function copyMenu() {
  const data = dishes.map(d => ({
    name: d.name, category: d.category, image: d.image,
    costs: d.costs, recipe: d.recipe, logs: d.logs,
  }));
  navigator.clipboard?.writeText(JSON.stringify(data)).catch(() => {});
  toast('菜单已复制，去微信粘贴给对方');
}
async function pasteMenu() {
  const text = prompt('把对方发来的菜单文字粘到这里：');
  if (!text) return;
  try {
    const data = JSON.parse(text);
    for (const item of data) {
      if (dishes.find(d => d.name === item.name)) continue;
      const { data: row } = await db.from('dishes').insert({
        name: item.name,
        category: item.category || '素菜',
        emoji: EMOJIS[Math.floor(Math.random() * EMOJIS.length)],
        color: COLORS[Math.floor(Math.random() * COLORS.length)],
        image: item.image || null,
        recipe: item.recipe || ['（待补充）'],
        family_code: FAMILY_CODE,      // ← 写入家庭码
      }).select().single();
      if (item.costs?.length) {
        await db.from('dish_costs').insert(
          item.costs.map(c => ({ ...c, dish_id: row.id, family_code: FAMILY_CODE })));
      }
      for (const dateStr of (item.logs || [])) {
        await db.from('meal_logs').insert({
          dish_id: row.id, date: dateStr, family_code: FAMILY_CODE,
        });
      }
    }
    toast('已导入对方菜单');
    await loadDishes();
    renderMenu();
  } catch (e) {
    console.error(e);
    toast('格式不对，请确认复制的是完整菜单文字');
  }
}

// ---------- 11. 日历 ----------
function changeMonth(delta) {
  calMonthIdx += delta;
  if (calMonthIdx < 0) { calMonthIdx = 11; calYear--; }
  if (calMonthIdx > 11) { calMonthIdx = 0; calYear++; }
  renderCalendar();
}
function jumpToMonth() {
  const y = Number(document.getElementById('yearSelect').value);
  const m = Number(document.getElementById('monthSelect').value);
  calYear = y; calMonthIdx = m;
  renderCalendar();
}
function renderMe() { renderTotalDishes(); renderCalendar(); renderStats(); }

function renderCalendar() {
  const nowYear = new Date().getFullYear();
  const yearStart = Math.min(2024, calYear), yearEnd = Math.max(nowYear + 2, calYear);
  let yearOpts = '';
  for (let y = yearStart; y <= yearEnd; y++)
    yearOpts += `<option value="${y}" ${y === calYear ? 'selected' : ''}>${y}年</option>`;
  let monthOpts = '';
  for (let m = 0; m < 12; m++)
    monthOpts += `<option value="${m}" ${m === calMonthIdx ? 'selected' : ''}>${m + 1}月</option>`;
  document.getElementById('calMonth').innerHTML =
    `<select id="yearSelect" onchange="jumpToMonth()">${yearOpts}</select> ` +
    `<select id="monthSelect" onchange="jumpToMonth()">${monthOpts}</select>`;

  const firstDay = new Date(calYear, calMonthIdx, 1).getDay();
  const daysInMonth = new Date(calYear, calMonthIdx + 1, 0).getDate();
  const today = new Date();
  const isCurrentMonth = today.getFullYear() === calYear && today.getMonth() === calMonthIdx;

  const dayMap = {};
  dishes.forEach(d => d.logs.forEach(dateStr => {
    const [y, m, dd] = dateStr.split('-').map(Number);
    if (y === calYear && m === calMonthIdx + 1) dayMap[dd] = (dayMap[dd] || 0) + 1;
  }));

  let html = '';
  for (let i = 0; i < firstDay; i++) html += `<div class="cal-cell empty"></div>`;
  for (let d = 1; d <= daysInMonth; d++) {
    const count = dayMap[d] || 0;
    let bg = 'var(--heat-0)';
    if (count === 1) bg = 'var(--heat-1)';
    else if (count === 2) bg = 'var(--heat-2)';
    else if (count >= 3) bg = 'var(--heat-3)';
    const isToday = isCurrentMonth && today.getDate() === d;
    html += `<div class="cal-cell ${isToday ? 'today' : ''}" style="background:${bg};${count >= 3 ? 'color:#fff' : ''}" onclick="selectDay(${d})">${d}</div>`;
  }
  document.getElementById('calGrid').innerHTML = html;
}

let pickerDay = null;
function selectDay(day) {
  pickerDay = day;
  const dateStr = `${calYear}-${pad2(calMonthIdx + 1)}-${pad2(day)}`;
  const eaten = dishes.filter(d => d.logs.includes(dateStr));
  const el = document.getElementById('calDetail');
  let html = `<div class="day-label">${calMonthIdx + 1}月${day}日</div>`;
  if (!eaten.length) {
    html += `<div style="color:var(--muted);font-size:12px;">这天没有记录，可能忘了记，补一道吧</div>`;
  } else {
    html += eaten.map(d =>
      `<span class="dish-tag">${d.emoji} ${d.name}<span class="x" onclick="removeLog(${d.id},'${dateStr}')">×</span></span>`).join('');
  }
  html += `<button class="add-log-btn" onclick="showPicker()">＋ 添加菜品</button>` +
    `<div class="dish-picker" id="dishPicker" style="display:none;"></div>`;
  el.innerHTML = html;
}

function showPicker() {
  const picker = document.getElementById('dishPicker');
  if (!picker) return;
  picker.style.display = 'flex';
  const dateStr = `${calYear}-${pad2(calMonthIdx + 1)}-${pad2(pickerDay)}`;
  picker.innerHTML = dishes.filter(d => !d.logs.includes(dateStr))
    .map(d => `<button onclick="addLog(${d.id},'${dateStr}')">${d.emoji} ${d.name}</button>`).join('')
    || '<span style="font-size:11px;color:var(--muted)">所有菜都记过了</span>';
}

async function addLog(dishId, dateStr) {
  const { error } = await db.from('meal_logs').insert({
    dish_id: dishId, date: dateStr, family_code: FAMILY_CODE,   // ← 写入家庭码
  });
  if (error && !String(error.message).includes('duplicate')) {
    console.error(error); toast('记录失败'); return;
  }
  await loadDishes();
  renderCalendar(); selectDay(pickerDay); renderStats();
  toast('已记录');
}
async function removeLog(dishId, dateStr) {
  const { error } = await db.from('meal_logs').delete()
    .eq('dish_id', dishId).eq('date', dateStr).eq('family_code', FAMILY_CODE);
  if (error) { console.error(error); toast('移除失败'); return; }
  await loadDishes();
  renderCalendar(); selectDay(pickerDay); renderStats();
  toast('已移除');
}

// ---------- 12. 统计 ----------
function setStatMode(mode) {
  statMode = mode;
  document.querySelectorAll('#statRangeBar .range-chip')
    .forEach(c => c.classList.toggle('active', c.dataset.mode === mode));
  renderStatControls();
  renderStats();
}
function renderStatControls() {
  const ctrl = document.getElementById('statDateControls');
  if (statMode === 'all') { ctrl.style.display = 'none'; ctrl.innerHTML = ''; return; }
  ctrl.style.display = 'flex';
  if (statMode === 'year') {
    ctrl.innerHTML = `<select onchange="statYear=Number(this.value);renderStats()">${[2025,2026,2027].map(y => `<option ${y === statYear ? 'selected' : ''}>${y}</option>`).join('')}</select><span style="font-size:12px;color:var(--muted);">年</span>`;
  } else if (statMode === 'month') {
    ctrl.innerHTML = `<select onchange="statYear=Number(this.value);renderStats()">${[2025,2026,2027].map(y => `<option ${y === statYear ? 'selected' : ''}>${y}</option>`).join('')}</select><select onchange="statMonth=Number(this.value);renderStats()">${Array.from({ length: 12 }, (_, i) => `<option value="${i}" ${i === statMonth ? 'selected' : ''}>${i + 1}月</option>`).join('')}</select>`;
  } else if (statMode === 'week') {
    ctrl.innerHTML = `<input type="date" value="${statYear}-${pad2(statMonth + 1)}-${pad2(statDay)}" onchange="statYear=Number(this.value.slice(0,4));statMonth=Number(this.value.slice(5,7))-1;statDay=Number(this.value.slice(8,10));renderStats()"><span style="font-size:12px;color:var(--muted);">所在周</span>`;
  } else if (statMode === 'day') {
    ctrl.innerHTML = `<input type="date" value="${statYear}-${pad2(statMonth + 1)}-${pad2(statDay)}" onchange="statYear=Number(this.value.slice(0,4));statMonth=Number(this.value.slice(5,7))-1;statDay=Number(this.value.slice(8,10));renderStats()">`;
  }
}
function getDateRange() {
  if (statMode === 'all') return null;
  if (statMode === 'year') return { start: `${statYear}-01-01`, end: `${statYear}-12-31` };
  if (statMode === 'month') {
    const days = new Date(statYear, statMonth + 1, 0).getDate();
    return { start: `${statYear}-${pad2(statMonth + 1)}-01`, end: `${statYear}-${pad2(statMonth + 1)}-${pad2(days)}` };
  }
  if (statMode === 'day') {
    const ds = `${statYear}-${pad2(statMonth + 1)}-${pad2(statDay)}`;
    return { start: ds, end: ds };
  }
  if (statMode === 'week') {
    const d = new Date(statYear, statMonth, statDay);
    const dayOfWeek = d.getDay() === 0 ? 6 : d.getDay() - 1;
    const mon = new Date(d); mon.setDate(d.getDate() - dayOfWeek);
    const sun = new Date(mon); sun.setDate(mon.getDate() + 6);
    const fmt = x => `${x.getFullYear()}-${pad2(x.getMonth() + 1)}-${pad2(x.getDate())}`;
    return { start: fmt(mon), end: fmt(sun) };
  }
}
function inRange(dateStr, range) {
  if (!range) return true;
  return dateStr >= range.start && dateStr <= range.end;
}
function renderStats() {
  const range = getDateRange();
  const filtered = dishes.map(d => ({
    ...d, filteredLogs: d.logs.filter(l => inRange(l, range)),
  }));

  const ranked = [...filtered].sort((a, b) => b.filteredLogs.length - a.filteredLogs.length).slice(0, 6);
  const max = ranked[0]?.filteredLogs.length || 1;
  document.getElementById('statChart').innerHTML = ranked.map((d, i) => {
    const h = Math.max(4, d.filteredLogs.length / max * 100);
    return `<div class="stat-col ${i === 0 ? 'top' : ''}"><div class="val">${d.filteredLogs.length}</div><div class="bar" style="height:${h}px"></div><div class="lbl">${d.name}</div></div>`;
  }).join('');

  const catCount = {};
  filtered.forEach(d => d.filteredLogs.forEach(() => {
    catCount[d.category] = (catCount[d.category] || 0) + 1;
  }));
  const cats = Object.entries(catCount).sort((a, b) => b[1] - a[1]);
  const totalLogs = cats.reduce((s, [, v]) => s + v, 0) || 1;
  const palette = ['#e07a5f','#f2a488','#f7d4c8','#eda894','#9a938a'];
  let acc = 0; const segs = [];
  cats.forEach(([cat, val], i) => {
    const pct = val / totalLogs * 100;
    segs.push(`${palette[i % palette.length]} ${acc}% ${acc + pct}%`);
    acc += pct;
  });
  document.getElementById('donut').style.background = cats.length
    ? `conic-gradient(${segs.join(',')})` : 'var(--heat-0)';
  const allDates = new Set();
  filtered.forEach(d => d.filteredLogs.forEach(x => allDates.add(x)));
  document.getElementById('donutNum').textContent = allDates.size;
  document.getElementById('donutLegend').innerHTML = cats
    .map(([cat, val], i) => `<div><span class="dot" style="background:${palette[i % palette.length]}"></span>${cat} · ${val}次</div>`).join('')
    || '<div style="color:var(--muted)">该范围内没有记录</div>';
}

// ---------- 13. 添加/编辑菜品 ----------
function openAddModal() {
  editingDishId = null;
  pendingDishImage = null;
  document.getElementById('modalTitle').textContent = '添加新菜品';
  document.getElementById('newName').value = '';
  document.getElementById('newRecipe').value = '';
  renderImgPreview();
  document.getElementById('ingredientRows').innerHTML = '';
  document.getElementById('seasoningRows').innerHTML = '';
  addCostRow('ingredient');
  addCostRow('seasoning');
  document.getElementById('addModal').classList.add('show');
}
function closeAddModal() { document.getElementById('addModal').classList.remove('show'); }

function onDishImagePick(e) {
  const f = e.target.files[0];
  if (!f) return;
  const reader = new FileReader();
  reader.onload = () => { pendingDishImage = reader.result; renderImgPreview(); toast('图片已选择'); };
  reader.readAsDataURL(f);
  e.target.value = '';
}
function renderImgPreview() {
  const el = document.getElementById('imgPreview');
  el.innerHTML = pendingDishImage
    ? `<img src="${pendingDishImage}">`
    : `<span class="placeholder">点击选择图片</span>`;
}

function addCostRow(type, data) {
  const container = document.getElementById(type + 'Rows');
  const row = document.createElement('div');
  row.className = 'cost-entry-row';
  row.innerHTML = `<input placeholder="名称" data-k="name" value="${data?.name || ''}">
    <input placeholder="用量" data-k="amount" class="qty" value="${data?.amount || ''}">
    <input placeholder="数量" data-k="qty" class="qty" value="${data?.qty || ''}">
    <input placeholder="金额" data-k="cost" class="amt" inputmode="numeric" value="${data?.cost ?? ''}">
    <button class="del" onclick="this.parentElement.remove()">×</button>`;
  container.appendChild(row);
}

async function saveDish() {
  const name = document.getElementById('newName').value.trim();
  const category = document.getElementById('newCategory').value;
  const recipeText = document.getElementById('newRecipe').value.trim();
  if (!name) { toast('菜名不能为空'); return; }

  const collect = (type, cid) => {
    const rows = document.querySelectorAll(`#${cid} .cost-entry-row`);
    const out = [];
    rows.forEach(r => {
      const n = r.querySelector('[data-k=name]').value.trim();
      const a = r.querySelector('[data-k=amount]').value.trim();
      const q = r.querySelector('[data-k=qty]').value.trim();
      const c = r.querySelector('[data-k=cost]').value.trim();
      if (n) out.push({ type, name: n, amount: a, qty: q, cost: Number(c) || 0 });
    });
    return out;
  };
  const costs = [
    ...collect('ingredient', 'ingredientRows'),
    ...collect('seasoning', 'seasoningRows'),
  ];
  const recipe = recipeText ? recipeText.split('\n').filter(Boolean) : ['（待补充做法）'];

  if (editingDishId) {
    const { error: e1 } = await db.from('dishes').update({
      name, category, recipe, image: pendingDishImage,
    }).eq('id', editingDishId).eq('family_code', FAMILY_CODE);
    if (e1) { console.error(e1); toast('保存失败'); return; }
    await db.from('dish_costs').delete()
      .eq('dish_id', editingDishId).eq('family_code', FAMILY_CODE);
    if (costs.length) {
      await db.from('dish_costs').insert(
        costs.map(c => ({ ...c, dish_id: editingDishId, family_code: FAMILY_CODE })));
    }
    toast('已保存修改');
  } else {
    const { data, error: e1 } = await db.from('dishes').insert({
      name, category,
      emoji: EMOJIS[Math.floor(Math.random() * EMOJIS.length)],
      color: COLORS[Math.floor(Math.random() * COLORS.length)],
      image: pendingDishImage, recipe,
      family_code: FAMILY_CODE,          // ← 写入家庭码
    }).select().single();
    if (e1) { console.error(e1); toast('添加失败'); return; }
    if (costs.length) {
      await db.from('dish_costs').insert(
        costs.map(c => ({ ...c, dish_id: data.id, family_code: FAMILY_CODE })));
    }
    toast('已添加：' + name);
  }

  closeAddModal();
  await loadDishes();
  renderMenu();
  if (currentDishId && document.getElementById('view-detail').classList.contains('active')) {
    openDetail(currentDishId);
  }
}

// ---------- 14. Realtime 订阅（也按家庭码过滤） ----------
function subscribeRealtime() {
  db.channel('family-menu-changes')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'dishes' }, async (payload) => {
      // 只响应本家庭码的变更
      const row = payload.new || payload.old || {};
      if (row.family_code !== FAMILY_CODE) return;
      await loadDishes(); refreshCurrentView();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'dish_costs' }, async (payload) => {
      const row = payload.new || payload.old || {};
      if (row.family_code !== FAMILY_CODE) return;
      await loadDishes(); refreshCurrentView();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'meal_logs' }, async (payload) => {
      const row = payload.new || payload.old || {};
      if (row.family_code !== FAMILY_CODE) return;
      await loadDishes(); refreshCurrentView();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'reviews' }, async (payload) => {
      const row = payload.new || payload.old || {};
      if (row.family_code !== FAMILY_CODE) return;
      if (currentDishId && document.getElementById('view-detail').classList.contains('active')) {
        reviews = await loadReviews(currentDishId);
        renderReviews();
      }
    })
    .subscribe();
}
function refreshCurrentView() {
  if (document.getElementById('view-menu').classList.contains('active')) renderMenu();
  if (document.getElementById('view-table').classList.contains('active')) renderTable();
  if (document.getElementById('view-me').classList.contains('active')) renderMe();
  if (document.getElementById('view-detail').classList.contains('active') && currentDishId) {
    openDetail(currentDishId);
  }
}

// ---------- 15. 初始化 ----------
async function init() {
  await loadDishes();
  renderMenu();
  subscribeRealtime();
  // 如果 URL 里带了家庭码，把它显示在同步卡片上
  const el = document.getElementById('syncStatus');
  if (el) {
    el.textContent = `已连接 · 家庭码 ${FAMILY_CODE}`;
    el.className = 'sync-status connected';
  }
}
init();
