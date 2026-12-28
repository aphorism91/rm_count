/* 엑셀로 받기 (2026-12-17): 관리자가 고른 그달 원자재집계 엑셀(.xlsx)에 앱 입력값을 채워 새 파일로 만든다.
 * PC의 apply_count.py 와 같은 규칙:
 *  - 장소 칸은 4행 머리글(야적장·태흥…)로 찾는다. 오른쪽 둘째 칸 머리글이 TAG NO. 면 거기에 구역 번호를 쉼표로 이어 넣는다.
 *  - 행 번호로 찾되, 그 행의 규격·길이가 다르면 같은 규격·길이 행을 다시 찾는다.
 *  - 수량 칸에 입력식 그대로 (여러 건이면 =400*7+334+120). 칠은 하지 않는다 (사용자 요청 2026-12-17).
 *  - 구역이 여러 개라 길면 TAG NO. 칸 너비를 가장 긴 것에 맞춰 넓힌다. 이미 넓으면 그대로 (2026-12-28).
 *  - TAG NO. 칸은 글자 서식(@)으로 바꾼다. 칸을 열었다 닫거나 손으로 12-1 을 넣어도 숫자·날짜로 바뀌지 않게 (2026-12-28).
 *  - 맨 뒤에 '모바일입력내역'(전체 기록), '추가품목(모바일)'(목록에 없던 품목) 시트를 붙인다.
 * 엑셀 파일(zip) 안에서 바꾸는 칸의 글자만 고치고 나머지(서식·수식·그림·다른 시트)는 그대로 둔다. 바깥 라이브러리 없이 브라우저 기능만 쓴다.
 * 파일은 이 폰·PC 안에서만 만들어지고 어디에도 보내지 않는다. */
