// 查勘報告（手機版）— 介面、草稿儲存（手機內 IndexedDB）、照片處理、產生 Word
'use strict';
(() => {
  const FLOOD_LEAD = '根據災防中心公布之「24小時累積降雨200 - 650 mm」淹水潛勢圖顯示，';
  const REMEMBER = ['engineer', 'unit', 'reviewer'];
  const SECS = Engine.SECTIONS.map(([k, , n]) => [k, n]);
  const SHORT = { biz: '營業', constr: '建築', proc: '製程', stor: '貨物', mgmt: '管理', fire: '消防' };
  const $ = (s, el = document) => el.querySelector(s);
  const app = $('#app');
  let D = null, tab = 'notes', saveTimer = null, lastFocus = null;
  const urls = new Map();     // photoId → objectURL

  // ---------------------------------------------------------- 儲存（IndexedDB）
  const db = new Promise((ok, bad) => {
    const r = indexedDB.open('survey-report', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('drafts', { keyPath: 'id' }); r.result.createObjectStore('photos', { keyPath: 'id' }); };
    r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error);
  });
  const tx = async (store, mode, fn) => { const d = await db; return new Promise((ok, bad) => {
    const t = d.transaction(store, mode), s = t.objectStore(store), r = fn(s);
    t.oncomplete = () => ok(r && r.result); t.onerror = () => bad(t.error); }); };
  const dbGet = (st, id) => tx(st, 'readonly', s => s.get(id));
  const dbAll = st => tx(st, 'readonly', s => s.getAll());
  const dbPut = (st, v) => tx(st, 'readwrite', s => s.put(v));
  const dbDel = (st, id) => tx(st, 'readwrite', s => s.delete(id));
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();

  // 筆記下方的快速輸入：點一下就在新的一行插入標籤，游標停在後面直接寫
  const QUICK = [['被保險人名稱', '被保險人名稱：'], ['地址', '地址：'], ['查勘日期', '查勘日期：'], ['經緯度', '經緯度：'],
    ['使用性質', '使用性質：'], ['#營業', '#營業 '], ['#建築', '#建築 '], ['#製程', '#製程 '], ['#貨物', '#貨物 '], ['#管理', '#管理 '],
    ['#消防', '#消防 '], ['曝露風險', '曝露風險'], ['#損失', '#損失 ']];
  // 只保留這幾欄的「常用語句」：營業、管理、消防、洪水
  const PHRASE_KEEP = ['biz', 'mgmt', 'fire', 'flood'];
  function bindQuick(root, ta) {
    root.querySelectorAll('[data-q]').forEach(b => {
      let x0 = 0, y0 = 0, moved = false;
      b.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; moved = false; }, { passive: true });
      b.addEventListener('touchmove', e => { if (Math.abs(e.touches[0].clientX - x0) > 8 || Math.abs(e.touches[0].clientY - y0) > 8) moved = true; }, { passive: true });
      b.addEventListener('touchend', e => { e.preventDefault(); if (!moved) insertLine(ta, QUICK[+b.dataset.q][1], 'notes'); });   // 不讓鍵盤收起
      b.addEventListener('mousedown', e => e.preventDefault());
      b.addEventListener('click', () => insertLine(ta, QUICK[+b.dataset.q][1], 'notes'));
    });
  }
  function insertLine(ta, text, path) {
    const v = ta.value, pos = document.activeElement === ta || lastFocus === ta ? ta.selectionEnd : v.length;
    const lineStart = v.lastIndexOf('\n', pos - 1) + 1, lineEnd = v.indexOf('\n', pos) < 0 ? v.length : v.indexOf('\n', pos);
    let nv, caret;
    if (v.slice(lineStart, lineEnd).trim()) { nv = v.slice(0, lineEnd) + '\n' + text + v.slice(lineEnd); caret = lineEnd + 1 + text.length; }
    else { nv = v.slice(0, lineStart) + text + v.slice(lineEnd); caret = lineStart + text.length; }
    ta.value = nv; set(path, nv); ta.focus(); ta.setSelectionRange(caret, caret); lastFocus = ta;
  }
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const today = () => { const d = new Date(); return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`; };
  const remember = () => JSON.parse(localStorage.getItem('remember') || '{}');
  const fmtTime = t => { const d = new Date(t), p = n => String(n).padStart(2, '0'); return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`; };
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function blank(type) {
    const rem = remember();
    return { id: uid(), updated: Date.now(), type,
      basic: { insured: '', address: '', naics: '', assign: '現場查勘', engineer: rem.engineer || '', date: today(),
        unit: rem.unit || '', reviewer: rem.reviewer || '', underwriter: '', latlng: '', structure: '', occupancy: '', quake: '' },
      plan: null,
      cope: { cons: '', pros: '', score_now: '', factors: '', service: '', score_after: '', lp_remark: '',
        si: { building: '', equipment: '', stock: '', other: '', total: '', bi: '', period: '', remark: '' },
        eml_cause: '火災', eml_desc: '', pml_cause: '火災', pml_desc: '', esg: false, external_copy: false },
      sections: Object.fromEntries(SECS.map(([k]) => [k, { text: '', photos: [] }])),
      exposure: { 北: '', 南: '', 西: '', 東: '', level: '', extra: '' },
      loss: '', natcat: { flood: FLOOD_LEAD, typhoon: '' }, notes: '' };
  }
  const get = path => path.split('.').reduce((o, k) => o?.[k], D);
  const set = (path, v) => { const ks = path.split('.'); const last = ks.pop(); ks.reduce((o, k) => o[k], D)[last] = v; queueSave(); };
  function queueSave() { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 500); }
  async function saveNow() { clearTimeout(saveTimer); if (!D) return; D.updated = Date.now(); await dbPut('drafts', JSON.parse(JSON.stringify(D))); }

  // ---------------------------------------------------------- 共用 UI
  function toast(msg, ms = 2200) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(t._t); t._t = setTimeout(() => t.hidden = true, ms); }
  function sheet(html, onMount) {
    const s = $('#sheet'), b = $('#sheet-backdrop');
    s.innerHTML = '<div class="grab"></div>' + html; s.hidden = false; b.hidden = false;
    b.onclick = closeSheet; onMount && onMount(s);
  }
  function closeSheet() { $('#sheet').hidden = true; $('#sheet-backdrop').hidden = true; }
  const confirmSheet = (title, body, okText, danger) => new Promise(ok => {
    sheet(`<h3>${title}</h3><div class="hint" style="font-size:14.5px">${body}</div><div class="btns">
      <button class="btn ${danger ? 'danger' : 'primary'} block" data-a="ok">${okText}</button>
      <button class="btn block" data-a="no">取消</button></div>`, s => {
      s.querySelector('[data-a=ok]').onclick = () => { closeSheet(); ok(true); };
      s.querySelector('[data-a=no]').onclick = () => { closeSheet(); ok(false); };
    });
  });

  let PHRASES = null, TPL = null, MODEL_LOADED = false;
  // 一般從網址開啟用 fetch；直接雙擊 index.html（file://）時 fetch 會被擋，改用 <script> 載入同名的 .js
  const loadScriptData = u => new Promise((ok, no) => {
    const D0 = window.__DATA || {}; if (D0[u]) return ok(D0[u]);
    const s = document.createElement('script'); s.src = u.replace(/\.json$/, '.js');
    s.onload = () => (window.__DATA || {})[u] ? ok(window.__DATA[u]) : no(new Error('無法讀取 ' + u));
    s.onerror = () => no(new Error('無法讀取 ' + u)); document.head.appendChild(s);
  });
  const loadJSON = u => location.protocol === 'file:' ? loadScriptData(u)
    : fetch(u).then(r => { if (!r.ok) throw new Error(u); return r.json(); }).catch(() => loadScriptData(u));
  const phrases = async () => PHRASES || (PHRASES = await loadJSON('data/phrases.json').catch(() => ({})));

  // ---------------------------------------------------------- 首頁：報告清單
  async function home() {
    dropKbbar();
    D = null;
    const list = (await dbAll('drafts')).sort((a, b) => b.updated - a.updated);
    app.innerHTML = `
      <div class="hero"><h1>查勘報告</h1><p>COPE ・ 費率報告<br>離線可用・資料只存在這支手機</p></div>
      <div class="list">${list.length ? list.map(d => `
        <div class="item" data-id="${d.id}">
          <div class="badge ${d.type}">${d.type === 'cope' ? 'COPE' : '費率'}</div>
          <div class="t"><b>${esc(d.basic.insured || '未命名報告')}</b>
            <span>${esc(d.basic.date || '')}　·　更新 ${fmtTime(d.updated)}</span></div>
          <button class="more" data-more="${d.id}">⋯</button></div>`).join('')
        : `<div class="empty"><div class="big">📋</div><p>還沒有報告<br>按下方「新報告」開始</p></div>`}</div>
      <div class="actionbar"><button class="btn primary" id="new">＋ 新報告</button></div>`;
    $('#new').onclick = () => sheet(`<h3>新報告</h3>
      <button class="opt" data-t="rate"><b>費率報告</b><small>費率查勘報告</small></button>
      <button class="opt" data-t="cope"><b>COPE</b><small>含風險概述、保險金額、EML/PML，可附 ESG、對外版</small></button>`, s => {
      s.querySelectorAll('[data-t]').forEach(b => b.onclick = async () => { closeSheet(); D = blank(b.dataset.t); tab = 'notes'; await saveNow(); editor(); });
    });
    app.querySelectorAll('.item').forEach(el => el.onclick = async e => {
      if (e.target.dataset.more) return;
      D = await dbGet('drafts', el.dataset.id); tab = 'notes'; editor();
    });
    app.querySelectorAll('[data-more]').forEach(b => b.onclick = e => {
      e.stopPropagation();
      const id = b.dataset.more;
      sheet(`<h3>報告選項</h3>
        <button class="opt" data-a="dup">複製一份<small>沿用內容與照片，開新草稿</small></button>
        <button class="opt" data-a="del" style="color:#c62828">刪除<small>連同照片從這支手機刪除，無法復原</small></button>`, s => {
        s.querySelector('[data-a=dup]').onclick = async () => {
          const d = await dbGet('drafts', id); d.id = uid(); d.updated = Date.now(); d.basic.insured = (d.basic.insured || '') + '（複製）';
          await dbPut('drafts', d); closeSheet(); home(); };
        s.querySelector('[data-a=del]').onclick = async () => {
          closeSheet();
          if (!(await confirmSheet('刪除這份報告？', '報告內容與照片會從這支手機刪除，無法復原。', '刪除', true))) return;
          const d = await dbGet('drafts', id);
          for (const pid of photoIds(d)) await dbDel('photos', pid);
          await dbDel('drafts', id); toast('已刪除'); home(); };
      });
    });
  }
  const photoIds = d => [...Object.values(d.sections).flatMap(s => s.photos.map(p => p.id)), ...(d.plan ? [d.plan.id] : [])];

  // ---------------------------------------------------------- 編輯畫面
  function tabs() {
    const t = [['notes', '筆記'], ['basic', '基本資料']];
    if (D.type === 'cope') t.push(['cope', 'COPE']);
    SECS.forEach(([k]) => t.push([k, SHORT[k]]));
    t.push(['expo', '曝露・損失・天災'], ['out', '產生 Word']);
    return t;
  }
  const filled = k => {
    if (SECS.some(([s]) => s === k)) return !!(D.sections[k].text.trim() || D.sections[k].photos.length);
    if (k === 'notes') return !!D.notes.trim();
    if (k === 'basic') return !!D.basic.insured.trim();
    return false;
  };
  // ---- 檢查漏寫（不影響產生 Word）：自動填入後可用
  const CHECK_RULES = {
    biz: [['人員 / 員工人數', /員工|人員|人數|職員|\d+\s*[人名位]/], ['警衛或保全', /警衛|保全/], ['巡邏', /巡邏|巡檢|巡查/],
      ['CCTV / 監視攝影數量', /(CCTV|監視|攝影)[^。\n]{0,15}\d|\d+\s*(支|台|部|組|個|具)[^。\n]{0,6}(CCTV|監視|攝影)/i],
      ['錄影存取天數', /(存取|保存|保留|儲存|錄影|存檔)[^。\n]{0,15}\d+\s*(天|日)|\d+\s*(天|日)[^。\n]{0,8}(存取|保存|保留|儲存|錄影|存檔)/]],
    stor: [['堆高機', /堆高機/]],
    mgmt: [['吸菸管制', /吸菸|吸煙|抽菸|抽煙|禁菸|禁煙/], ['動火作業', /動火/], ['緊急發電機', /發電機/], ['契約容量', /契約容量/]],
    fire: [['蓄水池或消防水量', /蓄水池|消防水池|水池|消防水量|水量/], ['火警受信總機', /受信總機|受信機|火警總機/]],
  };
  function checkReport() {
    const out = [], add = (tab, msg) => out.push({ tab, msg });
    if (!D.basic.insured.trim()) add('basic', '被保險人名稱 未填');
    if (!D.basic.address.trim()) add('basic', '標的物地址 未填');
    if (!D.basic.date.trim()) add('basic', '查勘日期 未填');
    for (const k of ['biz', 'constr', 'proc', 'stor', 'mgmt', 'fire']) {
      const sec = D.sections[k]; if (!sec) continue;
      const name = (SECS.find(([x]) => x === k) || [k, k])[1], t = sec.text.trim();
      if (!t) { add(k, `${name} 內容空白`); continue; }
      for (const [what, rx] of CHECK_RULES[k] || []) if (!rx.test(t)) add(k, `${name} 未提到：${what}`);
    }
    return out;
  }
  function showChecks() {
    const list = checkReport();
    sheet(`<h3>${list.length ? `檢查結果：${list.length} 項可能漏寫` : '檢查結果：沒有發現漏寫 ✓'}</h3>
      <p class="hint" style="font-size:14px">只是提醒，不影響產生 Word。點一項可直接前往該分頁。</p>
      ${list.map((x, i) => `<button class="opt" data-i="${i}">${esc(x.msg)}<small>前往「${esc((tabs().find(([k]) => k === x.tab) || ['', x.tab])[1])}」</small></button>`).join('')}
      <div class="btns"><button class="btn block" id="ck-close">關閉</button></div>`, s => {
      s.querySelectorAll('[data-i]').forEach(b => b.onclick = () => { closeSheet(); tab = list[+b.dataset.i].tab; editor(); window.scrollTo(0, 0); });
      s.querySelector('#ck-close').onclick = closeSheet;
    });
  }
  const dropKbbar = () => { const b = document.getElementById('kbbar'); if (b) b.remove(); document.body.classList.remove('typing'); };
  function editor() {
    dropKbbar();
    if (!tabs().some(([k]) => k === tab)) tab = 'basic';
    app.innerHTML = `
      <div class="bar"><button class="icon-btn" id="back" aria-label="返回">‹</button>
        <h1>${esc(D.basic.insured || '未命名報告')}</h1>
        ${D.autofilled ? (() => { const n = checkReport().length;
          return `<button class="check-btn ${n ? 'warn' : 'ok'}" id="check">${n ? `檢查 <b>${n}</b>` : '檢查 ✓'}</button>`; })() : ''}
        <div class="seg"><button data-type="rate" class="${D.type === 'rate' ? 'on' : ''}">費率</button><button data-type="cope" class="${D.type === 'cope' ? 'on' : ''}">COPE</button></div></div>
      <nav class="tabs">${tabs().map(([k, n]) => `<button class="tab ${k === tab ? 'on' : ''}" data-tab="${k}">${n}${filled(k) ? '<span class="dot"></span>' : ''}</button>`).join('')}</nav>
      <main id="main"></main>
      <div class="actionbar" id="ab"></div>`;
    $('#back').onclick = async () => { await saveNow(); home(); };
    const ck = $('#check'); if (ck) ck.onclick = showChecks;
    app.querySelectorAll('[data-type]').forEach(b => b.onclick = () => { D.type = b.dataset.type; queueSave(); editor(); });
    app.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { tab = b.dataset.tab; editor(); window.scrollTo(0, 0); });
    const on = app.querySelector('.tab.on'); on && on.scrollIntoView({ inline: 'center', block: 'nearest' });
    ({ notes: pNotes, basic: pBasic, cope: pCope, expo: pExpo, out: pOut }[tab] || pSection)();
    bind($('#main'));
  }

  // 欄位產生器
  const inp = (path, label, ph = '', extra = '') => `<div class="field"><label>${label}${extra}</label>
    <input type="text" data-k="${path}" value="${esc(get(path))}" placeholder="${esc(ph)}" autocomplete="off"></div>`;
  const area = (path, label, ph = '', cls = '', phraseKey = '') => `<div class="field"><label><span>${label}</span><span class="tools">
    ${PHRASE_KEEP.includes(phraseKey) ? `<button class="chip" data-phr="${phraseKey}" data-for="${path}">常用語句</button>` : ''}</span></label>
    <textarea data-k="${path}" class="${cls}" placeholder="${esc(ph)}">${esc(get(path))}</textarea></div>`;
  function bind(root) {
    root.querySelectorAll('[data-k]').forEach(el => {
      el.addEventListener('input', () => { set(el.dataset.k, el.value);
        if (el.dataset.k === 'basic.insured') $('.bar h1').textContent = el.value || '未命名報告'; });
      el.addEventListener('focus', () => lastFocus = el);
      el.addEventListener('blur', () => { lastFocus = el; saveNow(); });
    });
    root.querySelectorAll('[data-phr]').forEach(b => b.onclick = () => phraseSheet(b.dataset.phr, b.dataset.for));
  }
  async function phraseSheet(key, path) {
    const list = (await phrases())[key] || [];
    const ta = $(`[data-k="${path}"]`);
    sheet(`<h3>常用語句</h3><p class="hint">點一下插入；○ 為待填數字，報告中會標黃。</p>
      ${list.map((p, i) => `<button class="opt" data-i="${i}">${esc(p)}</button>`).join('') || '<p class="hint">這一欄沒有常用語句。</p>'}`, s => {
      s.querySelectorAll('[data-i]').forEach(b => b.onclick = () => {
        const p = list[+b.dataset.i], v = ta.value;
        const pos = lastFocus === ta ? ta.selectionEnd : v.length;
        const lineEnd = v.indexOf('\n', pos) < 0 ? v.length : v.indexOf('\n', pos);
        const lineStart = v.lastIndexOf('\n', pos - 1) + 1;
        let nv, caret;
        if (v.slice(lineStart, lineEnd).trim()) { nv = v.slice(0, lineEnd) + '\n' + p + v.slice(lineEnd); caret = lineEnd + 1 + p.length; }
        else { nv = v.slice(0, lineStart) + p + v.slice(lineEnd); caret = lineStart + p.length; }
        ta.value = nv; set(path, nv); closeSheet();
        ta.focus(); ta.setSelectionRange(caret, caret);
      });
    });
  }
  const ab = html => { $('#ab').innerHTML = html; };
  const genBar = (extra = '') => { ab(`${extra}<button class="btn primary" id="go">產生 Word</button>`); $('#go').onclick = () => { tab = 'out'; editor(); }; };

  // ---- 筆記
  function pNotes() {
    $('#main').innerHTML = `
      <div class="card"><h2>現場筆記</h2>
        <textarea data-k="notes" class="big" placeholder="現場邊看邊記，可用鍵盤的麥克風語音輸入。&#10;&#10;例：&#10;○○股份有限公司&#10;A棟 鋼構鐵皮 地上2層&#10;1F 射出成型區 包裝區&#10;室內消防泵浦 15HP&#10;北面 ○○路">${esc(D.notes)}</textarea>
        <div class="quick">${QUICK.map(([lab, ins], i) => `<button class="qk${ins.startsWith('#') ? ' tag' : ''}" data-q="${i}">${esc(lab)}</button>`).join('')}</div>
        <div class="row" style="margin-top:10px"><button class="btn" id="open-txt">開啟文字檔</button><button class="btn soft" id="tips">寫法小技巧</button></div></div>
      <div class="note">按下方「自動填入」，會把筆記分到各章節（依過往 300 多份報告學來的分類，約 8 成準），之後請到各分頁檢查。</div>`;
    const ta = $('[data-k="notes"]');
    bindQuick(app, ta);
    // 打字時（鍵盤開著）在鍵盤正上方浮出一排關鍵詞，不用先收鍵盤
    const bar = document.createElement('div'); bar.id = 'kbbar'; bar.hidden = true;
    bar.innerHTML = QUICK.map(([lab, ins], i) => `<button class="qk${ins.startsWith('#') ? ' tag' : ''}" data-q="${i}">${esc(lab)}</button>`).join('');
    document.body.appendChild(bar); bindQuick(bar, ta);
    const vv = window.visualViewport;
    const place = () => { if (bar.hidden) return;
      const top = vv ? vv.offsetTop + vv.height - bar.offsetHeight : window.innerHeight - bar.offsetHeight;
      bar.style.top = Math.max(0, top) + 'px'; };
    ta.addEventListener('focus', () => { bar.hidden = false; document.body.classList.add('typing'); place(); setTimeout(place, 350); });
    ta.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== ta) { bar.hidden = true; document.body.classList.remove('typing'); } }, 150));
    if (vv) { vv.addEventListener('resize', place); vv.addEventListener('scroll', place); }
    $('#open-txt').onclick = () => $('#file-notes').click();
    $('#tips').onclick = () => sheet(`<h3>筆記寫法小技巧</h3><ul>
      <li>用下方小按鈕快速插入標籤：「被保險人名稱：」「#製程 」…，接著直接寫內容；標籤本身不會填進報告。</li><li>第一行寫被保險人名稱也可以。</li><li>一棟一行：「A棟 鋼構鐵皮 地上2層」「大孝館 …」</li>
      <li>樓層行用「1F / B2 / 3樓」開頭，會整理成「1樓：…、…」。</li>
      <li>「北面 ○○路」「東面 ○○工廠 距離約3公尺」→ 外部曝露。</li>
      <li>「曝露風險高度」、日期 2026/12/3、經緯度 24.94, 121.15、地址 也會自動抓。</li>
      <li>想指定章節：行首加 #消防 #管理 #營業 #建築 #製程 #貨物 #曝露 #損失 #天災 #颱風。</li>
      <li>有「不詳、不確定」的句子會自動標【待確認】。</li></ul>`);
    ab(`<button class="btn soft" id="fill">自動填入</button><button class="btn primary" id="go">產生 Word</button>`);
    $('#fill').onclick = autofill; $('#go').onclick = () => { tab = 'out'; editor(); };
  }
  $('#file-notes').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    const buf = await f.arrayBuffer(); let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('big5').decode(buf); }
    D.notes = text.replace(/^﻿/, ''); queueSave(); editor();
  };
  async function autofill() {
    await saveNow();
    if (!D.notes.trim()) return toast('請先寫或貼上現場筆記');
    if (!MODEL_LOADED) { try { NotesParser.setModel(await loadJSON('data/model.json')); } catch { } MODEL_LOADED = true; }
    const res = NotesParser.parse(D.notes);
    const hasContent = SECS.some(([k]) => D.sections[k].text.trim()) || D.loss.trim() || D.exposure.extra.trim() ||
      (D.natcat.flood.trim() && D.natcat.flood.trim() !== FLOOD_LEAD.trim()) || D.natcat.typhoon.trim();
    let overwrite = true;
    if (hasContent) {
      const ans = await new Promise(ok => sheet(`<h3>各分頁已有內容</h3><p class="hint" style="font-size:14.5px">要怎麼處理筆記整理出來的內容？</p>
        <div class="btns"><button class="btn primary block" data-a="ow">覆蓋原內容</button><button class="btn block" data-a="ap">附加在後面（欄位只補空白的）</button>
        <button class="btn block" data-a="no">取消</button></div>`, s => {
        s.querySelector('[data-a=ow]').onclick = () => { closeSheet(); ok('ow'); };
        s.querySelector('[data-a=ap]').onclick = () => { closeSheet(); ok('ap'); };
        s.querySelector('[data-a=no]').onclick = () => { closeSheet(); ok(null); }; }));
      if (!ans) return; overwrite = ans === 'ow';
    }
    const F = { insured: 'basic.insured', address: 'basic.address', date: 'basic.date', latlng: 'basic.latlng', expo_level: 'exposure.level', occupancy: 'basic.occupancy' };
    for (const [k, v] of Object.entries(res.fields)) if (F[k] && (overwrite || !String(get(F[k])).trim() || k === 'date')) set(F[k], v);
    for (const [s, v] of Object.entries(res.exposure)) if (overwrite || !D.exposure[s].trim()) D.exposure[s] = v;
    const put = (path, lines) => { if (!lines.length) return; let old = String(get(path)).trim();
      if (path === 'natcat.flood' && old === FLOOD_LEAD.trim()) old = '';
      const nv = lines.join('\n'); set(path, overwrite || !old ? nv : old + '\n' + nv); };
    for (const [k, lines] of Object.entries(res.sections)) put(`sections.${k}.text`, lines);
    put('loss', res.loss); put('natcat.flood', res.flood); put('natcat.typhoon', res.typhoon); put('exposure.extra', res.expo_extra);
    put('basic.structure', res.structure);
    D.autofilled = true;
    await saveNow();
    const nCheck = checkReport().length;
    const firstSec = SECS.find(([k]) => res.sections[k].length);
    sheet(`<h3>已依筆記填入 ✓</h3><ul>${NotesParser.summary(res).map(x => `<li>${esc(x)}</li>`).join('')}</ul>
      <p class="hint">自動分類約 8 成準，請到各分頁檢查、修改；沒填到的欄位報告中會標【待補】。</p>
      <div class="btns">${nCheck ? `<button class="btn soft block" id="ck2">檢查漏寫（${nCheck} 項）</button>` : ''}
        <button class="btn primary block" id="chk">逐頁檢查</button><button class="btn block" id="cl">留在筆記</button></div>`, s => {
      const c2 = s.querySelector('#ck2'); if (c2) c2.onclick = () => { closeSheet(); editor(); showChecks(); };
      s.querySelector('#chk').onclick = () => { closeSheet(); tab = 'basic'; editor(); window.scrollTo(0, 0); };
      s.querySelector('#cl').onclick = () => { closeSheet(); editor(); };
    });
  }

  // ---- 基本資料
  function pBasic() {
    const cope = D.type === 'cope';
    $('#main').innerHTML = `
      <div class="card"><h2>標的物基本資訊</h2>${inp('basic.insured', '被保險人名稱')}${inp('basic.address', '標的物地址')}
        ${cope ? inp('basic.naics', 'NAICS CODE', '例：334111-Electronic Computer Manufacturing') : ''}</div>
      <div class="card"><h2>任務資訊</h2>
        ${cope ? inp('basic.assign', '指派類別') : ''}${inp('basic.engineer', '查勘工程師', '', '<span class="hint">會記住</span>')}
        <div class="field"><label>查勘日期<button class="chip" id="today">今天</button></label>
          <input type="text" id="date" value="${esc(D.basic.date)}" placeholder="直接輸入 8 位數字，例：20261214" inputmode="numeric" pattern="[0-9/]*" autocomplete="off"></div>
        ${inp('basic.unit', '業務單位', '', '<span class="hint">會記住</span>')}${cope ? inp('basic.reviewer', '覆核工程師', '', '<span class="hint">會記住</span>') : ''}
        ${inp('basic.underwriter', '核保人員')}
        <div class="field"><label>緯度 / 經度${navigator.geolocation ? '<button class="chip" id="gps">用目前位置</button>' : ''}</label>
          <input type="text" data-k="basic.latlng" value="${esc(D.basic.latlng)}" placeholder="25.048878 / 121.365318" inputmode="decimal"></div></div>
      <div class="card"><h2>建築物 / 費率</h2>
        ${area('basic.structure', '建築物結構', '一行一段。例：鋼筋混凝土造水泥平屋頂，地上3層，特二等建築。')}
        ${inp('basic.occupancy', '使用性質及費率', '例：物流中心（E0201A3）“C”')}${inp('basic.quake', '地震險建築結構等級', '例：A級')}
        <div class="field"><label>廠區配置圖</label>
          ${D.plan ? `<img class="plan-img" id="plan-img"><div class="row"><button class="btn" id="plan-pick">更換</button><button class="btn danger" id="plan-del">移除</button></div>`
            : `<button class="btn block" id="plan-pick">＋ 加入配置圖（拍照或相簿）</button><p class="hint">可不加，報告會留【待補】。</p>`}</div></div>`;
    const di = $('#date');
    di.addEventListener('input', () => {        // 只留數字，自動補「/」：20261214 → 2026/12/14
      const d = di.value.replace(/\D/g, '').slice(0, 8);
      di.value = d.slice(0, 4) + (d.length > 4 ? '/' + d.slice(4, 6) : '') + (d.length > 6 ? '/' + d.slice(6, 8) : '');
      set('basic.date', di.value);
    });
    di.addEventListener('blur', () => {
      const d = di.value.replace(/\D/g, '');
      if (!d) return;
      const y = +d.slice(0, 4), m = +d.slice(4, 6), dd = +d.slice(6, 8);
      if (d.length === 8 && y > 1990 && m >= 1 && m <= 12 && dd >= 1 && dd <= 31) { di.value = `${y}/${m}/${dd}`; set('basic.date', di.value); }
      else toast('查勘日期請輸入 8 位數字，例：20261214');
    });
    $('#today').onclick = () => { const v = today(); set('basic.date', v); di.value = v; };
    const g = $('#gps'); if (g) g.onclick = () => { toast('定位中…');
      navigator.geolocation.getCurrentPosition(p => { const v = `${p.coords.latitude.toFixed(6)} / ${p.coords.longitude.toFixed(6)}`;
        set('basic.latlng', v); $('[data-k="basic.latlng"]').value = v; toast('已填入目前位置'); },
      () => toast('無法取得位置（請允許定位權限）'), { enableHighAccuracy: true, timeout: 15000 }); };
    $('#plan-pick').onclick = () => photoPicker('plan');
    if (D.plan) { photoURL(D.plan.id).then(u => { const im = $('#plan-img'); if (im) im.src = u; });
      $('#plan-del').onclick = async () => { await dbDel('photos', D.plan.id); D.plan = null; await saveNow(); editor(); }; }
    genBar();
  }
  $('#file-plan').onchange = async e => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) await addPhotos('plan', fs); };

  // ---- 加入照片：拍照（可選擇是否存入相簿）或從相簿選
  let camTarget = null, camSave = false;
  const camPref = () => localStorage.getItem('cameraSave');       // 'yes' | 'no' | null（每次都問）
  function photoPicker(target) {
    const pref = camPref();
    sheet(`<h3>${target === 'plan' ? '加入配置圖' : '加入照片'}</h3>
      <button class="opt" data-a="cam">📷 拍照<small>開啟相機${pref ? `・拍完${pref === 'yes' ? '存入' : '不存入'}相簿` : ''}</small></button>
      <button class="opt" data-a="lib">🖼️ 從相簿選擇<small>${target === 'plan' ? '選一張' : '可一次選多張'}</small></button>
      ${pref ? '<button class="opt" data-a="reset"><small>拍照後是否存入相簿：改回每次都問</small></button>' : ''}`, s => {
      s.querySelector('[data-a=cam]').onclick = () => { closeSheet(); pref ? openCamera(target, pref === 'yes') : askSave(target); };
      s.querySelector('[data-a=lib]').onclick = () => { closeSheet(); $(target === 'plan' ? '#file-plan' : '#file-photo').click(); };
      const r = s.querySelector('[data-a=reset]'); if (r) r.onclick = () => { localStorage.removeItem('cameraSave'); closeSheet(); toast('之後拍照前會先詢問'); };
    });
  }
  function askSave(target) {
    sheet(`<h3>拍照後要存入相簿嗎？</h3>
      <p class="hint" style="font-size:14px">照片都會加入報告。選「存入相簿」時，拍完會跳出分享選單，請點「儲存影像」（iPhone 網頁無法直接寫入相簿）。</p>
      <div class="btns"><button class="btn primary block" data-a="no">不存入相簿，直接拍照</button>
        <button class="btn block" data-a="yes">存入相簿</button></div>
      <label class="switch" style="margin-top:8px"><input type="checkbox" id="cam-rem"><div><b>記住我的選擇</b><span>之後可在「加入照片」選單改回每次都問</span></div></label>`, s => {
      const go = yes => { if (s.querySelector('#cam-rem').checked) localStorage.setItem('cameraSave', yes ? 'yes' : 'no'); closeSheet(); openCamera(target, yes); };
      s.querySelector('[data-a=no]').onclick = () => go(false);
      s.querySelector('[data-a=yes]').onclick = () => go(true);
    });
  }
  function openCamera(target, save) { camTarget = target; camSave = save; $('#file-camera').click(); }
  $('#file-camera').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    const target = camTarget, save = camSave;
    await addPhotos(target, [f], true);
    const canShare = navigator.canShare && navigator.canShare({ files: [f] });
    sheet(`<h3>已加入報告 ✓</h3>
      ${save ? `<p class="hint" style="font-size:14px">按「存入相簿」後，在分享選單點「儲存影像」。</p>` : ''}
      <div class="btns">${save ? `<button class="btn soft block" data-a="save">存入相簿</button>` : ''}
        ${target !== 'plan' ? '<button class="btn primary block" data-a="again">📷 再拍一張</button>' : ''}
        <button class="btn block" data-a="done">完成</button></div>`, s => {
      const sv = s.querySelector('[data-a=save]');
      if (sv) sv.onclick = async () => {
        if (canShare) { try { await navigator.share({ files: [f] }); sv.textContent = '已開啟分享選單 ✓'; } catch (err) { if (err.name !== 'AbortError') toast('無法存入相簿：' + err.message); } }
        else { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name || 'photo.jpg'; a.click(); }
      };
      const ag = s.querySelector('[data-a=again]'); if (ag) ag.onclick = () => { closeSheet(); openCamera(target, save); };
      s.querySelector('[data-a=done]').onclick = closeSheet;
    });
  };
  async function addPhotos(target, files, quiet = false) {
    if (target === 'plan') {
      toast('處理圖片中…');
      const p = await processImage(files[0], 2400); if (D.plan) await dbDel('photos', D.plan.id);
      D.plan = { id: p.id }; await saveNow(); editor(); return;
    }
    const sec = D.sections[target]; let n = 0, ok = 0;
    for (const f of files) { toast(`處理照片 ${++n} / ${files.length}…`, 60000);
      try { const p = await processImage(f, 1600); sec.photos.push({ id: p.id, caption: '' }); ok++; }
      catch { toast('有照片無法讀取，已略過'); } }
    await saveNow(); if (!quiet) toast(`已加入 ${ok} 張照片`); else $('#toast').hidden = true;
    editor();
    const last = app.querySelector(`[data-cap="${sec.photos.length - ok}"]`); last && last.scrollIntoView({ block: 'center' });
  }

  // ---- COPE
  function pCope() {
    const si = [['building', '建築物及營業裝修'], ['equipment', '營業生財及機械設備'], ['stock', '貨物'], ['other', '其他項目'], ['bi', '營業中斷險保險金額 (BI)']];
    $('#main').innerHTML = `
      <div class="card"><h2>風險概述</h2>${area('cope.cons', '缺點', '一行一點')}${area('cope.pros', '優點', '一行一點')}</div>
      <div class="card"><h2>損害防阻服務建議</h2>${inp('cope.score_now', '現階段風險評分')}${inp('cope.factors', '需改善風險因子')}
        ${inp('cope.service', '對應之服務項目')}${inp('cope.score_after', '改善後風險評分')}${inp('cope.lp_remark', '備註', '可空白')}</div>
      <div class="card"><h2>保險金額 (NTD)</h2>
        ${si.map(([k, l]) => `<div class="field"><label>${l}</label><input type="text" inputmode="numeric" data-k="cope.si.${k}" value="${esc(D.cope.si[k])}" placeholder="只填數字，逗號自動加"></div>`).join('')}
        <div class="field"><label>總保險金額（PD + BI）<span class="hint" id="sum"></span></label>
          <input type="text" inputmode="numeric" data-k="cope.si.total" value="${esc(D.cope.si.total)}" placeholder="空白則自動加總（PD + BI）"></div>
        ${inp('cope.si.period', '補償期間')}${inp('cope.si.remark', '備註')}</div>
      <div class="card"><h2>最大可能損失</h2>${inp('cope.eml_cause', 'EML 損失原因')}${area('cope.eml_desc', 'EML 敘述', '', '', 'eml_desc')}
        ${inp('cope.pml_cause', 'PML 損失原因')}${area('cope.pml_desc', 'PML 敘述', '', '', 'pml_desc')}
        <p class="hint">EML/PML 金額表與風險評等表是 Excel 物件，報告中會留【待補】，請在電腦上從舊報告複製貼上。</p></div>`;
    const sum = () => { const n = ['building', 'equipment', 'stock', 'other', 'bi'].map(k => String(D.cope.si[k]).replace(/,/g, '').trim()).filter(x => x);
      const el = $('#sum'), manual = String(D.cope.si.total).trim();
      el.textContent = manual ? '已手動填寫' : !n.length ? '' : n.every(x => /^\d+$/.test(x))
        ? '自動加總 ' + n.reduce((a, b) => a + Number(b), 0).toLocaleString('en-US') : '有非數字，無法自動加總'; };
    $('#main').addEventListener('input', sum); sum();
    genBar();
  }

  // ---- 各章節 + 照片
  function pSection() {
    const name = SECS.find(([k]) => k === tab)[1], sec = D.sections[tab];
    $('#main').innerHTML = `
      <div class="card"><h2>${name}</h2>${area(`sections.${tab}.text`, '內容', '一行一段。「◎ A棟：…」開頭冒號前會變粗體；空白則輸出【待補】。', 'big', tab)}</div>
      <div class="card"><h2>照片 <span class="hint" style="font-weight:400">${sec.photos.length} 張・兩張一列，排在本節文字後</span></h2>
        <div class="photos">${sec.photos.map((p, i) => `
          <div class="ph" data-i="${i}"><div class="img" data-pid="${p.id}"><span class="num">${i + 1}</span></div>
            <input type="text" data-cap="${i}" value="${esc(p.caption)}" placeholder="照片說明">
            <div class="ops"><button data-mv="-1" aria-label="往前">←</button><button data-mv="1" aria-label="往後">→</button><button data-rm aria-label="刪除">🗑</button></div></div>`).join('')}
          <button class="add-photo" id="add-ph">＋ 拍照 / 選照片</button></div></div>`;
    app.querySelectorAll('[data-pid]').forEach(el => photoURL(el.dataset.pid).then(u => el.style.backgroundImage = `url("${u}")`));
    app.querySelectorAll('[data-cap]').forEach(el => el.addEventListener('input', () => { sec.photos[+el.dataset.cap].caption = el.value; queueSave(); }));
    app.querySelectorAll('.ph').forEach(el => { const i = +el.dataset.i;
      el.querySelectorAll('[data-mv]').forEach(b => b.onclick = () => { const j = i + +b.dataset.mv;
        if (j < 0 || j >= sec.photos.length) return; [sec.photos[i], sec.photos[j]] = [sec.photos[j], sec.photos[i]]; saveNow(); editor(); });
      el.querySelector('[data-rm]').onclick = async () => {
        if (!(await confirmSheet('刪除這張照片？', esc(sec.photos[i].caption || '（未填說明）'), '刪除', true))) return;
        await dbDel('photos', sec.photos[i].id); sec.photos.splice(i, 1); await saveNow(); editor(); }; });
    $('#add-ph').onclick = () => photoPicker(tab);
    genBar();
  }
  $('#file-photo').onchange = async e => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) await addPhotos(tab, fs); };
  async function processImage(file, max) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image(); img.src = url; await img.decode();
      let w = img.naturalWidth, h = img.naturalHeight; const k = Math.min(1, max / Math.max(w, h));
      w = Math.round(w * k); h = Math.round(h * k);
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(img, 0, 0, w, h);
      const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.85));
      const p = { id: uid(), blob, w, h }; await dbPut('photos', p); return p;
    } finally { URL.revokeObjectURL(url); }
  }
  async function photoURL(id) {
    if (urls.has(id)) return urls.get(id);
    const p = await dbGet('photos', id); if (!p) return '';
    const u = URL.createObjectURL(p.blob); urls.set(id, u); return u;
  }

  // ---- 曝露 / 損失 / 天災
  function pExpo() {
    $('#main').innerHTML = `
      <div class="card"><h2>外部曝露風險</h2>
        ${['北', '南', '西', '東'].map(s => inp(`exposure.${s}`, `${s}面`, '例：○○路 / ○○公司距離約8公尺')).join('')}
        ${area('exposure.extra', '補充說明', '可空白', '', 'expo_extra')}
        <div class="field"><label>曝露風險程度</label><div class="levels">${['低度', '中度', '高度', '極高度'].map(l =>
          `<button data-lv="${l}" class="${D.exposure.level === l ? 'on' : ''}">${l}</button>`).join('')}</div>
          <p class="hint">報告輸出：整體而言，外部曝露風險${esc(D.exposure.level || '○○')}。</p></div></div>
      <div class="card"><h2>損失紀錄</h2>${area('loss', '損失紀錄', '例：近年無損失紀錄。', '', 'loss')}</div>
      <div class="card"><h2>天災風險</h2>${area('natcat.flood', '洪水', '已預填固定開頭，請接著寫結論', '', 'flood')}${area('natcat.typhoon', '颱風', '', '', 'typhoon')}</div>`;
    app.querySelectorAll('[data-lv]').forEach(b => b.onclick = () => { set('exposure.level', D.exposure.level === b.dataset.lv ? '' : b.dataset.lv); editor(); });
    genBar();
  }

  // ---- 產生
  function todoCount() {
    const b = D.basic, miss = [];
    const need = [['insured', '被保險人名稱'], ['address', '標的物地址'], ['engineer', '查勘工程師'], ['date', '查勘日期'], ['unit', '業務單位'],
      ['underwriter', '核保人員'], ['latlng', '緯度/經度'], ['occupancy', '使用性質及費率'], ['quake', '地震險等級']];
    need.forEach(([k, n]) => { if (!String(b[k]).trim()) miss.push(n); });
    SECS.forEach(([k, n]) => { if (!D.sections[k].text.trim()) miss.push(n); });
    const all = JSON.stringify([D.basic, D.sections, D.exposure, D.loss, D.natcat, D.cope]);
    const marks = (all.match(/【待補|【待確認|○/g) || []).length;
    return { miss, marks };
  }
  function pOut() {
    const { miss, marks } = todoCount(), cope = D.type === 'cope';
    $('#main').innerHTML = `
      <div class="card"><h2>${cope ? 'COPE' : '費率報告'}</h2>
        <p style="margin:0 0 6px"><b>${esc(fileName(false))}</b></p>
        ${miss.length ? `<p class="hint" style="color:#b26a00">未填（報告會標黃底【待補】）：${miss.map(esc).join('、')}</p>` : '<p class="hint" style="color:#1f8a4c">主要欄位都已填寫 ✓</p>'}
        ${marks ? `<p class="hint" style="color:#b26a00">內文還有 ${marks} 處【待補】/【待確認】/ ○ 待處理。</p>` : ''}</div>
      ${cope ? `<div class="card"><h2>輸出選項</h2>
        <label class="switch"><input type="checkbox" id="esg" ${D.cope.esg ? 'checked' : ''}><div><b>附 ESG 評估勾選表</b><span>環境保護（適用製造業）；核取方塊全部未勾，在 Word 點選</span></div></label>
        <label class="switch"><input type="checkbox" id="ext" ${D.cope.external_copy ? 'checked' : ''}><div><b>同時產生對外版「_查勘報告」</b><span>不含任務資訊、風險概述、損害防阻、風險評等</span></div></label></div>` : ''}
      <div class="note">產生後可「分享」存到「檔案」、傳 LINE 或 Email 到電腦。Word 檔在手機上排版可能略有不同，請在電腦上做最後檢查。</div>`;
    if (cope) { $('#esg').onchange = e => set('cope.esg', e.target.checked); $('#ext').onchange = e => set('cope.external_copy', e.target.checked); }
    ab(`<button class="btn primary" id="gen">產生 Word</button>`); $('#gen').onclick = generate;
  }
  function fileName(external) {
    const name = (D.basic.insured || '未命名').replace(/[\\/:*?"<>|【】]/g, '').trim() || '未命名';
    const y = (parseInt(String(D.basic.date).slice(0, 4), 10) || new Date().getFullYear()) - 1911;
    return D.type === 'cope' ? `${name}_${y}_${external ? '查勘報告' : 'COPE'}.docx` : `${name}_${y}費率報告.docx`;
  }
  async function generate() {
    const btn = $('#gen'); btn.disabled = true; btn.textContent = '產生中…';
    try {
      await saveNow();
      if (!TPL) TPL = await loadJSON('data/templates.json');
      const data = JSON.parse(JSON.stringify(D));
      if (data.natcat.flood.trim() === FLOOD_LEAD.trim()) data.natcat.flood = '';
      const loadP = async id => { const p = await dbGet('photos', id); if (!p) return null;
        return { bytes: new Uint8Array(await p.blob.arrayBuffer()), w: p.w, h: p.h }; };
      for (const [k] of SECS) for (const ph of data.sections[k].photos) ph.photo = await loadP(ph.id);
      data.plan_photo = data.plan ? await loadP(data.plan.id) : null;
      const outs = [[fileName(false), Engine.build(TPL, data, false)]];
      if (data.type === 'cope' && data.cope.external_copy) outs.push([fileName(true), Engine.build(TPL, data, true)]);
      const rem = remember(); REMEMBER.forEach(k => { if (D.basic[k]) rem[k] = D.basic[k]; }); localStorage.setItem('remember', JSON.stringify(rem));
      const files = outs.map(([n, b]) => new File([b], n, { type: b.type }));
      sheet(`<h3>已產生 ✓</h3>${files.map((f, i) => `<div class="file-out"><div class="ic">W</div>
          <div class="n">${esc(f.name)}<br><span class="hint">${(f.size / 1024 / 1024).toFixed(1)} MB</span></div>
          <button class="btn soft" data-dl="${i}">下載</button></div>`).join('')}
        <div class="btns">${navigator.canShare && navigator.canShare({ files }) ? '<button class="btn primary block" id="share">分享 / 存到「檔案」</button>' : ''}
          <button class="btn block" id="done">完成</button></div>`, s => {
        const sh = s.querySelector('#share');
        if (sh) sh.onclick = async () => { try { await navigator.share({ files, title: files[0].name }); } catch (e) { if (e.name !== 'AbortError') toast('分享失敗：' + e.message); } };
        s.querySelectorAll('[data-dl]').forEach(b => b.onclick = () => { const f = files[+b.dataset.dl];
          const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; document.body.appendChild(a); a.click();
          setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000); });
        s.querySelector('#done').onclick = closeSheet;
      });
    } catch (e) { console.error(e); toast('產生失敗：' + e.message, 5000); }
    finally { btn.disabled = false; btn.textContent = '產生 Word'; }
  }

  // ---------------------------------------------------------- 啟動
  window.addEventListener('pagehide', saveNow);
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => { });
  window.__app = { get D() { return D; }, home, saveNow };
  home();
})();
