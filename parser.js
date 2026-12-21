// 現場筆記 → 各章節（手機版，與電腦版 notes_parser.py 相同規則 + 同一個分類模型）
'use strict';
const NotesParser = (() => {
  const SECTION_KEYWORDS = {
    fire: ['撒水', '灑水', '消防', '泵浦', '幫浦', '火警', '受信總機', '滅火', '消防栓', '排煙', '偵煙', '探測器',
      '消防隊', '水源', '水池', '警報', '室內外泵浦', '消防泵浦', '消防水池', 'LPM', '消防分隊', '滅火器'],
    mgmt: ['發電機', '吸菸', '吸煙', '禁菸', '禁煙', '動火', '承攬', '變壓器', '契約容量', '台電', '電氣室', '配電',
      '巡檢', '保養', '演練', '消防訓練', '柴油', '空調', '冰水', '鍋爐', '太陽能', '環境整潔', '電力',
      '緊急發電機', '職安', '紅外線', '饋線', 'KVA', '防液堤', '防溢堤', '吸菸區', '吸煙區', '自衛消防編組'],
    stor: ['儲放', '倉庫', '貨物', '堆放', '堆疊', '貨架', '料架', '棧板', '儲存', '存放', '化學品', '庫存', '包材',
      '成品', '原料', '儲槽', '藏書', '倉儲', '自動倉', '塑膠粒', '油品', '集中儲放', '領料'],
    proc: ['製程', '生產', '機台', '烘烤', '烤箱', '加熱', '焊', '噴漆', '塗裝', '研磨', '產線', '堆高機', '充電',
      '瓦斯', '廚房', '用火', '實驗室作業', '組立', '加工', '射出', '車床', 'CNC', '成型', 'IR爐', '燒嵌',
      '放電', '模具', '流水線', '包裝線', '烘料'],
    biz: ['員工', '人數', '上班', '班制', '輪班', '休假', '週休', '周休', '保全', '警衛', '門禁', 'CCTV', '監視',
      '成立', '創立', '營業', '承租', '租約', '學生', '教職', '開放時間', '外籍', '巡邏', '徵員', '上班時間'],
    constr: ['結構', '鋼構', '鋼筋', 'RC', '混凝土', '鐵皮', '樓層', '地上', '地下', '建物', '建築', '樓地板', '隔間',
      '夾層', '屋頂', '採光', '挑高', '區劃', '帷幕', '樓建物', '層建物', '防火門', '岩棉', '庫板', '防火填塞',
      '穿牆', '鋼骨', '鋼承板', '金屬板', '防火漆', '樓地板面積', '危險範圍', '耐燃'],
    expo: ['鄰近', '隔壁', '相鄰', '曝露', '暴露', '四周'],
    loss: ['損失', '理賠', '出險'],
    flood: ['淹水', '洪水', '潛勢', '豪雨'],
    typhoon: ['颱風', '強風'],
  };
  const TAGS = { '#消防': 'fire', '#管理': 'mgmt', '#公用': 'mgmt', '#貨物': 'stor', '#儲存': 'stor', '#製程': 'proc',
    '#製造': 'proc', '#營業': 'biz', '#建築': 'constr', '#結構': 'constr', '#曝露': 'expo', '#損失': 'loss',
    '#天災': 'flood', '#洪水': 'flood', '#颱風': 'typhoon' };
  const SECTION_NAMES = { biz: '營業敘述', constr: '建築結構及使用性質', proc: '製造流程', stor: '貨物儲存',
    mgmt: '管理制度及公用設備', fire: '消防系統', expo: '外部曝露風險', loss: '損失紀錄',
    flood: '天災風險（洪水）', typhoon: '天災風險（颱風）' };
  const WEIGHT = { flood: 3, typhoon: 3, loss: 3, expo: 2 };
  const KW_BLEND = 1.0;

  const BUILDING_RE = /^((?![全本該此各每整其])[一-鿿A-Za-z0-9]{1,8}?(?:圖書館|大樓|廠房|宿舍|館|棟)|[一二三四五六七八九十\dA-Z]{1,3}廠)(?=[\s一-鿿㄀-ㄯ（(、，,：:]|$)/;
  const FLOOR_RE = /^(B\s*\d+|\d+\s*[fF](?![a-zA-Z])|\d+\s*樓|頂樓|屋頂層|RF)\s*[:：]?\s*/i;
  const SIDE_RE = /^(北|南|東|西)\s*(?:面|側|邊|方)?\s*[:：\-－]?\s*(.+)$/;
  const DATE_RE = /(20\d{2})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})/;
  const LATLNG_RE = /(2[0-6]\.\d{3,})\s*[,\/，、 ]\s*(1[12]\d\.\d{3,})/;
  const ADDR_RE = /(?:地址[:：]?\s*)?([一-鿿]{2,4}[縣市][一-鿿]{1,4}[區鄉鎮市][^\s，,。]*?\d+(?:之\d+)?號)/;
  const FIRE_WORDS = ['撒水', '灑水'];
  const UNSURE_RE = /不詳|不確定|未知|不清楚|待確認/;
  const STRUCT_WORDS = ['鋼構', '鋼骨', '鋼筋', 'RC', '混凝土', '鐵皮', '磚造', '木造', '層'];
  const END_PUNCT = '。！？；：:';
  const LABEL_FIELDS = [
    [/^被保險人(?:名稱)?\s*[:：]?\s*/, 'insured'],
    [/^(?:標的物)?地址\s*[:：]?\s*/, 'address'],
    [/^(?:查勘)?日期\s*[:：]?\s*/, 'date'],
    [/^(?:緯度\s*\/?\s*經度|經緯度|座標)\s*[:：]?\s*/, 'latlng'],
    [/^使用性質(?:及費率(?:檔級)?)?\s*[:：]?\s*/, 'occupancy'],
  ];
  function normDate(v) {
    v = String(v || '').trim();
    let m = v.match(DATE_RE);
    if (!m && /^[\d\/\-. ]+$/.test(v)) m = v.replace(/\D/g, '').match(/^(20\d{2})(\d{2})(\d{2})$/);
    return m ? `${m[1]}/${Number(m[2])}/${Number(m[3])}` : v;
  }

  const strip = (s, chars) => { let a = 0, b = s.length;
    while (a < b && chars.includes(s[a])) a++; while (b > a && chars.includes(s[b - 1])) b--; return s.slice(a, b); };
  const sentence = s => { s = s.trim(); return !s || END_PUNCT.includes(s[s.length - 1]) || s.endsWith('）') ? s : s + '。'; };
  const items = s => s.trim().split(/\s+/).filter(x => x).join('、');
  const floorLabel = t => { t = t.replace(/ /g, '').toUpperCase(); return /^\d+F$/.test(t) ? t.slice(0, -1) + '樓' : t; };
  const isAscii = s => /^[\x00-\x7f]*$/.test(s);
  const commas = s => { s = s.trim();
    return s.replace(/\s+/g, (m, off, str) => (!isAscii(str[off - 1] || 'a') || !isAscii(str[off + m.length] || 'a')) ? '，' : m); };
  const markUnsure = s => UNSURE_RE.test(s) && !s.includes('【待確認') ? s + '【待確認】' : s;

  function kwScores(line) {
    const out = {}, low = line.toLowerCase();
    for (const [sec, words] of Object.entries(SECTION_KEYWORDS)) {
      let n = 0; for (const w of words) if (low.includes(w.toLowerCase())) n += (WEIGHT[sec] || 1) * w.length;
      if (n) out[sec] = n;
    }
    return out;
  }
  let MODEL = null;
  const setModel = m => { MODEL = m; };
  const norm = t => t.replace(/\d+(?:[.,]\d+)*/g, '0').replace(/灑水/g, '撒水').replace(/吸煙/g, '吸菸')
    .replace(/禁煙/g, '禁菸').replace(/幫浦/g, '泵浦').toUpperCase();
  function feats(t) {
    t = norm(t); const f = [];
    for (const seg of t.match(/[A-Z]+|[^\sA-Z0-9，。、；：:,.()（）「」\/\-－~～%*×X+]+/g) || []) {
      if (isAscii(seg)) { f.push('#' + seg); continue; }
      const ch = Array.from(seg);
      for (const n of [1, 2, 3]) for (let i = 0; i + n <= ch.length; i++) f.push(ch.slice(i, i + n).join(''));
    }
    return f;
  }
  function score(line, ctx = null) {
    const kw = kwScores(line);
    const fs = MODEL ? feats(line).filter(g => g in MODEL.f) : [];
    if (!fs.length) { let best = null, bv = 0; for (const [k, v] of Object.entries(kw)) if (v > bv) { best = k; bv = v; } return best; }
    const secs = MODEL.secs, tot = MODEL.prior.slice();
    for (const g of fs) { const row = MODEL.f[g]; for (let i = 0; i < secs.length; i++) tot[i] += row[i]; }
    const kwn = { ...kw }; kwn.nat = (kwn.flood || 0) + (kwn.typhoon || 0); delete kwn.flood; delete kwn.typhoon;
    const sc = secs.map((s, i) => tot[i] + KW_BLEND * (kwn[s] || 0));
    const order = secs.map((_, i) => i).sort((a, b) => sc[b] - sc[a]);
    let sec = secs[order[0]];
    const c2 = (ctx === 'flood' || ctx === 'typhoon') ? 'nat' : ctx;
    if (c2 && sc[order[0]] - sc[order[1]] < 1.5 && secs[order[1]] === c2) sec = c2;
    if (sec === 'nat') return /颱風|強風|風災|風速/.test(line) ? 'typhoon' : 'flood';
    return sec;
  }
  function splitFloors(text) {
    const re = /(^|[，,。；\s²³])((?:附屬建物)?(?:B\d{1,2}|\d{1,2}F)(?:夾層)?)\s*/gi;
    const ms = []; let m;
    while ((m = re.exec(text))) { ms.push({ start: m.index + m[1].length, end: m.index + m[0].length, tok: m[2] }); if (m[0] === '') re.lastIndex++; }
    if (ms.length < 2) return [null, null];
    const head = strip(text.slice(0, ms[0].start), ' ，,。');
    const rows = ms.map((x, i) => {
      const body = strip(text.slice(x.end, i + 1 < ms.length ? ms[i + 1].start : text.length), ' ，,；');
      const label = x.tok.toUpperCase().replace(/ /g, '').replace(/(\d+)F/g, '$1樓');
      return sentence(body ? `${label}：${body}` : label);
    });
    return [head, rows];
  }
  function classifyLine(line, ctx) {
    line = line.replace(/([^\s，。；:：])(?=(?:原料|產品|主要產品)\s*[:：])/g, '$1。');
    const sents = line.replace(/([。；])/g, '$1\u0000').split('\u0000').filter(s => s.trim());
    const out = []; let prev = ctx;
    for (const s of sents) {
      const st = s.trim();
      const label = /^(原料|產品|主要產品)\s*[:：]/.test(st);
      const sec = label ? 'proc' : (score(st, prev) || prev || 'constr');
      if (out.length && out[out.length - 1][0] === sec && !label && !/^(原料|產品|主要產品)/.test(out[out.length - 1][1]))
        out[out.length - 1][1] += st;
      else out.push([sec, st]);
      prev = sec;
    }
    return out;
  }
  const fireFragments = t => t.split(/[\s，,。；]+/).filter(p => FIRE_WORDS.some(w => p.includes(w)));

  function parse(notes) {
    const res = { fields: {}, sections: { biz: [], constr: [], proc: [], stor: [], mgmt: [], fire: [] },
      exposure: {}, expo_extra: [], loss: [], flood: [], typhoon: [], structure: [] };
    const tagRx = new RegExp('(?=' + Object.keys(TAGS).map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')');
    const lines = String(notes || '').split(/\r?\n/).flatMap(l => l.split(tagRx)).map(l => l.trim()).filter(l => l);   // 行中間的 #標籤：標籤後面的內容自成一段
    let building = null, ctx = null;
    lines.forEach((raw, i) => {
      let line = raw, m;
      for (const [rx, key] of LABEL_FIELDS) {
        const mm = line.match(rx);
        if (!mm) continue;
        let val = line.slice(mm[0].length).trim();
        if (key === 'date') val = normDate(val);
        else if (key === 'latlng') { const ml = val.match(LATLNG_RE); if (ml) val = `${ml[1]} / ${ml[2]}`; }
        if (val) res.fields[key] = val;
        return;
      }
      if (i === 0 && !line.startsWith('#') && line.length <= 40 && !/[，。；,]/.test(line) && !ADDR_RE.test(line) && !DATE_RE.test(line) && !FLOOR_RE.test(line)) {
        res.fields.insured = line.replace(/\s*(現場)?查勘\s*$/, ''); return; }
      if ((m = line.match(LATLNG_RE)) && !('latlng' in res.fields)) {
        res.fields.latlng = `${m[1]} / ${m[2]}`;
        if (strip(line.replace(new RegExp(LATLNG_RE.source, 'g'), ''), ' :：經緯度/').length <= 2) return; }
      if ((m = line.match(DATE_RE)) && !('date' in res.fields) && line.length <= 25) {
        res.fields.date = `${m[1]}/${Number(m[2])}/${Number(m[3])}`; return; }
      if ((m = line.match(ADDR_RE)) && !('address' in res.fields) && (line.startsWith('地址') || line.length <= m[0].length + 4)) {
        res.fields.address = m[1]; return; }
      if ((m = line.match(SIDE_RE)) && line.length <= 40) { res.exposure[m[1]] = sentence(commas(m[2])); ctx = 'expo'; return; }
      const lv = line.match(/曝露風險\s*[:：為屬]?\s*(低度|中度|高度|極高度|低|中|高|極高)/);
      if (lv) { res.fields.expo_level = lv[1].endsWith('度') ? lv[1] : lv[1] + '度'; return; }
      let forced = null;
      for (const [tag, sec] of Object.entries(TAGS)) if (line.startsWith(tag)) { forced = sec; line = line.slice(tag.length).replace(/^[ :：]+/, ''); break; }
      if (!forced) {
        const mb = line.match(BUILDING_RE), mf = line.match(FLOOR_RE);
        if (mb && !mf) {
          building = mb[1];
          let rest = strip(line.slice(mb[0].length), ' ：:，,').replace(/^(為|是)/, '');
          res.sections.constr.push(`◎ ${building}：` + (rest ? sentence(rest.replace(/\s+/g, '，')) : ''));
          if (STRUCT_WORDS.some(w => rest.includes(w))) res.structure.push(sentence(`${building}：` + rest.replace(/\s+/g, '，')));
          for (const fr of fireFragments(rest)) res.sections.fire.push(sentence(`${building}：${fr}`));
          ctx = 'constr'; return;
        }
        if (mf && (building || ctx === null || ctx === 'constr')) {
          const label = floorLabel(mf[1]);
          let rest = line.slice(mf[0].length).trim().replace(/^(是|為)/, '');
          const txt = /^(以上|以下|至|到)/.test(rest) ? sentence(label + rest.replace(/ /g, '，'))
            : (rest ? sentence(`${label}：${items(rest)}`) : sentence(label));
          res.sections.constr.push(txt);
          for (const fr of fireFragments(rest)) res.sections.fire.push(sentence(`${building ? building + '：' : ''}${label}${fr}`));
          ctx = 'constr'; return;
        }
      }
      const parts = forced ? [[forced, line]] : classifyLine(line, ctx);
      for (let [sec, seg] of parts) {
        if (sec === 'constr' && building && !forced) {
          res.sections.constr.push(markUnsure(sentence(commas(seg))));
          for (const fr of fireFragments(seg)) res.sections.fire.push(sentence(`${building}：${fr}`));
          ctx = 'constr'; continue;
        }
        if (sec !== 'constr' && ['biz', 'expo', 'loss', 'flood', 'typhoon'].includes(sec)) building = null;
        if (sec === 'typhoon' || sec === 'flood') seg = seg.replace(/^(颱風|洪水)\s*[:：，,]?\s*/, '') || seg;
        if (sec === 'constr') {
          const [head, rows] = splitFloors(seg);
          if (rows) {
            if (head) { res.sections.constr.push(markUnsure(sentence(commas(head))));
              if (STRUCT_WORDS.some(w => head.includes(w))) res.structure.push(sentence(commas(head))); }
            res.sections.constr.push(...rows); ctx = sec; continue;
          }
        }
        const text = markUnsure(sentence(commas(seg)));
        if (sec in res.sections) res.sections[sec].push(text);
        else if (sec === 'expo') res.expo_extra.push(text);
        else res[sec].push(text);
        ctx = sec;
      }
    });
    return res;
  }
  function summary(res) {
    const names = { insured: '被保險人', address: '地址', date: '查勘日期', latlng: '經緯度', expo_level: '曝露程度', occupancy: '使用性質及費率' };
    const out = Object.entries(res.fields).map(([k, v]) => `${names[k] || k}：${v}`);
    for (const [k, v] of Object.entries(res.sections)) if (v.length) out.push(`${SECTION_NAMES[k]}：${v.length} 行`);
    if (res.structure.length) out.push(`建築物結構：${res.structure.length} 行`);
    if (Object.keys(res.exposure).length) out.push('外部曝露四面：' + Object.keys(res.exposure).join('、'));
    for (const k of ['expo_extra', 'loss', 'flood', 'typhoon']) if (res[k].length) out.push(`${SECTION_NAMES[k] || '外部曝露（補充）'}：${res[k].length} 行`);
    return out;
  }
  return { parse, summary, setModel, score, normDate };
})();
if (typeof module !== 'undefined') module.exports = NotesParser;