(function () {
  "use strict";
  /* ---------- zip 읽기·쓰기 ---------- */
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0 } return t })();
  const crc32 = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0 };
  async function pipe(bytes, stream) { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer()) }
  const canZip = () => typeof DecompressionStream === "function" && typeof CompressionStream === "function";

  function readZip(buf) {
    const u8 = new Uint8Array(buf), dv = new DataView(buf);
    let eo = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eo = i; break }
    if (eo < 0) throw new Error("zip");
    const n = dv.getUint16(eo + 10, true); let p = dv.getUint32(eo + 16, true);
    const dec = new TextDecoder(), out = [];
    for (let k = 0; k < n; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("zip");
      const flag = dv.getUint16(p + 8, true), method = dv.getUint16(p + 10, true), time = dv.getUint16(p + 12, true), date = dv.getUint16(p + 14, true);
      const crc = dv.getUint32(p + 16, true), csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
      const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nl));
      const ds = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
      out.push({ name, flag, method, time, date, crc, csize, usize, raw: u8.subarray(ds, ds + csize) });
      p += 46 + nl + xl + cl;
    }
    return out;
  }
  async function entryText(e) {
    const b = e.method === 0 ? e.raw : e.method === 8 ? await pipe(e.raw, new DecompressionStream("deflate-raw")) : null;
    if (!b) throw new Error("zip");
    return new TextDecoder().decode(b);
  }
  async function setText(e, text) {
    const b = new TextEncoder().encode(text);
    e.raw = await pipe(b, new CompressionStream("deflate-raw"));
    e.method = 8; e.crc = crc32(b); e.usize = b.length; e.csize = e.raw.length;
  }
  function writeZip(entries) {
    const enc = new TextEncoder(), parts = [], cent = [];
    let off = 0;
    for (const e of entries) {
      const nm = enc.encode(e.name), flag = (e.flag & ~8) | 0x800;
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, flag, true); h.setUint16(8, e.method, true);
      h.setUint16(10, e.time, true); h.setUint16(12, e.date, true); h.setUint32(14, e.crc, true); h.setUint32(18, e.csize, true);
      h.setUint32(22, e.usize, true); h.setUint16(26, nm.length, true); h.setUint16(28, 0, true);
      parts.push(new Uint8Array(h.buffer), nm, e.raw);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, flag, true); c.setUint16(10, e.method, true);
      c.setUint16(12, e.time, true); c.setUint16(14, e.date, true); c.setUint32(16, e.crc, true); c.setUint32(20, e.csize, true); c.setUint32(24, e.usize, true);
      c.setUint16(28, nm.length, true); c.setUint32(42, off, true);
      cent.push(new Uint8Array(c.buffer), nm);
      off += 30 + nm.length + e.raw.length;
    }
    const csz = cent.reduce((s, x) => s + x.length, 0), end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
    end.setUint32(12, csz, true); end.setUint32(16, off, true);
    return new Blob([...parts, ...cent, new Uint8Array(end.buffer)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  }

  /* ---------- 엑셀 글자 ---------- */
  const unx = s => s.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-f]+);/gi, (m, k) => ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" }[k.toLowerCase()] ?? String.fromCodePoint(k[1].toLowerCase() === "x" ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10))));
  const xe = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
  const textOf = x => [...x.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(m => unx(m[1])).join("");
  const norm = v => String(v ?? "").replace(/\s+/g, " ").trim();
  const headKey = v => norm(v).replace(/[\s.]/g, "").toUpperCase();
  const colNum = s => [...s].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
  const colName = n => { let s = ""; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = (n - 1 - m) / 26 } return s };
  const ROW_RE = /<row\b[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g;
  const CELL_RE = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  const attr = (a, k) => { const m = a.match(new RegExp(`\\b${k}="([^"]*)"`)); return m ? m[1] : null };
  function cellValue(a, body, sst) {
    if (!body) return null;
    const t = attr(a, "t"), v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
    if (t === "s") return v == null ? null : sst[Number(v)] ?? null;
    if (t === "inlineStr") return textOf(body);
    if (t === "str" || t === "e" || t === "b") return v == null ? null : unx(v);
    return v == null ? null : Number(v);
  }
  function readRows(xml, sst, wantRow) {  // {행: {열번호: {a, body, v}}}
    const rows = {};
    for (const m of xml.matchAll(ROW_RE)) {
      const r = Number(attr(m[0].slice(0, m[0].indexOf(">")), "r"));
      if (wantRow && !wantRow(r)) continue;
      const cells = {};
      for (const c of m[0].matchAll(CELL_RE)) {
        const ref = attr(c[1], "r"); if (!ref) continue;
        cells[colNum(ref.replace(/\d+/, ""))] = { a: c[1], body: c[2] || "", v: cellValue(c[1], c[2], sst) };
      }
      rows[r] = cells;
    }
    return rows;
  }
  function editRow(rowXml, r, edits) {  // edits: {열번호: 새 <c> 만드는 함수(옛 속성)}
    const open = rowXml.match(/^<row\b[^>]*?(\/?)>/);
    let inner = open[1] ? "" : rowXml.slice(open[0].length, -"</row>".length);
    const head = open[1] ? open[0].replace(/\/>$/, ">") : open[0];
    const cells = [...inner.matchAll(CELL_RE)].map(c => ({ col: colNum(attr(c[1], "r").replace(/\d+/, "")), xml: c[0], a: c[1] }));
    for (const [col, make] of Object.entries(edits)) {
      const i = cells.findIndex(c => c.col === Number(col));
      const old = i >= 0 ? cells[i].a : "";
      const x = make(colName(Number(col)) + r, attr(old, "s"));
      if (i >= 0) cells[i].xml = x; else cells.push({ col: Number(col), xml: x });
    }
    cells.sort((p, q) => p.col - q.col);
    // 셀 사이에 다른 것이 없다는 전제 (엑셀 행 안에는 <c> 만 있다). 혹시 다른 요소가 있으면 원래 행을 지키고 실패로 알린다
    const rest = inner.replace(CELL_RE, "").trim();
    if (rest) throw new Error("row");
    return head + cells.map(c => c.xml).join("") + "</row>";
  }
  /* 칸 너비를 need({열번호: 최소 너비})만큼 넓힌다. 줄이지는 않는다. 여러 열을 묶은 <col min max> 는 그 열만 떼어 낸다 */
  function widenCols(xml, need) {
    const cols = Object.keys(need).map(Number).sort((a, b) => a - b); if (!cols.length) return xml;
    const m = xml.match(/<cols>([\s\S]*?)<\/cols>/), fmtPr = (xml.match(/<sheetFormatPr\b[^>]*>/) || [""])[0];
    const base = Number(attr(fmtPr, "defaultColWidth")) || 8.89;
    const list = m ? [...m[1].matchAll(/<col\b([^>]*?)\/?>/g)].map(x => ({ min: Number(attr(x[1], "min")), max: Number(attr(x[1], "max")), a: x[1] })) : [];
    for (const c of cols) {
      const i = list.findIndex(x => x.min <= c && c <= x.max), o = i >= 0 ? list[i] : null;
      if ((o ? Number(attr(o.a, "width")) || base : base) >= need[c]) continue;
      const a = (o ? o.a : "").replace(/\s(?:width|customWidth|bestFit)="[^"]*"/g, "") + ` width="${need[c]}" customWidth="1"`;
      const parts = [{ min: c, max: c, a }];
      if (o && o.min < c) parts.unshift({ min: o.min, max: c - 1, a: o.a });
      if (o && o.max > c) parts.push({ min: c + 1, max: o.max, a: o.a });
      if (o) list.splice(i, 1, ...parts); else list.push(...parts);
    }
    list.sort((p, q) => p.min - q.min);
    const out = `<cols>${list.map(x => `<col min="${x.min}" max="${x.max}"${x.a.replace(/\s(?:min|max)="[^"]*"/g, "")}/>`).join("")}</cols>`;
    return m ? xml.replace(m[0], () => out) : xml.replace(/<sheetData\b/, () => out + "<sheetData");
  }
  const sheetXml = (rows, widths) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols><sheetData>${rows.map((row, ri) => `<row r="${ri + 1}">${row.map((v, ci) => {
    const ref = colName(ci + 1) + (ri + 1);
    if (v === null || v === undefined || v === "") return "";
    return typeof v === "number" && isFinite(v) ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xe(v)}</t></is></c>`;
  }).join("")}</row>`).join("")}</sheetData></worksheet>`;

  const evalExpr = expr => String(expr).replace(/×/g, "*").split("+").reduce((s, t) => s + t.split("*").reduce((p, f) => p * Number(f), 1), 0);

  /* opts: {sheet:"음성1공장", entries:[...그달 전체(삭제 포함)], locName(key)} → {blob, report} */
  async function fill(buf, opts) {
    if (!canZip()) throw new Error("browser");
    const zip = readZip(buf), get = n => zip.find(e => e.name === n);
    const ct = get("[Content_Types].xml"), wbE = get("xl/workbook.xml"), relE = get("xl/_rels/workbook.xml.rels");
    if (!ct || !wbE || !relE) throw new Error("xlsx");
    let wbx = await entryText(wbE), rels = await entryText(relE), ctx = await entryText(ct);
    const sheets = [...wbx.matchAll(/<sheet\b[^>]*\/>/g)].map(m => ({ name: unx(attr(m[0], "name") || ""), rid: attr(m[0], "r:id") }));
    const sh = sheets.find(s => norm(s.name) === norm(opts.sheet));
    if (!sh) { const e = new Error("sheet"); e.sheets = sheets.map(s => s.name); throw e }
    const relOf = id => { const m = rels.match(new RegExp(`<Relationship\\b[^>]*\\bId="${id}"[^>]*>`)); return m ? attr(m[0], "Target") : null };
    const tgt = relOf(sh.rid); if (!tgt) throw new Error("xlsx");
    const path = tgt.startsWith("/") ? tgt.slice(1) : "xl/" + tgt.replace(/^\.\//, "");
    const shE = get(path); if (!shE) throw new Error("xlsx");
    const sstE = get("xl/sharedStrings.xml");
    const sst = sstE ? [...(await entryText(sstE)).matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => textOf(m[1])) : [];
    let xml = await entryText(shE);

    const rows = readRows(xml, sst);
    const rowNums = Object.keys(rows).map(Number);
    const maxCol = Math.max(...rowNums.map(r => Math.max(0, ...Object.keys(rows[r]).map(Number))));
    const h4 = rows[4] || {}, v = (r, c) => rows[r] && rows[r][c] ? rows[r][c].v : null;
    // 장소 칸: 4행 머리글
    const head = {}; for (let c = 1; c <= maxCol; c++) { const k = headKey(v(4, c)); if (k && !(k in head)) head[k] = c }
    const live = opts.entries.filter(e => !e.del).sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
    const keys = [...new Set(live.map(e => e.loc))];
    const cols = {};
    for (const k of keys) {
      const c = head[headKey(opts.locName(k))];
      cols[k] = c ? { col: c, tag: headKey(v(4, c + 2)).startsWith("TAGNO") ? c + 2 : null } : null;
    }
    // 행 찾기: 원래 행의 규격(C)·길이(D)가 그대로면 그 행. 행이 밀렸으면 같은 규격·길이 행을 찾는다.
    // 같은 규격·길이가 여러 줄이면(예: HALF·ONE SHEET 63.5×100× 4820) 품목코드(5행 머리글 '품목코드' 칸), 그다음 품목군(B열)으로 가린다.
    // 그래도 하나로 안 정해지면 넣지 않고 '행을 못 찾음'으로 알린다 (엉뚱한 줄에 넣지 않게, 2026-12-18)
    const h5 = rows[5] || {}; let codeCol = 0;
    for (const c of Object.keys(h5).map(Number)) if (headKey(h5[c].v) === "품목코드") { codeCol = c; break }
    const byKey = new Map(); let grp = "";
    for (const r of rowNums.filter(r => r >= 6).sort((a, b) => a - b)) {
      if (norm(v(r, 2))) grp = norm(v(r, 2));
      const len = v(r, 4); if (len === null || len === "") continue;
      const k = norm(v(r, 3)) + "|" + len;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push({ r, grp, code: codeCol ? norm(v(r, codeCol)) : "" });
    }
    const pick = (list, ok) => { const f = list.filter(ok); return f.length ? f : list };
    const findRow = e => {
      if (e.r == null) return null;
      if (e.spec == null) return e.r;
      if (norm(v(e.r, 3)) === norm(e.spec) && v(e.r, 4) === e.len) return e.r;
      let list = byKey.get(norm(e.spec) + "|" + e.len) || [];
      if (list.length > 1 && norm(e.code)) list = pick(list, x => x.code === norm(e.code));
      if (list.length > 1 && norm(e.grp)) list = pick(list, x => x.grp === norm(e.grp));
      return list.length === 1 ? list[0].r : null;
    };
    const cells = new Map(), unmatched = [], customs = [], noCol = [];
    for (const e of live) {
      if (e.r == null) { customs.push(e); continue }
      const row = findRow(e); if (row == null) { unmatched.push(e); continue }
      if (!cols[e.loc]) { noCol.push(e); continue }
      const k = row + "|" + e.loc; if (!cells.has(k)) cells.set(k, { row, loc: e.loc, es: [] }); cells.get(k).es.push(e);
    }
    // TAG NO. 칸 글자 서식: 지금 서식(테두리·글꼴…)을 그대로 베끼고 표시 형식만 글자(49 = @)로
    const stE = get("xl/styles.xml"); let stx = stE ? await entryText(stE) : "", xfs = null; const txtOf = {};
    const xm = stx.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/);
    if (xm) xfs = xm[1].match(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g) || [];
    const txtStyle = s => {
      if (!xfs || !xfs.length) return s;
      const i = Number(s || 0); if (i in txtOf) return txtOf[i];
      if (!xfs[i]) return s;
      const x = xfs[i].replace(/^<xf\b[^>]*?(?=\/?>)/, h => h.replace(/\s(?:numFmtId|applyNumberFormat)="[^"]*"/g, "").replace(/^<xf/, '<xf numFmtId="49" applyNumberFormat="1"'));
      xfs.push(x); return (txtOf[i] = String(xfs.length - 1));
    };
    // 칸 고치기
    const edits = {}, overwritten = [], noTag = new Set(), skipped = [], tagW = {};
    const put = (r, c, make) => { (edits[r] = edits[r] || {})[c] = make };
    for (const { row, loc, es } of cells.values()) {
      const { col, tag } = cols[loc];
      const old = rows[row] && rows[row][col];
      if (old && /<f\b[^>]*\bref=/.test(old.body)) { skipped.push({ row, loc, es }); continue }  // 공유 수식의 첫 칸은 건드리지 않는다
      if (old && old.v !== null && old.v !== "") overwritten.push(colName(col) + row);
      const f = es.map(e => String(e.expr).replace(/×/g, "*")).join("+"), q = es.reduce((s, e) => s + evalExpr(e.expr), 0);
      put(row, col, (ref, s) => /^\d+$/.test(f) ? `<c r="${ref}"${s ? ` s="${s}"` : ""}><v>${f}</v></c>` : `<c r="${ref}"${s ? ` s="${s}"` : ""}><f>${xe(f)}</f><v>${q}</v></c>`);
      const zones = [...new Set(es.map(e => norm(e.zone)).filter(Boolean))];
      if (zones.length) {
        if (tag) {
          const ot = rows[row] && rows[row][tag]; if (ot && ot.v !== null && ot.v !== "") overwritten.push(colName(tag) + row);
          tagW[tag] = Math.max(tagW[tag] || 0, Math.min(255, Math.round((zones.join(",").length * 0.95 + 2.7) * 100) / 100));
          put(row, tag, (ref, s) => `<c r="${ref}" s="${txtStyle(s) || 0}" t="inlineStr"><is><t>${xe(zones.join(","))}</t></is></c>`);
        } else noTag.add(opts.locName(loc));
      }
    }
    // 비어 있는 TAG NO. 칸도 글자 서식으로 (나중에 손으로 넣을 때 날짜로 바뀌지 않게). 품목 행의 빈 칸만, 있는 값·수식은 안 건드린다
    const tagCols = Object.keys(h4).map(Number).filter(c => headKey(h4[c].v).startsWith("TAGNO"));
    for (const list of byKey.values()) for (const { r } of list) for (const c of tagCols) {
      const o = rows[r][c];
      if (o && !o.body && !(edits[r] && edits[r][c])) put(r, c, (ref, s) => `<c r="${ref}" s="${txtStyle(s) || 0}"/>`);
    }
    // 고칠 행은 모두 위에서 읽은 행(규격·길이가 있는 품목 행)이다
    xml = xml.replace(ROW_RE, m => { const r = Number(attr(m.slice(0, m.indexOf(">")), "r")); return edits[r] ? editRow(m, r, edits[r]) : m });
    xml = widenCols(xml, tagW);
    await setText(shE, xml);
    if (Object.keys(txtOf).length) await setText(stE, stx.replace(xm[0], () => `${xm[0].slice(0, xm[0].indexOf(">") + 1).replace(/count="\d+"/, `count="${xfs.length}"`)}${xfs.join("")}</cellXfs>`));

    // 열 때 다시 계산하게 하고, 계산 순서 기록(calcChain)은 지운다 (바뀐 칸 때문에 엑셀이 '복구'를 묻지 않게)
    wbx = /<calcPr\b/.test(wbx) ? wbx.replace(/<calcPr\b([^>]*?)\s*(\/?)>/, (m, a, sl) => `<calcPr${a.replace(/\s*fullCalcOnLoad="[^"]*"/, "")} fullCalcOnLoad="1"${sl ? "/" : ""}>`)
      : wbx.replace(/<\/workbook>/, '<calcPr fullCalcOnLoad="1"/></workbook>');
    const cci = zip.findIndex(e => e.name === "xl/calcChain.xml");
    if (cci >= 0) zip.splice(cci, 1);
    rels = rels.replace(/<Relationship\b[^>]*calcChain[^>]*\/>/g, "");
    ctx = ctx.replace(/<Override\b[^>]*calcChain[^>]*\/>/g, "");

    // 기록 시트 붙이기
    const used = new Set(sheets.map(s => s.name));
    const uniq = n => { let x = n, i = 2; while (used.has(x)) x = `${n} (${i++})`; used.add(x); return x };
    let sid = Math.max(0, ...[...wbx.matchAll(/<sheet\b[^>]*\bsheetId="(\d+)"/g)].map(m => Number(m[1])));
    let rnum = Math.max(0, ...[...rels.matchAll(/\bId="rId(\d+)"/g)].map(m => Number(m[1])));
    let fnum = Math.max(0, ...zip.map(e => (e.name.match(/^xl\/worksheets\/sheet(\d+)\.xml$/) || [])[1]).filter(Boolean).map(Number));
    const now = new Date(), dt = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate(), tm = (now.getHours() << 11) | (now.getMinutes() << 5);
    async function addSheet(name, rowsData, widths) {
      const file = `xl/worksheets/sheet${++fnum}.xml`, rid = `rId${++rnum}`;
      const e = { name: file, flag: 0, method: 8, time: tm, date: dt }; await setText(e, sheetXml(rowsData, widths)); zip.push(e);
      wbx = wbx.replace(/<\/sheets>/, `<sheet name="${xe(uniq(name))}" sheetId="${++sid}" r:id="${rid}"/></sheets>`);
      rels = rels.replace(/<\/Relationships>/, `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${fnum}.xml"/></Relationships>`);
      ctx = ctx.replace(/<\/Types>/, `<Override PartName="/${file}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`);
    }
    const all = [...opts.entries].sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
    const hist = e => e.edits && e.edits.length ? e.edits.map(x => x.expr).join(" → ") + " → " + e.expr : "";
    await addSheet("모바일입력내역", [["입력시각", "장소", "행", "품목군", "규격", "길이", "품목코드", "입력식", "수량", "구역", "메모", "입력자", "상태", "수정이력", "문서ID"],
      ...all.map(e => [e.ts, opts.locName(e.loc), e.r, e.custom ? "추가품목" : e.grp, e.custom ? e.custom.name : e.spec, e.custom ? e.custom.len : e.len, e.code, e.expr, e.qty, e.zone || "", e.memo || "", e.by || "", e.del ? "삭제" : "", hist(e), e.id])],
      [20, 9, 6, 18, 18, 8, 10, 16, 9, 10, 16, 9, 6, 24, 30]);
    if (customs.length) await addSheet("추가품목(모바일)", [["품명·규격", "길이", "장소", "입력식", "수량", "구역", "메모", "입력자"],
      ...customs.map(e => [e.custom ? e.custom.name : e.spec, e.custom ? e.custom.len : e.len, opts.locName(e.loc), e.expr, e.qty, e.zone || "", e.memo || "", e.by || ""])],
      [24, 8, 9, 16, 9, 10, 16, 9]);
    await setText(wbE, wbx); await setText(relE, rels); await setText(ct, ctx);

    // 대조: 입력 합계 vs 엑셀에 넣은 값
    const bad = new Set([...unmatched, ...noCol, ...skipped.flatMap(s => s.es)]);
    const per = keys.map(k => ({
      key: k, name: opts.locName(k), col: cols[k] ? colName(cols[k].col) : null, tag: cols[k] && cols[k].tag ? colName(cols[k].tag) : null,
      inQty: live.filter(e => e.loc === k && e.r != null).reduce((s, e) => s + e.qty, 0),
      xlQty: [...cells.values()].filter(c => c.loc === k && !skipped.some(s => s.row === c.row && s.loc === k)).reduce((s, c) => s + c.es.reduce((a, e) => a + evalExpr(e.expr), 0), 0),
    }));
    return {
      blob: writeZip(zip),
      report: { per, cells: cells.size - skipped.length, n: opts.entries.length, live: live.length, zones: live.filter(e => norm(e.zone)).length,
        customs, unmatched, noCol: [...noCol, ...skipped.flatMap(s => s.es)], noTag: [...noTag], overwritten, bad },
    };
  }
  window.CountXlsx = { fill, canZip };
})();
