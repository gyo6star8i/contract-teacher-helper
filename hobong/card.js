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
    if (/가족돌봄|간병|돌봄/.test(t)) return { k: 'days90', label: '가족돌봄휴직', ref: '제15조6의2' };
    return { k: 'none', label: (t.match(/[가-힣]*휴직/) || ['휴직'])[0], ref: '제14조①1' };
  }

  const shortDept = d => {
    const p = String(d || '').split(/\s+/).filter(Boolean);
    const last = p[p.length - 1] || '';
    return last.replace(/(초등학교|중학교|고등학교)$/, m => ({ 초등학교: '초', 중학교: '중', 고등학교: '고' }[m]));
  };

  /* 이벤트 → 경력 줄
   * opts = { until: 'YYYY-MM-DD'(획정일), childOneHalf: bool } */
  function build(events, opts) {
    const until = H.D(opts.until);
    if (!until) throw new Error('호봉획정일(복직일)을 먼저 입력하세요. 그 전날까지의 경력을 계산합니다.');
    const last = H.addDays(until, -1);
    const warn = [];
    const ev = events.map(e => ({ ...e, s: H.D(e.start), e: e.end ? H.D(e.end) : null })).filter(e => e.s).sort((a, b) => a.s - b.s);

    // 1) 재직 구간: 신규·특별채용·재임용 ~ 면직·퇴직 전날
    const hires = ev.filter(e => /신규|특별채용|채용|재임용|임용/.test(e.type) && !/전직|승진|겸임|직무대리/.test(e.type));
    const quits = ev.filter(e => /면직|퇴직|해임|파면|당연퇴직/.test(e.type));
    if (!hires.length) { warn.push('신규채용 기록을 찾지 못해 가장 이른 발령일부터 재직으로 봤습니다.'); hires.push(ev[0]); }
    const spans = [];
    hires.forEach(h => {
      if (spans.some(sp => h.s >= sp.s && h.s <= sp.e)) return;
      const q = quits.find(x => x.s > h.s);
      const e = q ? H.addDays(q.s, -1) : last;
      spans.push({ s: h.s, e: e > last ? last : e });
      if (q) warn.push(`${H.kdate(q.s)} ${q.type} → 그 전날까지 재직으로 보고, 다음 임용 전까지는 경력에서 뺐습니다.`);
    });
    if (spans.length && spans[0].s > until) throw new Error('신규채용일이 호봉획정일보다 늦습니다. 획정일을 확인하세요.');

    // 2) 휴직·직위해제·정직 구간
    const offs = [];
    ev.forEach((e, i) => {
      const lr = leaveRule(e.type);
      const susp = /직위해제|정직/.test(e.type) ? { k: 'none', label: e.type.replace(/^\d+호[:：]?/, ''), ref: '제14조①1' } : null;
      const rule = lr || susp;
      if (!rule) return;
      let end = e.e;
      if (!end) {   // 종료일 없는 휴직: 다음 복직 발령 전날, 없으면 획정일 전날
        const back = ev.find(x => x.s > e.s && /복직|복귀/.test(x.type));
        end = back ? H.addDays(back.s, -1) : last;
        if (!back) warn.push(`${H.kdate(e.s)}부터 ${rule.label} 중(종료일 없음) → 획정일 전날(${H.kdate(last)})까지로 계산했습니다.`);
      }
      if (end > last) end = last;
      if (end >= e.s) offs.push({ s: e.s, e: end, rule, type: e.type, dept: e.dept });
    });

    // 3) 육아휴직 자녀별 산입 한도
    const cap = (opts.childOneHalf ? 540 : 360);
    const used = {};
    const pieces = [];
    offs.forEach(o => {
      const p = H.ymd(o.s, o.e), d = H.toD(p);
      const lbl = o.type.replace(/^\d+호[:：]?/, '');
      if (o.rule.k === 'child') {
        const key = o.rule.ord || '?';
        if (!o.rule.ord) warn.push(`${H.kdate(o.s)} 육아휴직의 자녀 순서를 알 수 없어 한 자녀로 보고 계산했습니다. 확인하세요.`);
        if (o.rule.ord >= 3) { pieces.push({ s: o.s, e: o.e, kind: 'leave', content: lbl, note: '셋째 이후 자녀: 전 기간 산입(제15조6)' }); return; }
        const rem = Math.max(0, cap - (used[key] || 0));
        if (d <= rem) { used[key] = (used[key] || 0) + d; pieces.push({ s: o.s, e: o.e, kind: 'leave', content: lbl, note: `자녀별 최초 ${opts.childOneHalf ? '1년 6개월' : '1년'} 이내 산입(제15조6)` }); }
        else {
          if (rem > 0) {
            const cutEnd = H.addDays(H.addDays(H.addMonths(o.s, Math.floor(rem / 30)), rem % 30), -1);
            pieces.push({ s: o.s, e: cutEnd, kind: 'leave', content: lbl, note: `자녀별 최초 ${opts.childOneHalf ? '1년 6개월' : '1년'}까지 산입(제15조6)` });
            pieces.push({ s: H.addDays(cutEnd, 1), e: o.e, kind: 'leave0', content: lbl, note: '자녀별 산입 한도 초과분 불산입' });
          } else pieces.push({ s: o.s, e: o.e, kind: 'leave0', content: lbl, note: '같은 자녀 육아휴직 산입 한도(1년) 이미 사용 → 불산입' });
          used[key] = cap;
        }
      } else if (o.rule.k === 'full') pieces.push({ s: o.s, e: o.e, kind: 'leave', content: lbl, note: `전 기간 산입(${o.rule.ref})${o.rule.check ? ' — ' + o.rule.check : ''}` });
      else if (o.rule.k === 'days90') {
        if (d <= 90) pieces.push({ s: o.s, e: o.e, kind: 'leave', content: lbl, note: '최초 90일 산입(제15조6의2)' });
        else {
          const cutEnd = H.addDays(H.addMonths(o.s, 3), -1);
          pieces.push({ s: o.s, e: cutEnd, kind: 'leave', content: lbl, note: '최초 90일 산입(제15조6의2)' });
          pieces.push({ s: H.addDays(cutEnd, 1), e: o.e, kind: 'leave0', content: lbl, note: '90일 초과분 불산입' });
        }
      } else pieces.push({ s: o.s, e: o.e, kind: 'leave0', content: lbl, note: `승급기간 불산입(${o.rule.ref}) — 공무상·취소 등 예외는 직접 조정` });
    });

    // 4) 재직 구간에서 휴직 구간을 뺀 나머지 = 교원 경력(100%)
    const out = [];
    const deptsIn = (s, e) => {
      const names = [];
      ev.filter(x => x.s <= e && (x.e ? x.e >= s : x.s >= s) && /학교|교육청|교육지원청|연수원|연구원|유치원/.test(x.dept) && !/휴직|복직|전출|전입|복귀/.test(x.type))
        .forEach(x => { const n = shortDept(x.dept); if (n && !names.includes(n)) names.push(n); });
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
    const rows = out.filter(r => r.e >= r.s).map(r => ({ start: H.iso(r.s), end: H.iso(r.e), content: r.content, kind: r.kind, rate: '', weekly: '', totalHours: '', mismatch: false, note: r.note }));
    return { rows, warn, spans };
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
