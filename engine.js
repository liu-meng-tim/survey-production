// 查勘報告產生引擎（手機版）— 與電腦版 report_engine.py 相同邏輯，在瀏覽器內產生 .docx，不經網路。
'use strict';
const Engine = (() => {
  const FONT = '<w:rFonts w:ascii="微軟正黑體" w:eastAsia="微軟正黑體" w:hAnsi="微軟正黑體" w:cs="Arial" w:hint="eastAsia"/>';
  const TODO_RE = /(【(?:待補|待確認)[^】]*】|○+)/;
  const PHOTO_H = 2386800, PHOTO_MAX_W = 3150000;
  const SECTIONS = [
    ['biz', 'h_biz', '營業敘述'], ['constr', 'h_constr', '建築結構及使用性質'], ['proc', 'h_proc', '製造流程'],
    ['stor', 'h_stor', '貨物儲存'], ['mgmt', 'h_mgmt', '管理制度及公用設備'], ['fire', 'h_fire', '消防系統'],
  ];
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const ws = s => String(s).replace(/\s/g, '');

  function run(text, bold = false, todo = false) {
    const rpr = FONT + (bold ? '<w:b/>' : '') + (todo ? '<w:color w:val="C00000"/>' : '') +
      '<w:kern w:val="0"/><w:sz w:val="20"/><w:szCs w:val="20"/>' + (todo ? '<w:highlight w:val="yellow"/>' : '');
    return `<w:r><w:rPr>${rpr}</w:rPr><w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
  }
  function textRuns(text, bold = false) {
    return String(text).split(TODO_RE).filter(p => p).map(p => {
      const isTodo = new RegExp('^' + TODO_RE.source + '$').test(p);
      return run(p, bold, isTodo);
    }).join('');
  }
  function lineRuns(line) {
    const m = line.match(/^(◎[^：:]*[：:])(.*)$/);
    return m ? textRuns(m[1], true) + textRuns(m[2]) : textRuns(line);
  }
  function valueRuns(v, todo = '【待補】') {
    v = String(v || '').split('\n').join(' ').trim();
    return v ? textRuns(v) : run(todo, false, true);
  }
  const pprOf = p => { const m = p.match(/<w:pPr>.*?<\/w:pPr>/s); return m ? m[0] : ''; };
  const para = (ppr, runs) => `<w:p>${ppr}${runs}</w:p>`;
  const linesOf = t => String(t || '').split(/\r?\n/).map(l => l.replace(/\s+$/, '')).filter(l => l.trim());
  const RUN_RE = /<w:r(?: [^>]*)?>.*?<\/w:r>/gs;
  const T_RE = /<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g;
  const textOf = x => [...x.matchAll(T_RE)].map(m => m[1]).join('');

  function setValue(p, label, newRuns) {
    const want = ws(label);
    const runs = [...p.matchAll(RUN_RE)];
    let acc = '', cut = -1;
    for (let i = 0; i < runs.length; i++) {
      acc += textOf(runs[i][0]);
      if (ws(acc).includes(want)) { cut = i; break; }
    }
    if (cut < 0) throw new Error('找不到標籤 ' + label);
    let end = runs[cut].index + runs[cut][0].length;
    for (const m of runs.slice(cut + 1)) {
      const txt = textOf(m[0]);
      if (txt.trim() === '' && (m[0].includes('<w:tab/>') || txt !== '')) end = m.index + m[0].length;
      else break;
    }
    return p.slice(0, end) + newRuns + '</w:p>';
  }
  function setValuesIn(xml, mapping) {
    return xml.replace(/<w:p[ >].*?<\/w:p>/gs, p => {
      const txt = ws(textOf(p));
      for (const [label, runs] of Object.entries(mapping)) if (txt.includes(ws(label))) return setValue(p, label, runs);
      return p;
    });
  }

  // ---------------------------------------------------------- photos
  class Media {
    constructor() { this.files = []; this.rels = []; this.n = 0; }
    add(photo) {           // photo: {bytes: Uint8Array, w, h}
      this.n++;
      const name = `media/photo${this.n}.jpeg`, rid = `rIdPhoto${this.n}`;
      this.files.push(['word/' + name, photo.bytes]); this.rels.push([rid, name]);
      return [rid, photo.w, photo.h];
    }
    addPart(name, bytes, type) {   // 其他嵌入檔（Excel 物件、預覽圖）
      this.n++; const rid = `rIdObj${this.n}`;
      this.files.push(['word/' + name, bytes]); this.rels.push([rid, name, type]); return rid;
    }
  }
  const REL_IMAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
  const REL_PACKAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/package';
  // EML / PML 損失金額表、風險評等表：嵌入範本 Excel（已清空舊資料），在 Word 裡雙擊即可編輯
  // EML / PML 表「保額輸入」工作表：帶入 COPE 頁的保額；損失百分比、恢復期間不填（由工程師判斷）
  function periodMonths(v) {
    v = String(v || '').replace(/\s/g, '');
    let m = v.match(/^(\d+)(個月|月|M|m)?$/); if (m) return +m[1];
    m = v.match(/^(\d+)年$/); return m ? +m[1] * 12 : null;
  }
  function lossCells(si) {
    const cells = {};
    [['B4', 'building'], ['C4', 'equipment'], ['D4', 'stock'], ['E4', 'other'], ['A22', 'bi']].forEach(([c, k]) => { const n = num(si[k]); if (n !== null) cells[c] = n; });
    const pm = periodMonths(si.period); if (pm !== null) cells.B22 = pm;
    return cells;
  }
  function unzipStored(u8) {    // 範本 xlsx 為不壓縮 zip
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), dec = new TextDecoder(), out = [];
    let e = u8.length - 22; while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
    let p = dv.getUint32(e + 16, true); const cnt = dv.getUint16(e + 10, true);
    for (let i = 0; i < cnt; i++) {
      const size = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
      if (dv.getUint16(p + 10, true) !== 0) throw new Error('範本 xlsx 不是 stored');
      const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true);
      out.push([dec.decode(u8.subarray(p + 46, p + 46 + nl)), u8.slice(start, start + size)]); p += 46 + nl + xl + cl;
    }
    return out;
  }
  function fillLossXlsx(xlsx, si) {
    const cells = lossCells(si || {}); if (!Object.keys(cells).length) return xlsx;
    const enc = new TextEncoder(), dec = new TextDecoder();
    const ents = unzipStored(xlsx).map(([n, d]) => {
      if (n === 'xl/worksheets/sheet2.xml') { let x = dec.decode(d);
        for (const [ref, v] of Object.entries(cells)) x = x.replace(new RegExp(`<c r="${ref}"( s="\\d+")?/>`), (m, s) => `<c r="${ref}"${s || ''}><v>${v}</v></c>`);
        d = enc.encode(x); }
      else if (n === 'xl/workbook.xml') d = enc.encode(dec.decode(d).replace(/<calcPr([^>]*?)\/>/, (m, a) => `<calcPr${a.replace(' fullCalcOnLoad="1"', '')} fullCalcOnLoad="1"/>`));
      return [n, d]; });
    return zipBytes(ents);
  }
  function excelObject(TPL, name, media, si) {
    const o = TPL.ole && TPL.ole[name]; if (!o) return '';
    let xlsx = b64(o.xlsx);
    if ((name === 'eml' || name === 'pml') && si) xlsx = fillLossXlsx(xlsx, si);
    const img = media.addPart(`media/obj_${name}.emf`, b64(o.emf), REL_IMAGE);
    const ole = media.addPart(`embeddings/obj_${name}.xlsx`, xlsx, REL_PACKAGE);
    return '<w:p><w:pPr><w:jc w:val="center"/></w:pPr>' + o.run.replace('{IMG}', img).replace('{OLE}', ole) + '</w:p>';
  }
  function drawing(rid, cx, cy, did, nm) {
    return `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>` +
      `<wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${did}" name="${nm} ${did}"/>` +
      '<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
      '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${did}" name="${nm} ${did}"/><pic:cNvPicPr/></pic:nvPicPr>` +
      `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
      `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
      '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>';
  }
  function photoTable(snip, photos, media, ids) {
    const tblpr = snip.match(/<w:tblPr>.*?<\/w:tblPr>/s)[0], grid = snip.match(/<w:tblGrid>.*?<\/w:tblGrid>/s)[0];
    const W = 5228;
    const ppr = '<w:pPr><w:spacing w:line="0" w:lineRule="atLeast"/><w:jc w:val="center"/><w:rPr>' + FONT +
      '<w:kern w:val="0"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:pPr>';
    const tc = inner => `<w:tc><w:tcPr><w:tcW w:w="${W}" w:type="dxa"/></w:tcPr><w:p>${ppr}${inner}</w:p></w:tc>`;
    const imgCell = it => {
      if (!it) return tc('');
      const [rid, w, h] = media.add(it.photo);
      let cy = PHOTO_H, cx = Math.floor(PHOTO_H * w / h);
      if (cx > PHOTO_MAX_W) { cx = PHOTO_MAX_W; cy = Math.floor(PHOTO_MAX_W * h / w); }
      const did = ++ids[0];
      return tc(`<w:r><w:rPr>${FONT}<w:noProof/><w:kern w:val="0"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr>${drawing(rid, cx, cy, did, '照片')}</w:r>`);
    };
    const capCell = it => tc(it ? valueRuns(it.caption, '【待補：照片說明】') : '');
    let rows = '';
    for (let i = 0; i < photos.length; i += 2) {
      const pair = [photos[i], photos[i + 1] || null];
      rows += '<w:tr><w:trPr><w:cantSplit/></w:trPr>' + pair.map(imgCell).join('') + '</w:tr>';
      rows += '<w:tr><w:trPr><w:cantSplit/></w:trPr>' + pair.map(capCell).join('') + '</w:tr>';
    }
    return `<w:tbl>${tblpr}${grid}${rows}</w:tbl>`;
  }

  // ---------------------------------------------------------- shared parts
  function bodyLines(ppr, text, hint = '【待補】') {
    const ls = linesOf(text);
    return ls.length ? ls.map(l => para(ppr, lineRuns(l))).join('') : para(ppr, run(hint, false, true));
  }
  function sectionBlock(key, data, ppr, media, ids, photoSnip) {
    const sec = (data.sections || {})[key] || {};
    let out = bodyLines(ppr, sec.text || '');
    const photos = (sec.photos || []).filter(p => p.photo);
    if (photos.length) out += photoTable(photoSnip, photos, media, ids);
    return out;
  }
  function exposureBlock(ppr, data) {
    const e = data.exposure || {};
    let out = para(ppr, textRuns('廠區四周環境：'));
    for (const s of ['北', '南', '西', '東']) out += para(ppr, textRuns(`${s}面－`) + valueRuns(e[s]));
    if (linesOf(e.extra).length) out += bodyLines(ppr, e.extra);
    out += para(ppr, textRuns('整體而言，外部曝露風險') + valueRuns((e.level || '').trim()) + textRuns('。'));
    return out;
  }
  const lossBlock = (ppr, d) => bodyLines(ppr, d.loss || '', '【待補：損失紀錄】');
  const natBlock = (ppr, d) => { const n = d.natcat || {};
    return para(ppr, textRuns('洪水：') + valueRuns(n.flood)) + para(ppr, textRuns('颱風：') + valueRuns(n.typhoon)); };
  function placeholder(text) {
    const ppr = '<w:pPr><w:jc w:val="center"/><w:rPr>' + FONT + '<w:kern w:val="0"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:pPr>';
    return para(ppr, run(text, false, true));
  }
  function planBlock(data, media, ids) {
    const p = data.plan_photo;
    if (p) {
      const [rid, w, h] = media.add(p);
      let cx = 6400000, cy = Math.floor(cx * h / w);
      if (cy > 6000000) { cy = 6000000; cx = Math.floor(cy * w / h); }
      const did = ++ids[0];
      return `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r>${drawing(rid, cx, cy, did, '配置圖')}</w:r></w:p>`;
    }
    return placeholder('【待補：廠區配置圖（各棟樓層數 / 結構代號 / 名稱、四周道路及鄰近建物）】');
  }
  function keepWithNext(snips) {
    const s = { ...snips };
    for (const k of Object.keys(s))
      if ((k.startsWith('h_') || k.startsWith('sh_')) && !s[k].includes('<w:keepNext/>') && s[k].includes('<w:pPr>'))
        s[k] = s[k].replace('<w:pPr>', '<w:pPr><w:keepNext/>');
    return s;
  }

  // ---------------------------------------------------------- 費率報告
  function buildRate(TPL, data, media) {
    const S = Object.assign({}, TPL.rate.snips), b = data.basic || {};
    const body = pprOf(S.body_p), st = pprOf(S.struct_p), ids = [9000];
    const o = [S.title, S.h_basic,
      setValue(S.f_insured, '被保險人名稱：', valueRuns(b.insured)),
      setValue(S.f_addr, '標的物地址：', valueRuns(b.address)),
      S.h_task, S.sec_cols_start,
      setValue(S.f_engineer, '查勘工程師：', valueRuns(b.engineer)),
      setValue(S.f_date, '查勘日期：', valueRuns(b.date)),
      setValue(S.f_unit, '業務單位：', valueRuns(b.unit)),
      setValue(S.f_underwriter, '核保人員：', valueRuns(b.underwriter)),
      S.sec_cols_end,
      setValue(S.f_latlng, '緯度/經度', valueRuns(b.latlng)),
      planBlock(data, media, ids),
      S.sh_struct, bodyLines(st, b.structure, '【待補：建築物結構】'), S.blank_a,
      S.sh_occ, bodyLines(st, b.occupancy, '【待補：使用性質（費率代碼）“等級”】'), S.blank_b, S.blank_c,
      para(st, textRuns('地震險建築結構等級：') + valueRuns(b.quake)), S.blank_d];
    for (const [key, h] of SECTIONS) o.push(S[h], sectionBlock(key, data, body, media, ids, S.photo_tbl));
    o.push(S.h_expo, exposureBlock(body, data), S.h_loss, lossBlock(body, data), S.h_nat, natBlock(body, data), S.end_p, S.sect_final);
    return o.join('');
  }

  // ---------------------------------------------------------- COPE
  const num = v => { v = String(v || '').trim().replace(/,/g, ''); return /^\d+$/.test(v) ? Number(v) : null; };
  const fmtMoney = v => { const n = num(v); return n !== null ? n.toLocaleString('en-US') : String(v || '').trim(); };
  function summaryTable(snip, cons, pros) {
    const first = snip.match(/<w:p(?: [^>]*)?>(?:(?!<\/w:p>).)*?<w:numPr>.*?<\/w:p>/s)[0];
    const li = pprOf(first);
    const content = (items, hint) => { const ls = linesOf(items);
      return ls.length ? ls.map(l => para(li, textRuns(l.replace(/^[•‧\-・ ]+/, '')))).join('') : para(li, run(hint, false, true)); };
    const tcs = [...snip.matchAll(/<w:tc>(.*?)<\/w:tc>/gs)];
    const newc = [[tcs[0], content(cons, '【待補：缺點】')], [tcs[1], content(pros, '【待補：優點】')]]
      .map(([m, c]) => `<w:tc>${m[1].match(/<w:tcPr>.*?<\/w:tcPr>/s)[0]}${c}</w:tc>`);
    const e0 = tcs[0].index + tcs[0][0].length, e1 = tcs[1].index + tcs[1][0].length;
    return snip.slice(0, tcs[0].index) + newc[0] + snip.slice(e0, tcs[1].index) + newc[1] + snip.slice(e1);
  }
  function siTable(snip, si) {
    let total = String(si.total || '').trim();
    if (!total) {   // 總保險金額（PD + BI）= 建築物 + 生財機械 + 貨物 + 其他 + 營業中斷；空白視為 0
      const filled = ['building', 'equipment', 'stock', 'other', 'bi'].map(k => String(si[k] || '').trim()).filter(v => v);
      if (filled.length && filled.every(v => num(v) !== null)) total = String(filled.reduce((a, v) => a + num(v), 0)); }
    const values = { '建築物及營業裝修': si.building, '營業生財及機械設備': si.equipment, '貨物': si.stock, '其他項目': si.other,
      '總保險金額': total, '營業中斷險保險金額': si.bi, '補償期間': si.period, '備註': si.remark };
    const setCell = (tc, val, money) => {
      const shown = money ? fmtMoney(val) : String(val || '').trim();
      const runs = shown ? textRuns(shown) : run('【待補】', false, true);
      const pm = tc.match(/<w:p[ >].*?<\/w:p>/s); if (!pm) return tc;
      const px = pm[0], start = px.indexOf('>') + 1;
      const np = px.slice(0, start) + pprOf(px) + runs + '</w:p>';
      return tc.replace(/<w:p[ >].*?<\/w:p>/gs, '').split('</w:tc>').join(np + '</w:tc>');
    };
    return snip.replace(/<w:tr[ >].*?<\/w:tr>/gs, tr => {
      const tcs = [...tr.matchAll(/<w:tc>.*?<\/w:tc>/gs)];
      const texts = tcs.map(t => textOf(t[0]).trim());
      const repl = {};
      texts.forEach((t, i) => { for (const [label, val] of Object.entries(values))
        if (t.startsWith(label) && i + 1 < tcs.length) repl[i + 1] = [val, !['備註', '補償期間'].includes(label)]; });
      let out = tr;
      for (const i of Object.keys(repl).map(Number).sort((a, b) => b - a)) {
        const t = tcs[i];
        out = out.slice(0, t.index) + setCell(t[0], ...repl[i]) + out.slice(t.index + t[0].length);
      }
      return out;
    });
  }
  function buildCope(TPL, data, media, external) {
    const S = Object.assign({}, TPL.cope.snips), b = data.basic || {}, c = data.cope || {};
    const body = pprOf(S.body_p), ad = pprOf(S.ad_body), ids = [9000];
    const o = [S.title, S.h_basic,
      setValue(S.f_insured, '被保險人名稱：', valueRuns(b.insured)),
      setValue(S.f_addr, '標的物地址：', valueRuns(b.address)),
      setValue(S.f_occ, '使用性質及費率檔級：', valueRuns(b.occupancy))];
    if (external) o.push(setValue(S.f_addr.replace('標的物地址：', '查勘日期：'), '查勘日期：', valueRuns(b.date)));
    else {
      o.push(setValue(S.f_naics, 'NAICS CODE：', valueRuns(b.naics)), S.h_task,
        setValuesIn(S.task_tbl, { '指派類別：': valueRuns(b.assign || ''), '查勘工程師：': valueRuns(b.engineer),
          '查勘日期：': valueRuns(b.date), '業務單位：': valueRuns(b.unit), '覆核工程師：': valueRuns(b.reviewer),
          '核保人員：': valueRuns(b.underwriter) }),
        S.h_summary, S.summary_intro, S.summary_hdr, summaryTable(S.summary_tbl, c.cons, c.pros), S.h_lpsvc,
        setValue(S.f_score_now, '現階段風險評分：', valueRuns(c.score_now)),
        setValue(S.f_factors, '需改善風險因子：', valueRuns(c.factors)),
        setValue(S.f_service, '對應之服務項目：', valueRuns(c.service)),
        setValue(S.f_score_after, '改善後風險評分：', valueRuns(c.score_after)),
        setValue(S.f_remark, '備註：', textRuns(c.lp_remark || '')), S.pagebreak);
    }
    for (const [key, h] of SECTIONS) o.push(S[h], sectionBlock(key, data, body, media, ids, TPL.rate.snips.photo_tbl));
    o.push(S.h_expo, exposureBlock(body, data), S.h_loss, lossBlock(body, data), S.h_nat, natBlock(body, data),
      S.pagebreak2, S.h_si, S.sec_main, siTable(S.si_tbl, c.si || {}),
      S.h_eml, S.eml_title, S.eml_def, excelObject(TPL, 'eml', media, c.si) || placeholder('【待補：EML 損失金額表】'),
      setValue(S.f_cause, '損失原因：', valueRuns(c.eml_cause)), setValue(S.f_desc, '敘述：', valueRuns(c.eml_desc)),
      S.blank_f, S.pml_title, S.pml_def, excelObject(TPL, 'pml', media, c.si) || placeholder('【待補：PML 損失金額表】'),
      setValue(S.f_cause2, '損失原因：', valueRuns(c.pml_cause)), setValue(S.f_desc2, '敘述：', valueRuns(c.pml_desc)));
    if (!external) o.push(S.pagebreak3, S.h_rating, excelObject(TPL, 'rating', media) || placeholder('【待補：風險評等表（可從舊報告複製 Excel 評分表貼上後修改）】'));
    o.push(S.h_plan, setValue(S.f_latlng, '緯度/經度', valueRuns(b.latlng)), planBlock(data, media, ids),
      S.sh_struct, bodyLines(ad, b.structure, '【待補：建築物結構】'), S.ad_blank,
      S.sh_occ, bodyLines(ad, b.occupancy, '【待補：使用性質（費率代碼）“等級”】'), S.ad_blank2,
      para(pprOf(S.ad_quake), textRuns('地震險建築結構等級：') + valueRuns(b.quake)));
    o.push(c.esg ? S.esg : S.end_p, S.sect_final);
    return o.join('');
  }

  // ---------------------------------------------------------- zip (store, 不壓縮)
  const CRC = (() => { const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t; })();
  function crc32(u8) { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function zipParts(entries) {  // entries: [[name, Uint8Array]] → 不壓縮 zip 的各段
    const enc = new TextEncoder(), parts = [], central = [];
    let off = 0;
    for (const [name, data] of entries) {
      const nb = enc.encode(name), crc = crc32(data);
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
      h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nb.length, true);
      parts.push(new Uint8Array(h.buffer), nb, data);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
      c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, nb.length, true);
      c.setUint32(42, off, true);
      central.push(new Uint8Array(c.buffer), nb);
      off += 30 + nb.length + data.length;
    }
    const csize = central.reduce((a, b) => a + b.length, 0);
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true);
    e.setUint32(12, csize, true); e.setUint32(16, off, true);
    return [...parts, ...central, new Uint8Array(e.buffer)];
  }
  const zip = entries => new Blob(zipParts(entries), { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  function zipBytes(entries) {
    const ps = zipParts(entries), out = new Uint8Array(ps.reduce((a, b) => a + b.length, 0)); let o = 0;
    for (const p of ps) { out.set(p, o); o += p.length; }
    return out;
  }
  const b64 = s => Uint8Array.from(atob(s), ch => ch.charCodeAt(0));

  function build(TPL, data, external = false) {
    const kind = data.type === 'cope' ? 'cope' : 'rate', T = TPL[kind], media = new Media();
    const body = kind === 'cope' ? buildCope(TPL, data, media, external) : buildRate(TPL, data, media);
    const enc = new TextEncoder(), entries = [];
    const names = Object.keys(T.files);
    // [Content_Types].xml 放第一個
    names.sort((a, b) => (a === '[Content_Types].xml' ? -1 : b === '[Content_Types].xml' ? 1 : 0));
    entries.push(['word/document.xml', enc.encode(T.head + body + T.tail)]);
    for (const n of names) {
      let bytes = b64(T.files[n]);
      if (n === 'word/_rels/document.xml.rels') {
        const add = media.rels.map(([rid, t, ty]) => `<Relationship Id="${rid}" Type="${ty || REL_IMAGE}" Target="${t}"/>`).join('');
        bytes = enc.encode(new TextDecoder().decode(bytes).replace('</Relationships>', add + '</Relationships>'));
      } else if (n === '[Content_Types].xml') {
        let ct = new TextDecoder().decode(bytes);
        if (!ct.includes('Extension="jpeg"')) ct = ct.replace('<Default ', '<Default Extension="jpeg" ContentType="image/jpeg"/><Default ');
        for (const [ext, typ] of [['emf', 'image/x-emf'], ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']])
          if (!ct.includes(`Extension="${ext}"`)) ct = ct.replace('<Default ', `<Default Extension="${ext}" ContentType="${typ}"/><Default `);
        bytes = enc.encode(ct);
      }
      entries.push([n, bytes]);
    }
    const ct = entries.findIndex(e => e[0] === '[Content_Types].xml');
    entries.unshift(entries.splice(ct, 1)[0]);
    for (const f of media.files) entries.push(f);
    return zip(entries);
  }
  return { build, SECTIONS, zip };
})();
