/* 인사기록카드 경력(발령사항) → 호봉획정 경력 줄
 * 정규 교원 복직·재획정용. 파일은 브라우저 안에서만 읽음(서버 전송 없음).
 * 근거: 공무원보수규정 제14조(승급의 제한)·제15조(승급기간의 특례)
 *  - 휴직 기간은 원칙적으로 승급기간에 넣지 않음. 다만
 *    · 공무상 질병·부상 휴직: 전 기간(제14조①1)
 *    · 병역·법정의무 휴직: 전 기간(제15조1)
 *    · 고용휴직(국제기구·연구기관 등 근무)·외국유학 휴직: 전 기간(제15조4)
 *    · 노동조합 전임 휴직: 전 기간(제15조5)
 *    · 육아휴직: 자녀 1명당 최초 1년(공무원수당규정 제11조의3⑦ 해당 시 1년 6개월), 셋째 이후 자녀는 전 기간(제15조6)
 *    · 가족돌봄휴직: 최초 90일(제15조6의2)
 *  - 직위해제·정직 등은 넣지 않음(소청·판결로 취소된 경우 등 제15조 예외는 직접 조정)
 */
(function (root) {
  'use strict';
  const H = root.Hobong;
  const RANGE = /((?:19|20)\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\s*일?\.?\s*~\s*(?:((?:19|20)\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2}))?/;
  const ymdStr = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

  /* ---------- 표 읽기 ---------- */
  async function readXlsxRows(buf) {
    const zip = await JSZip.loadAsync(buf);
    const parse = async p => (zip.file(p) ? new DOMParser().parseFromString(await zip.file(p).async('string'), 'application/xml') : null);
    const T = (el, n) => [...el.getElementsByTagNameNS('*', n)];
    const ssDoc = await parse('xl/sharedStrings.xml');
    const ss = ssDoc ? T(ssDoc, 'si').map(si => T(si, 't').map(t => t.textContent).join('')) : [];
    const sheetPath = Object.keys(zip.files).filter(p => /^xl\/worksheets\/sheet\d+\.xml$/.test(p)).sort()[0];
    if (!sheetPath) throw new Error('엑셀 시트를 찾지 못했습니다.');
    const doc = await parse(sheetPath);
    const col = ref => { let n = 0; for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
    const rows = [];
    T(doc, 'row').forEach(r => {
      const arr = [];
      T(r, 'c').forEach(c => {
        const t = c.getAttribute('t'), v = T(c, 'v')[0], is = T(c, 'is')[0];
        let val = '';
        if (t === 's') val = ss[Number(v && v.textContent)] || '';
        else if (t === 'inlineStr') val = is ? T(is, 't').map(x => x.textContent).join('') : '';
        else if (v) val = v.textContent;
        arr[col(c.getAttribute('r'))] = String(val).trim();
      });
      rows.push(arr.map(x => x || ''));
    });
    return rows;
  }
  function textRows(text) {
    return String(text || '').split(/\r?\n/).map(l => (l.includes('\t') ? l.split('\t') : l.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)).map(c => c.replace(/^"|"$/g, '').trim()));
  }

  /* 행 배열 → 발령 이벤트 */
  function toEvents(rows) {
    const ev = [];
    rows.forEach(cells => {
      const cs = cells.filter(c => c !== '');
      if (!cs.length) return;
      const ri = cs.findIndex(c => RANGE.test(c));
      if (ri < 0) return;
      const m = cs[ri].match(RANGE);
      const start = ymdStr(m[1], +m[2], +m[3]);
      const end = m[4] ? ymdStr(m[4], +m[5], +m[6]) : '';
      const rest = cs.slice(ri + 1);
      ev.push({ start, end, type: rest[0] || '', rank: rest[1] || '', dept: rest[2] || '', by: rest[3] || '' });
    });
    return ev;
  }
  const looksLikeCard = rows => {
    const flat = rows.slice(0, 5).map(r => r.join(' ')).join(' ');
    const ev = toEvents(rows);
    return ev.length >= 2 && (/임용\s*구분|발\s*령\s*청/.test(flat) || ev.some(e => /채용|전보|휴직|복직|승진|전직|면직|파견/.test(e.type)));
  };

  /* ---------- 휴직 분류 ---------- */
  function leaveRule(type) {
    const t = type.replace(/\s+/g, '');
    if (!/휴직/.test(t) || /복직/.test(t)) return null;
    if (/육아/.test(t)) {
      const ord = /셋째|넷째|다섯째|여섯째|(?:3|4|5)째/.test(t) ? 3 : /둘째|2째/.test(t) ? 2 : /첫째|1째/.test(t) ? 1 : 0;
      return { k: 'child', ord, label: '육아휴직' };
    }
    if (/공무상/.test(t)) return { k: 'full', label: '공무상 질병휴직', ref: '제14조①1' };
    if (/병역|법정의무|의무수행/.test(t)) return { k: 'full', label: '병역·법정의무 휴직', ref: '제15조1' };
    if (/고용/.test(t)) return { k: 'full', label: '고용휴직', ref: '제15조4' };
    if (/유학/.test(t)) return { k: 'full', label: '유학휴직', ref: '제15조4(외국유학)', check: '외국유학인지 확인' };
    if (/노조|노동조합|전임/.test(t)) return { k: 'full', label: '노조전임 휴직', ref: '제15조5' };
    if (/가족돌봄|가사휴직|간병|돌봄/.test(t)) return { k: 'days90', label: '가족돌봄휴직', ref: '제15조6의2' };
    return { k: 'none', label: (t.match(/[가-힣]*휴직/) || ['휴직'])[0], ref: '제14조①1' };
  }

  const shortDept = d => {
    const p = String(d || '').split(/\s+/).filter(Boolean);
    const last = p[p.length - 1] || '';
    return last.replace(/(초등학교|중학교|고등학교)$/, m => ({ 초등학교: '초', 중학교: '중', 고등학교: '고' }[m]));
  };

  /* 이벤트 → 경력 줄
   * opts = { until: 'YYYY-MM-DD'(획정일), half: { 1: bool, 2: bool } — 자녀별 1년 6개월 특례(공무원수당규정 제11조의3⑦) } */
  function build(events, opts) {
    const until = H.D(opts.until);
    if (!until) throw new Error('호봉획정일(복직일)을 먼저 입력하세요. 그 전날까지의 경력을 계산합니다.');
    const last = H.addDays(until, -1);
    const warn = [];
    const ev = events.map(e => ({ ...e, s: H.D(e.start), e: e.end ? H.D(e.end) : null })).filter(e => e.s).sort((a, b) => a.s - b.s);

    // 1) 재직 구간: 신규·특별채용·공채·재임용 ~ 면직·퇴직 전날
    // 0) 임용 전 경력(엑셀에 행을 추가해 넣은 기간제·강사·군 경력 등): 따로 경력 줄로
    const isPre = e => /임용\s*전|임용이전|전\s*경력|과거\s*경력|경력\s*추가/.test(e.type);
    const preRows = [];
    ev.filter(isPre).forEach(e => {
      if (!e.e) { warn.push(`${H.kdate(e.s)} ${e.type}: 종료일이 없어 넣지 않았습니다. 까지 날짜를 넣어 다시 불러오세요.`); return; }
      const text = [e.type, e.rank, e.dept, e.by].join(' ');
      const kind = root.Ocr && root.Ocr.classify ? root.Ocr.classify(text) : (/군|병장|복무/.test(text) ? 'military' : 'teacher');
      const where = shortDept(e.dept);
      preRows.push({ s: e.s, e: e.e, kind, content: [e.rank || e.type, where ? `(${where})` : ''].filter(Boolean).join(' '), note: '임용 전 경력 — 경력 구분·환산율 확인' });
    });
    const hires = ev.filter(e => !isPre(e) && /신규|채용|공채|특채|재임용|임용/.test(e.type) && !/전직|승진|겸임|직무대리/.test(e.type));
    const quits = ev.filter(e => /면직|퇴직|해임|파면|당연퇴직/.test(e.type));
    if (!hires.length) { warn.push('신규채용(공채·특채) 기록을 찾지 못해 가장 이른 발령일부터 재직으로 봤습니다.'); const f = ev.find(e => !isPre(e)); if (f) hires.push(f); }
    const spans = [];
    hires.forEach(h => {
      if (spans.some(sp => h.s >= sp.s && h.s <= sp.e)) return;
      const q = quits.find(x => x.s > h.s);
      const e = q ? H.addDays(q.s, -1) : last;
      spans.push({ s: h.s, e: e > last ? last : e });
      if (q) warn.push(`${H.kdate(q.s)} ${q.type} → 그 전날까지 재직으로 보고, 다음 임용 전까지는 경력에서 뺐습니다.`);
    });
    if (spans.length && spans[0].s > until) throw new Error('신규채용일이 호봉획정일보다 늦습니다. 획정일을 확인하세요.');

    // 2) 휴직·직위해제·정직 구간 (획정일 이후에 시작하는 발령은 제외)
    const offs = [];
    const strip = t => t.replace(/^\d+호[:：]?/, '');
    ev.forEach(e => {
      if (e.s > last || isPre(e)) return;
      let rule = /직위해제|정직/.test(e.type) ? { k: 'none', label: strip(e.type), ref: '제14조①1' } : leaveRule(e.type);
      let lbl = strip(e.type);
      // "휴직연장"처럼 사유가 없는 연장 발령은 바로 앞 휴직의 사유를 이어받음
      if (rule && /연장/.test(e.type) && !/육아|질병|병역|고용|유학|노조|전임|돌봄|동반|연수/.test(e.type)) {
        const prev = offs[offs.length - 1];
        if (prev && H.diffDays(prev.e, e.s) <= 1) { rule = prev.rule; lbl = `${prev.baseLbl} 연장`; }
        else warn.push(`${H.kdate(e.s)} ${e.type}: 이어지는 앞 휴직을 찾지 못해 불산입으로 두었습니다. 휴직 사유를 확인하세요.`);
      }
      if (!rule) return;
      let end = e.e;
      if (!end) {   // 종료일 없는 휴직: 다음 복직 발령 전날, 없으면 획정일 전날
        const back = ev.find(x => x.s > e.s && /복직|복귀/.test(x.type));
        end = back ? H.addDays(back.s, -1) : last;
        if (!back) warn.push(`${H.kdate(e.s)}부터 ${rule.label} 중(종료일 없음) → 획정일 전날(${H.kdate(last)})까지로 계산했습니다.`);
      }
      if (end > last) end = last;
      if (end >= e.s) offs.push({ s: e.s, e: end, rule, type: e.type, lbl, baseLbl: lbl.replace(/\s*연장$/, ''), dept: e.dept });
    });

    // 3) 산입 한도 — 이어진 같은 사유 휴직(원 휴직 + 연장)은 한 덩어리로 보고 역(曆)으로 자름
    // 1년 6개월 특례(2025. 1. 1. 시행, 공무원수당 등에 관한 규정 제11조의3⑦): 같은 자녀에 대해 부모 모두 3개월 이상 육아휴직,
    // 한부모, 중증 장애 자녀. 자녀별로 적용하고, 13~18개월째 중 2025. 1. 1. 전의 기간은 종전 규정(불산입)에 따름
    const SPECIAL_FROM = H.D('2025-01-01');
    const CARE_FROM = H.D('2026-01-01');
    let careUsed = 0;   // 가족돌봄휴직 누적 사용 일수   // 가족돌봄휴직 최초 90일 산입(제15조6의2) 시행일
    const half = Object.assign({}, opts.half || {});
    if (opts.childOneHalf) { half[1] = half[2] = half['?'] = true; }
    const autoHalf = new Set();
    const used = {};
    const pieces = [];
    const blocks = [];
    offs.forEach(o => {
      const b = blocks[blocks.length - 1];
      const same = b && b.rule.k === o.rule.k && (b.rule.ord || 0) === (o.rule.ord || 0) && b.rule.label === o.rule.label && H.diffDays(b.e, o.s) === 1;
      if (same) { b.e = o.e; b.items.push(o); } else blocks.push({ s: o.s, e: o.e, rule: o.rule, items: [o] });
    });
    const cutAfter = (s, remD) => H.addDays(H.addDays(H.addMonths(s, Math.floor(remD / 30)), remD % 30), -1);
    const emit = (blk, cutEnd, inNote, outNote) => blk.items.forEach(o => {
      if (cutEnd === null || o.e <= cutEnd) pieces.push({ s: o.s, e: o.e, kind: 'leave', content: o.lbl, note: inNote });
      else if (cutEnd < o.s) pieces.push({ s: o.s, e: o.e, kind: 'leave0', content: o.lbl, note: outNote });
      else {
        pieces.push({ s: o.s, e: cutEnd, kind: 'leave', content: o.lbl, note: inNote });
        pieces.push({ s: H.addDays(cutEnd, 1), e: o.e, kind: 'leave0', content: o.lbl, note: outNote });
      }
    });
    // 여러 구간으로 나눠 표시: ranges = [{ s, e, kind, note }]
    const emitRanges = (blk, ranges) => blk.items.forEach(o => ranges.forEach(rg => {
      const s0 = o.s > rg.s ? o.s : rg.s, e0 = o.e < rg.e ? o.e : rg.e;
      if (e0 >= s0) pieces.push({ s: s0, e: e0, kind: rg.kind, content: o.lbl, note: rg.note });
    }));
    // 파일 글자에서 특례 자동 인식(예: "육아휴직(둘째)(3개월이상)", 한부모, 장애)
    blocks.forEach(blk => { if (blk.rule.k === 'child' && blk.items.some(o => /3\s*개월\s*이상|한부모|중증|장애/.test(o.type))) autoHalf.add(blk.rule.ord || '?'); });
    autoHalf.forEach(k => { if (!half[k]) { half[k] = true; warn.push(`${k === '?' ? '자녀 순서 미상' : ['', '첫째', '둘째'][k] || k + '째'} 육아휴직에 "3개월 이상" 등 특례 표시가 있어 1년 6개월 산입 특례를 적용했습니다.`); } });
    blocks.forEach(blk => {
      const r = blk.rule, d = H.toD(H.ymd(blk.s, blk.e));
      if (r.k === 'child') {
        const key = r.ord || '?';
        const name = r.ord ? (['', '첫째', '둘째'][r.ord] || '셋째 이후') : '자녀 미상';
        if (!r.ord) warn.push(`${H.kdate(blk.s)} 육아휴직의 자녀 순서를 알 수 없어 한 자녀로 보고 계산했습니다. 확인하세요.`);
        if (r.ord >= 3) return emit(blk, null, '셋째 이후 자녀: 전 기간 산입(제15조6)', '');
        const u0 = used[key] || 0;
        used[key] = u0 + d;
        const ranges = [];
        // ① 최초 1년(360일 단위)
        const rem1 = Math.max(0, 360 - u0);
        let cur = blk.s;
        if (rem1 > 0) {
          const c1 = cutAfter(blk.s, rem1);
          const e1 = c1 < blk.e ? c1 : blk.e;
          ranges.push({ s: cur, e: e1, kind: 'leave', note: `${name} 자녀 최초 1년 이내 산입(제15조6)${c1 < blk.e ? ` — ${H.kdate(c1)}까지` : ''}` });
          cur = H.addDays(e1, 1);
        }
        if (cur > blk.e) return emitRanges(blk, ranges);
        // ② 13~18개월째: 특례 해당 시 2025. 1. 1. 이후 기간만 산입
        if (half[key]) {
          const startOfWindow = cur;
          const winLeft = Math.max(0, 540 - Math.max(u0, 360));   // 13~18개월째 남은 창(360일 단위)
          if (winLeft > 0) {
            const c2 = cutAfter(startOfWindow, winLeft);
            const e2 = c2 < blk.e ? c2 : blk.e;
            if (startOfWindow < SPECIAL_FROM) {
              const pre = H.addDays(SPECIAL_FROM, -1) < e2 ? H.addDays(SPECIAL_FROM, -1) : e2;
              ranges.push({ s: startOfWindow, e: pre, kind: 'leave0', note: `${name} 자녀 13~18개월째이나 2025. 1. 1. 전 기간 → 종전 규정(1년)으로 불산입` });
              if (e2 >= SPECIAL_FROM) ranges.push({ s: SPECIAL_FROM, e: e2, kind: 'leave', note: `${name} 자녀 1년 6개월 특례 산입(제15조6 단서, 수당규정 제11조의3⑦)` });
            } else ranges.push({ s: startOfWindow, e: e2, kind: 'leave', note: `${name} 자녀 1년 6개월 특례 산입(제15조6 단서, 수당규정 제11조의3⑦)${c2 < blk.e ? ` — ${H.kdate(c2)}까지` : ''}` });
            cur = H.addDays(e2, 1);
          }
        }
        if (cur <= blk.e) ranges.push({ s: cur, e: blk.e, kind: 'leave0', note: `${name} 자녀 육아휴직 산입 한도(${half[key] ? '1년 6개월' : '1년'}) 초과분 불산입(제15조6)` });
        return emitRanges(blk, ranges);
      }
      if (r.k === 'full') return emit(blk, null, `전 기간 산입(${r.ref})${r.check ? ' — ' + r.check : ''}`, '');
      if (r.k === 'days90') {   // 가족돌봄휴직(교육공무원법 제44조①9): 재직기간 중 사용한 최초 90일(실제 일수, 여러 번 나눠 쓴 기간 합산)
        // 부칙(대통령령 제36013호) 제3조: 2026. 1. 1. 전 사용분은 90일에 차감만 하고 산입하지 않음(인사혁신처예규 사례와 같음)
        const total = H.diffDays(blk.s, blk.e) + 1, left = Math.max(0, 90 - careUsed);
        careUsed += total;
        const ranges = [], preEnd = H.addDays(CARE_FROM, -1);
        const inEnd = left > 0 ? (left >= total ? blk.e : H.addDays(blk.s, left - 1)) : null;
        if (inEnd) {
          if (blk.s < CARE_FROM) ranges.push({ s: blk.s, e: inEnd < preEnd ? inEnd : preEnd, kind: 'leave0', note: '2026. 1. 1. 전 사용분 — 90일에서 차감, 불산입(부칙 제3조)' });
          if (inEnd >= CARE_FROM) { const s1 = blk.s > CARE_FROM ? blk.s : CARE_FROM; ranges.push({ s: s1, e: inEnd, kind: 'leave', note: `최초 90일 이내 산입(제15조6의2) — 누적 ${Math.min(90, careUsed)}일째, ${H.kdate(inEnd)}까지` }); }
        }
        const outS = inEnd ? H.addDays(inEnd, 1) : blk.s;
        if (outS <= blk.e) ranges.push({ s: outS, e: blk.e, kind: 'leave0', note: '재직 중 최초 90일 초과분 불산입(제15조6의2)' });
        return emitRanges(blk, ranges);
      }
      return emit(blk, H.addDays(blk.s, -1), '', `승급기간 불산입(${r.ref}) — 공무상·취소 등 예외는 직접 조정`);
    });

    // 4) 재직 구간에서 휴직 구간을 뺀 나머지 = 교원 경력(100%)
    const out = [];
    const deptsIn = (s, e) => {
      const names = [];
      ev.filter(x => x.s <= e && (x.e ? x.e >= s : x.s >= s) && /학교|교육청|교육지원청|연수원|연구원|유치원/.test(x.dept) && !/휴직|복직|전출|전입|복귀/.test(x.type) && !isPre(x))
        .forEach(x => { const n = shortDept(x.dept); if (n && !names.includes(n)) names.push(n); });
      if (names.some(n => /(초|중|고|학교|유치원)$/.test(n))) for (let i = names.length - 1; i >= 0; i--) if (/교육청|교육지원청$/.test(names[i])) names.splice(i, 1);
      if (!names.length) {
        const prev = ev.filter(x => x.s <= e && /학교|교육청|교육지원청|연수원|연구원|유치원/.test(x.dept) && !/전출|전입/.test(x.type)).pop();
        if (prev) names.push(shortDept(prev.dept));
      }
      return names.length > 3 ? `${names.slice(0, 3).join(', ')} 외 ${names.length - 3}` : names.join(', ');
    };
    const rank = (ev.slice().reverse().find(e => /교사|교감|교장|장학|연구/.test(e.rank)) || {}).rank || '교원';
    const rankShort = rank.replace(/\(.*\)$/, '');
    spans.forEach(sp => {
      const inside = pieces.filter(p => p.e >= sp.s && p.s <= sp.e).sort((a, b) => a.s - b.s);
      let cur = sp.s;
      inside.forEach(p => {
        if (p.s > cur) out.push({ s: cur, e: H.addDays(p.s, -1), kind: 'teacher', content: `${rankShort} (${deptsIn(cur, H.addDays(p.s, -1))})`, note: '인사기록카드' });
        out.push({ ...p, s: p.s < sp.s ? sp.s : p.s, e: p.e > sp.e ? sp.e : p.e });
        cur = H.addDays(p.e, 1);
      });
      if (cur <= sp.e) out.push({ s: cur, e: sp.e, kind: 'teacher', content: `${rankShort} (${deptsIn(cur, sp.e)})`, note: '인사기록카드' });
    });
    preRows.forEach(p => { if (p.s <= last) out.push({ ...p, e: p.e > last ? last : p.e }); });
    out.sort((a, b) => a.s - b.s);
    const rows = out.filter(r => r.e >= r.s).map(r => ({ start: H.iso(r.s), end: H.iso(r.e), content: r.content, kind: r.kind, rate: '', weekly: '', totalHours: '', mismatch: false, note: r.note }));
    return { rows, warn, spans, half };
  }

  async function fromFile(file, opts) {
    let rows;
    if (/\.xlsx$/i.test(file.name)) rows = await readXlsxRows(await file.arrayBuffer());
    else if (/\.(csv|txt)$/i.test(file.name)) rows = textRows(await file.text());
    else if (/\.xls$/i.test(file.name)) throw new Error('예전 엑셀 형식(.xls)은 읽을 수 없습니다. 엑셀에서 "다른 이름으로 저장 → .xlsx"로 바꾸거나, 표를 복사해 붙여 넣으세요.');
    else throw new Error('.xlsx 또는 .csv 파일을 올려 주세요.');
    const events = toEvents(rows);
    if (!events.length) throw new Error('기간(예: 2016.03.01 ~ 2019.02.28)이 있는 발령 행을 찾지 못했습니다. 인사기록카드 경력(발령사항) 파일인지 확인하세요.');
    return { events, ...build(events, opts) };
  }
  function fromText(text, opts) {
    const rows = textRows(text);
    if (!looksLikeCard(rows)) return null;
    const events = toEvents(rows);
    return { events, ...build(events, opts) };
  }

  root.HobongCard = { fromFile, fromText, toEvents, build, leaveRule, looksLikeCard, textRows };
})(typeof self !== 'undefined' ? self : this);
