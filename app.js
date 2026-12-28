/* 진천2 원자재 실사 웹앱
 * 품목 목록은 같은 폴더의 catalogs.json / items-YYYY-MM.json, 입력은 구글 시트(Apps Script 웹 앱)에 저장한다.
 * 모든 저장은 이 폰의 대기열(outbox)을 거쳐 보낸다. 통신이 끊겨도 입력이 사라지지 않고, 연결되면 자동으로 보낸다.
 */
const API = (window.APP_CONFIG || {}).apiUrl || "";
/* 공장 설정 (2026-12-17): 앱 코드는 공장끼리 같이 쓰고, 공장마다 다른 것은 그 폴더 config.js 의 site 에 적는다.
 * site 가 없으면 진천2 (지금 주소). 새 공장은 webapp/<폴더>/config.js 에 site 를 넣는다 (make_site.py 가 만든다).
 * ns: 이 폰에 저장하는 값의 이름 앞에 붙인다 (같은 폰에서 두 공장을 써도 대기열·로그인이 섞이지 않게). 진천2는 "" 그대로 */
const SITE = Object.assign({
  id: "jc2", ns: "", name: "진천2", title: "진천2 원자재 실사",
  locs: [
    { key: "I", name: "야적장" }, { key: "M", name: "야적장2" }, { key: "K", name: "에스제이" },
    { key: "O", name: "동일" }, { key: "S", name: "스카이" },
  ],
  sheet: "진천2공장",  // 원자재집계 엑셀에서 채울 시트 (엑셀로 받기)
  verSkip: ["I", "M"],  // 야적장·야적장2는 공장 관리자가 직접 세므로 검증하지 않는다 (사용자 요청 2026-12-17)
  wipDefault: true,     // 재공품 화면: 관리자가 아직 켜고 끄지 않았을 때
}, (window.APP_CONFIG || {}).site || {});
const LOCS = SITE.locs;
const VER_SKIP = new Set(SITE.verSkip);
const verLocs = () => LOCS.filter(l => !VER_SKIP.has(l.key));
/* 실사 대상이 아니어서 입력 목록에서 숨기는 품목 (집계표에는 그대로 있음) */
const firstNum = spec => Number((String(spec).match(/\d+(\.\d+)?/) || [])[0]);
const HIDDEN = [
  it => it.grp === "SHEET 보강대" && it.len === 5400,
  // SOFFIT: 폭 210 이상은 4000만 쓰고, 200 이하는 4220만 쓴다
  it => it.grp === "SOFFIT" && firstNum(it.spec) >= 210 && it.len === 4220,
  it => it.grp === "SOFFIT" && firstNum(it.spec) <= 200 && it.len === 4000,
  it => it.grp === "SOFFIT" && it.len !== 4000 && it.len !== 4220,
  it => it.grp === "ANGLE" && [3650, 5430, 4840].includes(it.len),
];
const isHidden = it => HIDDEN.some(h => h(it));
const locName = k => (LOCS.find(l => l.key === k) || {}).name || (k === "Q" ? "한울" : k);
const S = {
  catalogs: [], month: null, cat: null, items: [], byRow: new Map(),
  server: [], entries: [], loaded: false, online: null, syncedAt: null, sig: "",
  loc: "I", tab: "input", q: "", grp: "", filt: "all", lq: "", showDel: false,
  allView: "items", iq: "", allFilt: "done", aq: "", lloc: "", showDelA: false,
  locks: {}, mgrs: {}, admin: "", me: "", pin: "", code: "", outbox: [], rejected: [], sending: false,
  prev: null, prevM: "", cq: "", cloc: "", cfilt: "big", csign: "all", corder: "diff",
  inb: null,
  vers: {}, ver: {}, verOk: false, vz: null, vtodo: false,  // 검증: 서버 값, 대기열까지 합친 값, 저장소가 검증을 아는지, 보고 있는 구역, 남은 것만
};
const isLocked = loc => !!S.locks[loc];
/* 권한: 구역 담당자는 그 구역 입력·잠금과 자기 기록 수정·삭제, 관리자는 전부 (구글 시트 쪽에서도 같은 규칙으로 막는다) */
const VER_KEY = "검증";  // 담당자 명단에서 검증 담당자를 적는 줄 (Code.gs 와 같은 이름)
const MGR_ROWS = [...LOCS, { key: VER_KEY, name: "검증" }];
const mgrsOf = loc => S.mgrs[loc] || [];
const isMgr = loc => !!S.me && mgrsOf(loc).includes(S.me);
const canWrite = loc => !!S.admin || isMgr(loc);
/* ---------- 검증 (2026-12-17): 관리자·검증 담당자가 현장에서 전수로 세어 보고 한 건씩 확인한다. 화면은 verify.js ----------
 * 확인할 때의 입력식·구역을 같이 저장하므로, 그 뒤 현장에서 바꾸면 "다시 확인"(redo)이 된다 */
const canVerify = () => !!S.admin || isMgr(VER_KEY);
const verState = e => { const v = S.ver[e.id]; return !v ? "" : v.expr !== e.expr || (v.zone || "") !== (e.zone || "") ? "redo" : v.st };
const verCount = list => ({ n: list.length, done: list.filter(e => { const s = verState(e); return s && s !== "redo" }).length });
function setVer(e, on) { enqueue({ op: "ver", id: e.id, on, expr: e.expr, zone: e.zone || "", by: S.me, at: new Date().toISOString() }) }
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = n => (Math.round(n * 10) / 10).toLocaleString("ko-KR");
const fmtInt = n => Math.round(n).toLocaleString("ko-KR");
const store = {
  get(k, d) { try { const v = localStorage.getItem(SITE.ns + k); return v == null ? d : JSON.parse(v) } catch { return d } },
  set(k, v) { try { localStorage.setItem(SITE.ns + k, JSON.stringify(v)) } catch {} },
};
/* 공장 이름: 화면 제목 */
document.title = SITE.title;
document.querySelectorAll("header .top h1, #setupTitle").forEach(h => h.textContent = SITE.title);
if (SITE.accent) document.documentElement.style.setProperty("--accent", SITE.accent);  // 공장마다 색을 달리해 어느 앱인지 바로 보이게
/* 재공품 화면 사용 (관리자가 켜고 끈다, 구글 시트 '설정' 탭). 아직 안 정했으면 공장 기본값 */
const wipOn = () => S.opts && S.opts.wip ? S.opts.wip === "on" : !!SITE.wipDefault;
function renderWipLink() { const a = document.getElementById("wipLink"); if (a) a.hidden = !wipOn() }
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 10));

/* 계산식: 숫자, ×(*), + 만 허용. 400×7+334 → 3134 */
function evalExpr(expr) {
  const s = String(expr).replace(/\s/g, "").replace(/[x*]/gi, "×");
  if (!s) return null;
  if (!/^[0-9.×+]+$/.test(s)) return NaN;
  let total = 0;
  for (const term of s.split("+")) {
    if (!term) return NaN;
    let p = 1;
    for (const f of term.split("×")) {
      if (!f || !/^\d+(\.\d+)?$/.test(f)) return NaN;
      p *= Number(f);
    }
    total += p;
  }
  return total;
}
const weightOf = (it, qty) => it && it.len && it.uw ? (it.len / 1000) * it.uw * qty : 0;
/* 현장에서 부르는 이름: 화면에만 원래 품목군 이름 뒤 괄호로 붙인다 (시트·엑셀에는 원래 이름 그대로 저장)
 * 띄어쓰기는 무시하고 맞춘다 ("W.E.P (무)" = "W.E.P(무)") */
const GRP_ALIAS = {
  "SHEET BAR": "시트바", "SHEET 보강대": "시트보강대", "HALF SHEET": "하프시트", "ONE SHEET": "원시트",
  "W.E.P (무)": "형상: ㅠ", "W.E.P (한)": "형상: ㅠ+한쪽면귀", "W.E.P (양)": "형상: ㅠ+양쪽면귀",
  "W-HALF SHEET (무)": "형상: ㅜ", "W-HALF SHEET(콤비)": "형상: ㅜ+콤비", "W-HALF SHEET (면귀부착)": "형상: ㅜ+면귀",
  "HALF SHEET (면귀부착)": "하프시트 면귀", "HALF SHEET (콤비부착)": "하프시트 콤비",
  "SOFFIT (I/C용)": "알인코너", "ANGLE": "앵글,로카", "PROP HEAD": "프롭헤드", "MIDDLE BEAM": "MB,EB",
};
const normGrp = g => String(g || "").replace(/\s/g, "");
const GRP_ALIAS_N = new Map(Object.entries(GRP_ALIAS).map(([k, v]) => [normGrp(k), v]));
const grpLabel = g => GRP_ALIAS_N.has(normGrp(g)) ? `${g} (${GRP_ALIAS_N.get(normGrp(g))})` : (g || "");
const itemLabel = it => it ? `${grpLabel(it.grp)} ${it.spec}${it.len ?? ""}` : "";
const entryItem = e => e.r != null ? S.byRow.get(e.r) : null;
const entryLabel = e => {
  const it = entryItem(e);
  if (it) return itemLabel(it);
  if (e.custom) return `[추가] ${e.custom.name}${e.custom.len ? " × " + e.custom.len : ""}`;
  return `${e.grp || ""} ${e.spec || ""}${e.len || ""} (행 ${e.r})`;
};
const whoName = n => n || "이름 없음";
/* 품목 이름 강조 (2026-11-25 사용자 요청)
 * - 시트류(ONE·HALF·W-HALF·W.E.P·면귀·콤비): 늘 같은 두께(63.5·78.5 …)와 길이(4820)는 흐리게, 가운데 폭을 눈에 띄게
 * - SOFFIT: 앞 숫자(높이)와 뒤 숫자(턱: 100 = 턱 없음, 116 = 턱 있음) 둘 다 눈에 띄게 + 턱 표시 */
const THICK = new Set(["63.5", "78.5", "78.6", "58.5"]);
const isSheetGrp = g => /SHEET|W\.E\.P/.test(g) && !/SHEET BAR|보강대|계단/.test(g);
const tukTag = n => n === "116" ? `<span class="tukt yes">턱O</span>` : n === "100" ? `<span class="tukt no">턱X</span>` : "";
/* 괄호 밖 숫자만 바꾼다 ("(5T)63.5×150×" 의 5T 는 그대로) */
const outsideParen = (s, f) => s.split(/(\([^)]*\))/).map((p, i) => i % 2 ? p : p.replace(/\d+(\.\d+)?/g, f)).join("");
function specHtml(it) {
  const s = esc(it.spec), len = it.len ?? "";
  // 길이는 원래대로 (2026-11-25 사용자 요청으로 4820 흐리게 한 것 되돌림)
  // 시트류는 두께(63.5× 등)를 아예 빼고 폭만 보인다 (2026-11-25 사용자 요청)
  // W.E.P·W-HALF 는 앞 숫자를 보고 판단하므로 규격을 그대로 둔다 (사용자 요청)
  if (isSheetGrp(it.grp) && !/^W\.E\.P|^W-HALF/.test(it.grp)) {
    const noThick = s.split(/(\([^)]*\))/).map((p, i) => i % 2 ? p : p.replace(/(?:^|(?<=×))(?:63\.5|78\.5|78\.6|58\.5)×/g, "")).join("");
    return outsideParen(noThick, n => `<b class="key">${n}</b>`) + `<span class="len">${len}</span>`;
  }
  // W.E.P·W-HALF: 규격은 그대로, 맨 앞 숫자(폭)만 파란색 크게
  if (/^W\.E\.P|^W-HALF/.test(it.grp)) {
    let i = 0;
    return outsideParen(s, n => ++i === 1 ? `<b class="key">${n}</b>` : n) + `<span class="len">${len}</span>`;
  }
  if (it.grp === "SOFFIT") {
    let i = 0, tuk = "";
    const h = outsideParen(s, n => { i++; if (i === 2) tuk = n; return i <= 2 ? `<b class="key">${n}</b>` : n });
    return h + `<span class="len">${len}</span>${tukTag(tuk)}`;
  }
  return `${s}<span class="len">${len}</span>`;
}
/* 품목코드·단위중량·집계표 행: 관리자 모드에서만 보여준다 (담당자 화면은 품목명·길이만) */
const itemMeta = it => `${esc(it.code || "코드 없음")} · ${it.uw ?? "-"} kg/m · 행 ${it.r}`;

/* ---------- 품목 목록·조사월 ---------- */
/* 월 목록: 품목 목록(집계표)이 있는 달부터 다음 달까지. 그달 품목 목록이 없으면 가장 가까운 이전 달 목록을 쓴다 */
const ym = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const addMonth = (m, n) => { const [y, mo] = m.split("-").map(Number); return ym(new Date(y, mo - 1 + n, 1)) };
const monthLabel = m => { const [y, mo] = m.split("-"); return `${y}년 ${Number(mo)}월말` };
function monthOptions() {
  const now = new Date(), end = addMonth(ym(now), 1);
  let m = S.catalogs.map(c => c.month).sort()[0] || ym(now);
  const out = [];
  while (m <= end) { out.push(m); m = addMonth(m, 1) }
  return out.reverse();
}
/* 이번 실사 달: 월말 실사는 다음 달 초까지 이어지므로 20일 전이면 지난달 */
const nowMonth = () => { const now = new Date(); return now.getDate() >= 20 ? ym(now) : addMonth(ym(now), -1) };
/* 앱은 늘 이번 실사 달로 연다 (2026-12-28). 예전엔 마지막에 고른 달을 기억해서, 지난달을 봤던 폰이 지난달에 저장할 수 있었다 */
function defaultMonth(opts) { const g = nowMonth(); return opts.includes(g) ? g : opts[opts.length - 1] }
const offMonth = () => !!S.month && S.month !== nowMonth();
function catalogFor(m) {
  const sorted = [...S.catalogs].sort((a, b) => a.month.localeCompare(b.month));
  return [...sorted].reverse().find(c => c.month <= m) || sorted[0];
}
async function loadCatalogs() {
  S.catalogs = (await (await fetch("catalogs.json", { cache: "no-cache" })).json()).catalogs;
  const opts = monthOptions();
  $("monthSel").innerHTML = opts.map(m => `<option value="${m}">${monthLabel(m)}</option>`).join("");
  S.month = defaultMonth(opts); store.set("rm-month", S.month);
  $("monthSel").value = S.month;
  await loadCatalog(catalogFor(S.month));
}
async function loadCatalog(c) {
  const cat = await (await fetch(c.file, { cache: "no-cache" })).json();
  S.cat = cat;
  S.byRow = new Map();
  S.items = cat.items.map(([r, grp, spec, len, uw, code]) => ({ r, grp, spec, len, uw, code,
    hay: `${grpLabel(grp)} ${spec} ${len ?? ""} ${spec}${len ?? ""} ${code}`.toLowerCase().replace(/×/g, "x") })).filter(it => !isHidden(it));
  /* 집계표에 규격·길이가 똑같은 줄(판도라 59.5×4800 9·10행 등)은 앱에서 한 줄로 보여주고 앞 줄에 저장한다.
   * 뒤 줄로 들어온 예전 기록도 앞 줄에 합쳐 보인다 (S.alias: 뒤 행 → 앞 행) */
  const first = new Map();
  S.alias = new Map();
  S.items = S.items.filter(it => {
    const k = itemKey(it);
    if (first.has(k)) { S.alias.set(it.r, first.get(k).r); S.byRow.set(it.r, first.get(k)); return false }
    first.set(k, it); return true;
  });
  S.items.forEach(it => S.byRow.set(it.r, it));
  dupKeys = new Set();  // 한 줄로 합쳤으므로 지난달 비교도 규격·길이로만 맞춘다
  if (S.prev) setPrev(S.prevM, S.prev);  // 품목 목록이 바뀌면 지난달 색인도 다시 만든다
  if (!S.items.some(i => i.grp === S.grp)) S.grp = "";
  setGrpBtn();
}
/* ---------- 품목군 고르기: 누르면 바로 적용되는 목록 (폰 기본 선택창은 '확인'을 눌러야 해서) ---------- */
function setGrpBtn() { const b = $("grpBtn"); if (b) b.firstChild.textContent = S.grp ? grpLabel(S.grp) : "전체 품목군" }
function openGrp() {
  const { byItemLoc } = tallies();
  // 이 구역에서 숨긴 품목은 세지 않는다 (입력이 있으면 센다)
  const vis_ = S.items.filter(i => !hiddenAt(i, S.loc) || byItemLoc.get(`${i.r}|${S.loc}`));
  const groups = [...new Set(vis_.map(i => i.grp))];
  const cnt = g => { const its = vis_.filter(i => !g || i.grp === g); return `${its.filter(i => byItemLoc.get(`${i.r}|${S.loc}`)).length}/${its.length}` };
  const opt = (g, label) => `<button class="gopt" data-gopt="${esc(g)}" aria-pressed="${S.grp === g}"><span>${esc(label)}</span><small>${cnt(g)}</small></button>`;
  $("grpRoot").innerHTML = `
    <div class="scrim" data-act="grpclose"></div>
    <div class="gpick" role="dialog" aria-modal="true" aria-label="품목군 고르기">
      <div class="gpick-h"><b>품목군</b><small>${esc(locName(S.loc))} 입력 품목 수</small><button class="x" data-act="grpclose" aria-label="닫기">✕</button></div>
      <div class="gpick-list">${opt("", "전체 품목군")}${groups.map(g => opt(g, grpLabel(g))).join("")}</div>
    </div>`;
  document.querySelector(".gopt[aria-pressed=true]")?.scrollIntoView({ block: "center" });
}
function closeGrp() { $("grpRoot").innerHTML = "" }

/* ---------- 구역별 숨김 품목: 관리자가 정한 '그 구역에 없는 품목·길이'는 입력 목록에서 숨긴다 ----------
 * 구글 시트 '구역품목' 탭에 장소별로 저장 (품목군|규격|길이). 이미 입력이 있거나 검색하면 숨긴 품목도 보인다. */
S.hide = {}; let hideSet = {};
function setHide(h) {
  S.hide = h || {};
  hideSet = Object.fromEntries(Object.entries(S.hide).map(([k, v]) => [k, new Set(v)]));
}
const hiddenAt = (it, loc) => !!hideSet[loc]?.has(itemKey(it));
let vis = null;  // 관리자 설정 화면 상태 {loc, hidden:Set, dirty, q, closeArm}
function openVis(loc) {
  vis = { loc: loc || S.loc, hidden: new Set(S.hide[loc || S.loc] || []), dirty: false, q: "", closeArm: false };
  drawVis();
  if (S.prev == null) loadPrev().then(() => { if (vis) drawVisList() });  // 지난달 재고 표시용
}
/* 지난달 그 구역 수량 (없으면 0) */
const visPrev = it => S.prev && S.prev.length ? (prevIdx.get(itemKey(it) + "|" + vis.loc) || 0) : 0;
function drawVis() {
  if (!vis) { $("visRoot").innerHTML = ""; return }
  const shown = S.items.filter(it => !vis.hidden.has(itemKey(it))).length;
  $("visRoot").innerHTML = `
    <div class="vispanel" role="dialog" aria-modal="true" aria-label="구역별 품목·길이">
      <div class="vis-h"><b>구역별 품목·길이</b><button class="x" data-act="visclose" aria-label="닫기">✕</button></div>
      <div class="vis-locs">${LOCS.map(l => `<button class="loc" data-visloc="${l.key}" aria-pressed="${vis.loc === l.key}">${l.name}<small>${(S.hide[l.key] || []).length ? "숨김 " + S.hide[l.key].length : ""}</small></button>`).join("")}</div>
      <p class="vis-note">끈 품목은 <b>${esc(locName(vis.loc))}</b> 입력 목록에서 숨깁니다. 검색하면 나오고, 집계 엑셀에는 영향이 없습니다. 길이 버튼을 누르면 그 품목군의 그 길이를 한 번에 켜고 끕니다. 점(•)은 지난달 이 구역에 재고가 있던 길이입니다.</p>
      <p class="vis-warn" id="visWarn"></p>
      <div class="vis-bar"><input id="visq" type="search" placeholder="품목군·규격·길이 검색" value="${esc(vis.q)}" autocomplete="off"><span id="visCnt">보임 ${shown} / ${S.items.length}</span></div>
      <div class="vis-list" id="visList"></div>
      <div class="vis-btns"><button class="btn ghost" data-act="visclose">닫기</button><button class="btn" data-act="vissave" ${vis.dirty ? "" : "disabled"}>${vis.dirty ? "저장" : "저장됨"}</button></div>
    </div>`;
  drawVisList();
}
function drawVisList() {
  const el = $("visList"); if (!el) return;
  const top = el.scrollTop;
  const words = vis.q.toLowerCase().replace(/×/g, "x").split(/\s+/).filter(Boolean);
  const items = S.items.filter(it => !words.length || words.every(w => it.hay.includes(w)));
  const groups = [...new Set(items.map(i => i.grp))];
  el.innerHTML = groups.map(g => {
    const its = items.filter(i => i.grp === g);
    const lens = [...new Set(its.map(i => i.len))].sort((a, b) => (a ?? 0) - (b ?? 0));
    const st = list => { const on = list.filter(i => !vis.hidden.has(itemKey(i))).length; return on === list.length ? "on" : on ? "part" : "off" };
    return `<section><div class="vis-g"><b>${esc(grpLabel(g))}</b><button class="linkbtn" data-visgrp="${esc(g)}">${st(its) === "on" ? "모두 끄기" : "모두 켜기"}</button></div>
      <div class="vis-lens">${lens.map(l => { const li = its.filter(i => i.len === l); return `<button class="vlen ${st(li)}" data-vislen="${esc(g)}" data-len="${l ?? ""}">${l ?? "길이 없음"}${li.some(i => visPrev(i)) ? `<i class="vdot" title="지난달 재고 있음"></i>` : ""}</button>` }).join("")}</div>
      ${its.map(it => { const off = vis.hidden.has(itemKey(it)), pv = visPrev(it);
        return `<label class="vis-it${off ? " off" : ""}"><input type="checkbox" data-viskey="${esc(itemKey(it))}" ${off ? "" : "checked"}><span>${esc(it.spec)}<b>${it.len ?? ""}</b></span>${pv ? `<em class="vprev${off ? " warn" : ""}">지난달 ${fmtInt(pv)}本</em>` : ""}</label>` }).join("")}</section>`;
  }).join("") || `<div class="empty">검색에 맞는 품목이 없습니다.</div>`;
  // 꺼둔 품목 중 지난달 재고가 있던 것
  const warn = S.items.filter(it => vis.hidden.has(itemKey(it)) && visPrev(it));
  const wn = $("visWarn");
  if (wn) wn.innerHTML = S.prev == null ? "" : !S.prev.length ? `${esc(monthLabel(addMonth(S.month, -1)))} 실사 자료가 없어 지난달 재고는 표시하지 않습니다.`
    : warn.length ? `<b>꺼둔 품목 중 ${esc(monthLabel(addMonth(S.month, -1)))} ${esc(locName(vis.loc))}에 재고가 있던 것 ${warn.length}개:</b> ${warn.map(it => `${esc(grpLabel(it.grp))} ${esc(it.spec)}${it.len ?? ""} (${fmtInt(visPrev(it))}本)`).join(", ")}`
    : `꺼둔 품목 중 ${esc(monthLabel(addMonth(S.month, -1)))}에 재고가 있던 것은 없습니다.`;
  if (wn) wn.className = "vis-warn" + (warn.length ? " on" : "");
  el.scrollTop = top;
  const c = $("visCnt"); if (c) c.textContent = `보임 ${S.items.filter(it => !vis.hidden.has(itemKey(it))).length} / ${S.items.length}`;
  const sv = document.querySelector('[data-act="vissave"]'); if (sv) { sv.disabled = !vis.dirty; sv.textContent = vis.dirty ? "저장" : "저장됨" }
}
function visSet(list, on) {
  list.forEach(it => on ? vis.hidden.delete(itemKey(it)) : vis.hidden.add(itemKey(it)));
  vis.dirty = true; vis.closeArm = false; drawVisList();
  const had = on ? 0 : list.filter(it => visPrev(it)).length;
  if (had) toast(`지난달 재고가 있던 품목 ${had}개도 꺼졌습니다. 맞는지 확인해 주세요.`);
}
async function saveVis(btn) {
  if (!vis || !vis.dirty) return;
  btn.disabled = true; btn.textContent = "저장 중…";
  let j;
  try { j = await apiPost({ action: "sethide", loc: vis.loc, keys: [...vis.hidden], by: S.me }) } catch { j = { ok: false, error: "net" } }
  if (!vis) return;
  if (j.ok === false) {
    toast(j.error === "net" ? "통신이 안 됩니다. 연결된 곳에서 다시 저장해 주세요." : j.error === "action" ? "저장소가 아직 새 버전이 아닙니다 (Code.gs 새 버전 배포 필요)." : DLG_ERR[j.error] || `저장하지 못했습니다 (${j.error}).`);
    if (j.error === "admin" || j.error === "noadmin") { vis = null; drawVis(); adminOff(); return }
    drawVisList(); return;
  }
  setHide(j.hide); store.set("rm-hide", S.hide);
  vis.dirty = false; vis.closeArm = false;
  toast(`${locName(vis.loc)} 품목 설정을 저장했습니다`);
  drawVis(); renderAll();
}
/* ---------- 엑셀로 받기 (관리자, 2026-12-17): 그달 원자재집계 엑셀을 고르면 입력값을 채운 새 파일. 만드는 일은 xlsx.js ----------
 * 파일은 이 폰·PC 안에서만 만든다. 구글 시트에서 그달 입력을 새로 받아서 채운다 */
S.xl = null;  // {busy, name, err, report, url, out, month, pend}
function xlCardHtml() {
  const x = S.xl && S.xl.month === S.month ? S.xl : null;
  const open = LOCS.filter(l => !isLocked(l.key)).map(l => l.name);
  const r = x && x.report;
  const row = e => `<li>${esc(locName(e.loc))} · 행 ${e.r ?? "-"} ${esc(e.custom ? e.custom.name : `${grpLabel(e.grp)} ${e.spec}${e.len ?? ""}`)} · ${esc(e.expr)}${e.zone ? ` · 구역 ${esc(e.zone)}` : ""}</li>`;
  return `<div class="card" id="xlCard">
    <h2>엑셀로 받기</h2>
    <p>그달 <b>원자재집계 엑셀(.xlsx)</b>을 고르면 ${esc(monthLabel(S.month))} 입력값을 채운 새 파일을 내려받습니다. 고른 원본 파일은 바뀌지 않고, 파일은 이 기기 안에서만 만들어집니다.</p>
    <p>· 장소별 수량 칸에 입력식 그대로 (예: =400*7+334) · 옆 TAG NO. 칸에 구역 번호 · 맨 뒤에 '모바일입력내역' 시트</p>
    ${open.length ? `<p class="xlwarn">아직 잠그지 않은 장소가 있습니다 (${esc(open.join(", "))}). 그래도 받을 수 있지만, 입력이 더 들어오면 다시 받아야 합니다.</p>` : ""}
    <input type="file" id="xlFile" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden>
    ${x && x.busy ? `<p><b>${esc(x.name)}</b> 채우는 중…</p>` : ""}
    ${x && x.err ? `<p class="xlwarn">${esc(x.err)}</p>` : ""}
    ${r ? `<p>📄 <b>${esc(x.name)}</b> · 시트 '${esc(SITE.sheet)}'${x.pend ? ` · <b>이 폰에 아직 안 보낸 입력 ${x.pend}건은 빠졌습니다 (보낸 뒤 다시 받기)</b>` : ""}</p>
      <div class="tbl"><table><thead><tr><th>장소</th><th>칸</th><th>입력 합계</th><th>엑셀</th><th></th></tr></thead>
      <tbody>${[...r.per].sort((a, b) => ((LOCS.findIndex(l => l.key === a.key) + 99) % 99) - ((LOCS.findIndex(l => l.key === b.key) + 99) % 99)).map(p => `<tr><td>${esc(p.name)}</td><td>${p.col ? p.col + (p.tag ? " · " + p.tag : "") : "없음"}</td><td class="num">${fmt(p.inQty)}</td><td class="num">${p.col ? fmt(p.xlQty) : "-"}</td><td>${Math.abs(p.inQty - p.xlQty) < 1e-6 ? "<b class=\"xlok\">맞음</b>" : "<b class=\"xlbad\">다름</b>"}</td></tr>`).join("") || `<tr><td colspan="5">그달 입력이 없습니다</td></tr>`}</tbody></table></div>
      <p>채운 칸 ${r.cells}개 · 입력 ${r.live}건 (삭제 ${r.n - r.live}건은 기록 시트에만) · 구역 있는 입력 ${r.zones}건${r.customs.length ? ` · 추가품목 ${r.customs.length}건 → '추가품목(모바일)' 시트` : ""}</p>
      ${r.unmatched.length ? `<div class="xlwarn">행을 못 찾은 입력 ${r.unmatched.length}건 (엑셀에 안 들어감, 직접 넣어 주세요)<ul>${r.unmatched.slice(0, 30).map(row).join("")}</ul></div>` : ""}
      ${r.noCol.length ? `<div class="xlwarn">엑셀에 장소 칸이 없어 못 넣은 입력 ${r.noCol.length}건<ul>${r.noCol.slice(0, 30).map(row).join("")}</ul></div>` : ""}
      ${r.noTag.length ? `<p class="xlwarn">구역이 있는데 TAG NO. 칸이 없는 장소: ${esc(r.noTag.join(", "))} (구역은 '모바일입력내역' 시트에만 남음)</p>` : ""}
      ${r.overwritten.length ? `<p class="xlwarn">원래 값이 있던 칸을 덮어썼습니다: ${esc(r.overwritten.slice(0, 20).join(", "))}${r.overwritten.length > 20 ? " …" : ""}</p>` : ""}
      <a class="btn" id="xlDown" href="${x.url}" download="${esc(x.out)}">⬇ ${esc(x.out)}</a>` : ""}
    <button class="btn${r ? " ghost" : ""}" id="xlPick"${x && x.busy ? " disabled" : ""}>${r ? "다른 파일 고르기" : "집계 엑셀 고르기"}</button>
  </div>`;
}
function drawXl() { const c = $("xlCard"); if (c) c.outerHTML = xlCardHtml() }
async function runXl(file) {
  if (!file) return;
  if (S.xl && S.xl.url) URL.revokeObjectURL(S.xl.url);
  const month = S.month;
  S.xl = { busy: true, name: file.name, month }; drawXl();
  const fail = msg => { S.xl = { name: file.name, month, err: msg }; drawXl() };
  if (!window.CountXlsx || !CountXlsx.canZip()) return fail("이 브라우저에서는 엑셀을 만들 수 없습니다. 크롬이나 사파리를 최신으로 업데이트해 주세요.");
  if (!/\.xlsx$/i.test(file.name)) return fail(".xlsx 파일만 됩니다. 예전 .xls 파일이면 엑셀에서 '다른 이름으로 저장 → Excel 통합 문서(.xlsx)'로 바꿔서 골라 주세요.");
  let entries;
  try { const j = await apiGet({ action: "list", month }); if (!j.entries) throw 0; entries = j.entries }
  catch { return fail("구글 시트에서 그달 입력을 받지 못했습니다. 통신이 되는 곳에서 다시 해 주세요.") }
  const pend = S.outbox.length;  // 아직 구글 시트에 안 간 것은 엑셀에도 안 들어간다
  try {
    const res = await CountXlsx.fill(await file.arrayBuffer(), { sheet: SITE.sheet, entries, locName });
    S.xl = { name: file.name, month, report: res.report, url: URL.createObjectURL(res.blob), out: file.name.replace(/\.xlsx$/i, "") + "_실사반영.xlsx", pend };
    drawXl();
  } catch (err) {
    const m = String(err && err.message);
    fail(m === "sheet" ? `이 파일에 '${SITE.sheet}' 시트가 없습니다${err.sheets ? ` (있는 시트: ${err.sheets.join(", ")})` : ""}. 그달 ${SITE.name} 원자재집계 파일이 맞는지 확인해 주세요.`
      : m === "zip" || m === "xlsx" ? "엑셀(.xlsx) 파일을 읽지 못했습니다. 파일이 열려 있거나 암호가 걸려 있지 않은지 확인해 주세요."
      : m === "browser" ? "이 브라우저에서는 엑셀을 만들 수 없습니다. 크롬이나 사파리를 최신으로 업데이트해 주세요."
      : `엑셀을 만들지 못했습니다 (${m}). PC의 Claude에게 반영을 부탁해 주세요.`);
  }
}
document.addEventListener("change", ev => { if (ev.target.id === "xlFile") { const f = ev.target.files[0]; ev.target.value = ""; runXl(f) } });

/* 관리자: 재공품 화면 켜기·끄기 (구글 시트 '설정' 탭에 저장, 모든 폰에 적용) */
async function setWipOpt(btn) {
  const val = btn.dataset.on;
  btn.disabled = true; btn.textContent = "저장 중…";
  let j;
  try { j = await apiPost({ action: "setopt", key: "wip", val, by: S.me }) } catch { j = { ok: false, error: "net" } }
  if (j.ok === false) {
    toast(j.error === "net" ? "통신이 안 됩니다. 연결된 곳에서 다시 눌러 주세요." : j.error === "action" ? "저장소가 아직 새 버전이 아닙니다 (Code.gs 새 버전 배포 필요)." : DLG_ERR[j.error] || `저장하지 못했습니다 (${j.error}).`);
    if (j.error === "admin" || j.error === "noadmin") { adminOff(); return }
    renderTab(); return;
  }
  S.opts = j.opts || { ...S.opts, wip: val }; store.set("rm-opts", S.opts);
  renderWipLink(); renderTab();
  toast(val === "on" ? "재공품 화면을 켰습니다" : "재공품 화면을 껐습니다");
}
async function setMonth(m) {
  S.month = m; store.set("rm-month", m);
  const c = catalogFor(m);
  if (S.cat?.month !== c.month) await loadCatalog(c);
  S.server = store.get("rm-cache-" + m, []);
  S.locks = store.get("rm-locks-" + m, {});
  S.mgrs = store.get("rm-mgrs-" + m, {});
  S.vers = store.get("rm-vers-" + m, {}); S.vz = null;
  S.inb = null;
  S.loaded = S.server.length > 0; S.sig = "";
  merge(); renderAll();
  refresh(); loadPrev();
  if (S.tab === "all" && S.allView === "cmp") loadInb();
}
/* 다른 달 품목 목록으로 입력한 기록은 규격·길이가 같은 품목에 붙인다 */
function remap(e) {
  if (e.r != null && S.alias?.has(e.r) && (!e.cm || e.cm === S.cat.month)) return { ...e, r0: e.r, r: S.alias.get(e.r) };
  if (e.r == null || !e.cm || e.cm === S.cat.month) return e;
  const it = S.items.find(i => i.grp === e.grp && i.spec === e.spec && i.len === e.len);
  return it ? { ...e, r0: e.r, r: it.r } : e;
}

const active = () => S.entries.filter(e => !e.del);
function tallies() {
  const byItemLoc = new Map(), byItem = new Map(), byLocCount = {};
  for (const e of active()) {
    const k = `${e.r}|${e.loc}`;
    byItemLoc.set(k, (byItemLoc.get(k) || 0) + e.qty);
    byItem.set(e.r, (byItem.get(e.r) || 0) + e.qty);
    byLocCount[e.loc] = (byLocCount[e.loc] || 0) + 1;
  }
  return { byItemLoc, byItem, byLocCount };
}

/* ---------- 구글 시트와 주고받기 ---------- */
async function apiGet(params) {
  const u = new URL(API);
  Object.entries({ ...params, code: S.code }).forEach(([k, v]) => u.searchParams.set(k, v));
  const r = await fetch(u, { cache: "no-store" });
  return r.json();
}
async function apiPost(body, ms) {
  // text/plain 으로 보내야 브라우저가 사전 확인 요청 없이 Apps Script에 바로 보낸다
  // 관리자 모드면 관리자 코드를, 담당자는 PIN을 같이 보낸다 (body 에 admin 이 있으면 그것을 쓴다)
  return postWith(S.code, { admin: S.admin || undefined, pin: S.pin || undefined, ...body }, ms);
}
/* 통신이 멈춘 채 걸려 있으면 ms(기본 30초) 뒤 끊는다 → 보내기가 영영 멈춰 있지 않고 다음에 다시 보낸다 (2026-12-09) */
async function postWith(code, body, ms = 30000) {
  const ac = typeof AbortController === "function" ? new AbortController() : null;
  const t = ac ? setTimeout(() => ac.abort(), ms) : null;
  try {
    const r = await fetch(API, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ ...body, code }), signal: ac ? ac.signal : undefined });
    return await r.json();
  } finally { clearTimeout(t) }
}

/* 서버 기록 + 아직 보내지 못한 이 폰의 변경 = 화면에 보이는 기록 */
function merge() {
  let list = S.server.map(e => ({ ...e }));
  for (const op of S.outbox) list = applyOp(list, op, { pending: true });
  S.entries = list.map(remap);
  // 검증도 아직 보내지 못한 것까지 합쳐서 보여준다
  S.ver = { ...S.vers };
  for (const op of S.outbox) applyVer(S.ver, op);
}
/* 변경 한 건을 기록 목록·검증 표에 반영한다 (아직 안 보낸 것은 merge, 보낸 것은 keepSent 가 쓴다) */
function applyOp(list, op, extra) {
  if (op.op === "add") return op.entry.m === S.month && !list.some(e => e.id === op.entry.id) ? [...list, { ...op.entry, ...extra }] : list;
  if (op.op === "edit") return list.map(e => e.id === op.id ? { ...e, expr: op.expr, qty: op.qty, memo: op.memo, ...(op.zone !== undefined ? { zone: op.zone } : {}), ...extra,
    edits: [...(e.edits || []), { expr: e.expr, qty: e.qty, memo: e.memo, at: op.at, by: op.by }] } : e);
  if (op.op === "del") return list.map(e => e.id === op.id ? { ...e, del: true, delBy: op.by, delAt: op.at, ...extra } : e);
  return list;
}
function applyVer(ver, op) {
  if (op.op === "ver") { if (op.on) ver[op.id] = { st: "맞음", expr: op.expr, zone: op.zone, by: op.by, at: op.at }; else delete ver[op.id] }
  if (op.op === "edit" && op.ver) ver[op.id] = { st: "고침", expr: op.expr, zone: op.zone || "", from: op.from, by: op.by, at: op.at };
  if (op.op === "add" && op.ver) ver[op.entry.id] = { st: "추가", expr: op.entry.expr, zone: op.entry.zone || "", by: op.entry.by, at: op.entry.ts };
}
/* 시트에 저장된 건은 새로 받기를 기다리지 않고 받아 둔 목록에 바로 넣는다 → 저장한 수량이 화면에서 잠깐이라도 사라지지 않는다 (2026-12-28).
 * S.wv 는 '내가 바꾼 횟수': 새로 받는 사이에 바뀌었으면 그 응답은 예전 목록이므로 버린다 (refresh) */
S.wv = 0; S.rseq = 0; S.rdone = 0;
function keepSent(ops) {
  if (!ops.length) return;
  S.wv++;
  for (const op of ops) { S.server = applyOp(S.server, op); applyVer(S.vers, op) }
  store.set("rm-cache-" + S.month, S.server); store.set("rm-vers-" + S.month, S.vers);
}
/* 데이터가 바뀌었을 때만 다시 그린다 (주기적으로 새로 받아도 화면이 깜빡이지 않게) */
function mergeAndRender(force) {
  merge();
  const sig = JSON.stringify([S.entries, S.locks, S.mgrs, S.me, S.admin, S.hide, S.ver, S.verOk]);
  if (force || sig !== S.sig) { S.sig = sig; renderSoon() } else { renderBanners(); renderSync() }
}

async function refresh() {
  if (!API || !S.code) { S.loaded = true; mergeAndRender(true); return }
  const month = S.month, wv = S.wv, seq = ++S.rseq;
  try {
    const j = await apiGet({ action: "list", month });
    if (j.ok === false && j.error === "code") { openSetup("현장 코드가 맞지 않습니다. 다시 입력해 주세요."); return }
    if (j.ok === false && j.error === "wait") { toast(DLG_ERR.wait); S.loaded = true; mergeAndRender(); return }
    if (month !== S.month) return;
    // 받는 사이에 내 저장이 끝났거나 더 나중 것을 이미 받았으면 예전 목록이라 버린다 (저장이 끝나면 flush 가 다시 받는다)
    if (wv !== S.wv || seq < S.rdone) return;
    S.rdone = seq;
    S.server = j.entries || [];
    S.locks = j.locks || {};
    S.mgrs = j.mgrs || {};
    if (j.hide) { setHide(j.hide); store.set("rm-hide", S.hide) }
    if (j.opts) { S.opts = j.opts; store.set("rm-opts", S.opts); renderWipLink() }
    S.vers = j.vers || {}; S.verOk = !!j.vers; store.set("rm-vers-" + month, S.vers); store.set("rm-verok", S.verOk);
    store.set("rm-cache-" + month, S.server);
    store.set("rm-locks-" + month, S.locks);
    store.set("rm-mgrs-" + month, S.mgrs);
    S.online = true; S.syncedAt = new Date(); S.loaded = true;
  } catch { S.online = false; S.loaded = true }
  mergeAndRender();
}

/* ---------- 지난달 입력 (전월 비교·빠진 품목) ---------- */
/* 품목은 규격·길이로 맞춘다 (집계표 행 번호는 달마다 바뀔 수 있다) */
const itemKey = e => `${e.grp}|${e.spec}|${e.len ?? ""}`;
/* 집계표에 규격·길이가 똑같은 줄이 두 개 이상인 품목(판도라 59.5×4800 등)은 행 번호까지 붙여 따로 맞춘다.
 * 지난달 기록은 같은 품목 목록(cm)으로 입력한 경우에만 행 번호를 믿는다 */
let dupKeys = new Set();
const curKey = e => dupKeys.has(itemKey(e)) ? itemKey(e) + "#" + e.r : itemKey(e);
const prevKey = e => dupKeys.has(itemKey(e)) && e.cm === S.cat?.month ? itemKey(e) + "#" + e.r : itemKey(e);
let prevIdx = new Map();  // "품목|구역" → 수량, "품목|" → 전 구역 합계
function setPrev(m, list) {
  S.prevM = m; S.prev = list;
  prevIdx = new Map();
  for (const e of list || []) {
    if (e.del || e.r == null) continue;
    const k = prevKey(e), q = Number(e.qty || 0);
    prevIdx.set(k + "|" + e.loc, (prevIdx.get(k + "|" + e.loc) || 0) + q);
    prevIdx.set(k + "|", (prevIdx.get(k + "|") || 0) + q);
  }
}
/* 지난달 자료가 없으면 null (비교하지 않음) */
const prevQty = (it, loc) => S.prev && S.prev.length ? (prevIdx.get(curKey(it) + "|" + (loc || "")) || 0) : null;
/* 크게 다름: 2배 이상·절반 이하, 또는 한쪽에만 있음 */
const bigDiff = (pv, cur) => pv > 0 && cur > 0 ? (cur >= pv * 2 || cur <= pv * 0.5) : pv !== cur;
async function loadPrev() {
  const m = addMonth(S.month, -1), month = S.month;
  if (S.prevM !== m) setPrev(m, store.get("rm-cache-" + m, null));
  if (!API || !S.code) return;
  try {
    const j = await apiGet({ action: "list", month: m });
    if (j.ok === false || S.month !== month) return;
    store.set("rm-cache-" + m, j.entries || []);
    setPrev(m, j.entries || []);
  } catch { return }  // 통신이 안 되면 이 폰에 받아둔 지난달 자료를 쓴다
  renderSoon();
  if (sheet && !sheet.dirty) updateDisplay();
}

/* ---------- 입고 (관리자 [비교]) ---------- */
/* PC 스크립트(inbound_apply.py)가 구글 시트 '입고' 탭에 넣은 그달 입고를 관리자 코드로 받아온다 */
async function loadInb() {
  if (!S.admin || !API || !S.code) return;
  const month = S.month;
  try {
    const j = await apiGet({ action: "inbound", month, admin: S.admin });
    if (S.month !== month) return;
    if (j.ok === false && (j.error === "admin" || j.error === "noadmin")) { S.inb = null; adminOff("관리자 코드가 맞지 않아 관리자 모드를 껐습니다"); return }
    S.inb = j.ok === false
      ? { month, err: j.error === "action" ? "저장소가 아직 새 버전이 아닙니다 (Code.gs 새 버전 배포 필요)."
        : j.error === "wait" ? DLG_ERR.wait : `입고 자료를 받지 못했습니다 (${j.error}).` }
      : { month, rows: j.rows || [], at: j.at || "" };
  } catch { if (S.month === month && !S.inb) S.inb = { month, err: "통신이 안 되어 입고 자료를 받지 못했습니다." } }
  if (S.tab === "all" && S.allView === "cmp") renderCmp();
}

S.outbox = store.get("rm-outbox", []);
S.rejected = store.get("rm-rejected", []);
function saveOutbox() { store.set("rm-outbox", S.outbox); store.set("rm-rejected", S.rejected) }
function enqueue(op) {
  op.q = newId();
  S.outbox.push(op); saveOutbox();
  mergeAndRender(true);
  flush();
}
/* 폰에 쌓인 입력 보내기: BATCH 건씩 한꺼번에(Code.gs action "batch") 보낸다 (2026-12-09).
 * 11/30 야적장처럼 수백 건이 쌓이면 한 건씩(건마다 약 3초) 보내느라 오래 걸리고 [지금 보내기]도 안 눌리는 것처럼 보였다.
 * 저장소가 예전 Code.gs 라 batch 를 모르면 예전처럼 한 건씩 보낸다. 보내는 동안 위 알림줄에 남은 건수가 줄어든다 */
const BATCH = 50;
const opBody = op => op.op === "add" ? { op: "add", entry: op.entry, ver: op.ver }
  : op.op === "edit" ? { op: "edit", id: op.id, expr: op.expr, qty: op.qty, memo: op.memo, zone: op.zone, by: op.by, ver: op.ver }
  : op.op === "ver" ? { op: "ver", id: op.id, on: op.on, expr: op.expr, zone: op.zone, by: op.by }
  : { op: "del", id: op.id, by: op.by };
async function flush() {
  if (S.sending || !API || !S.code) return;
  S.sending = true; renderBanners();
  let sent = 0, failed = false;
  // 다음 건도 안 될 오류: 버리지 않고 대기열에 둔 채 멈춘다 (PIN을 다시 넣으면 이어서 보낸다)
  const stopErr = j => {
    if (j.error === "code") { failed = true; openSetup("현장 코드가 바뀌었습니다. 새 코드를 입력해 주세요."); return true }
    if (j.error === "wait") { toast(DLG_ERR.wait); return true }
    if (j.error === "pin" || j.error === "nopin") { openSetup((S.pin || j.error === "nopin" ? DLG_ERR[j.error] : "이제 담당자는 PIN을 넣어야 저장됩니다.") + " 이름을 고르고 PIN을 넣어 주세요. (보내지 못한 입력은 이 폰에 남아 있습니다)", true); return true }
    return false;
  };
  // 한 건 결과 → "ok"(저장됨) · "wait"(폰에 두고 다시 보냄) · "keep"(따로 보관) · "drop"(버려도 되는 것)
  // 보내는 사이 구역이 잠겼거나 담당자가 바뀌었으면 버리지 않고 따로 보관한다 (해결 후 다시 보내기).
  // 시트가 한 건을 처리하다 낸 오류(server)도 버리지 않는다: 대기열에 두고 20초마다 다시 보내고, 5번 안 되면 따로 보관한다 (2026-12-28)
  const opId = op => op.op === "add" ? op.entry.id : op.id;
  const hold = new Map();    // 새 입력이 저장되지 않은 기록 → 뒤따르는 수정·삭제도 같은 곳에 둔다
  const skip = new Set();    // 이번에는 더 보내지 않을 기록
  const one = (op, j) => {
    if (j.ok !== false) return "ok";
    const id = opId(op);
    if (op.op !== "add" && hold.has(id)) { const h = hold.get(id); if (h === "keep") { op.why = (S.rejected.find(o => o.op === "add" && o.entry.id === id) || {}).why; S.rejected.push(op) } return h }
    let r = "keep";
    if (j.error === "locked") toast("잠긴 구역이라 저장하지 못한 입력이 있습니다");
    else if (j.error === "notmgr") toast("담당 구역이 아니라 저장하지 못한 입력이 있습니다");
    else if (j.error === "notver") toast("검증 담당자가 아니라 저장하지 못한 확인이 있습니다");
    else if (j.error === "owner") { toast("다른 사람이 입력한 기록은 수정·삭제할 수 없습니다"); return "drop" }
    else if (j.error === "notfound") { toast("기록을 찾지 못해 고치지 못했습니다. 입력 내역을 확인해 주세요."); return "drop" }
    else if (j.error === "server" && (op.tries = (op.tries || 0) + 1) < 5) { r = "wait"; toast("한 건을 아직 저장하지 못했습니다. 폰에 보관하고 다시 보냅니다.") }
    else { op.why = j.error; toast("저장하지 못한 입력을 폰에 보관했습니다. 위 안내를 확인해 주세요.") }
    if (op.op === "add") hold.set(id, r);
    if (r === "keep") S.rejected.push(op);
    return r;
  };
  try {
    while (true) {
      const batch = !S.noBatch;
      const ops = S.outbox.filter(o => !skip.has(opId(o))).slice(0, batch ? BATCH : 1);
      if (!ops.length) break;
      let j;
      try {
        if (batch) j = await apiPost({ action: "batch", ops: ops.map(opBody) }, 90000);
        else { const b = opBody(ops[0]); b.action = b.op; delete b.op; j = await apiPost(b) }
      } catch { failed = true; break }  // 통신 실패·시간 초과: 대기열에 그대로 두고 다음에 다시 보낸다 (같은 건이 두 번 가도 시트는 한 번만 저장)
      let n = 0; const out = [];
      if (j.ok === false) {
        if (stopErr(j)) break;
        // 관리자 코드가 바뀌었으면 관리자 모드를 끄고 같은 건을 일반 권한으로 다시 보낸다
        if ((j.error === "admin" || j.error === "noadmin") && S.admin) { adminOff("관리자 코드가 맞지 않아 관리자 모드를 껐습니다"); continue }
        if (batch && (j.error === "action" || j.error === "entry")) { S.noBatch = true; continue }  // 예전 저장소: 한 건씩
        if (batch) { failed = true; toast(`보내지 못했습니다 (${j.error}). 잠시 뒤 다시 보냅니다.`); break }
        out.push(one(ops[0], j)); n = 1;
      } else if (batch) {
        const res = Array.isArray(j.results) ? j.results : [];
        n = Math.min(ops.length, res.length);
        for (let i = 0; i < n; i++) out.push(one(ops[i], res[i] || {}));
        if (!n) { failed = true; break }
      } else { n = 1; out.push("ok") }
      // 다시 보낼 것만 남긴다. 같은 기록의 더 나중 수정·삭제가 이미 저장됐으면 예전 수정은 다시 보내지 않는다 (새 값을 덮어쓰지 않게)
      const later = i => ops.slice(i + 1, n).some((o, k) => out[i + 1 + k] === "ok" && opId(o) === opId(ops[i]) && ops[i].op !== "add");
      const done = new Set(ops.slice(0, n).filter((o, i) => out[i] !== "wait" || later(i)));
      ops.slice(0, n).forEach((o, i) => { if (out[i] === "wait") skip.add(opId(o)) });
      S.outbox = S.outbox.filter(o => !done.has(o));
      keepSent(ops.slice(0, n).filter((o, i) => out[i] === "ok")); saveOutbox(); sent += out.filter(x => x === "ok").length;
      renderBanners();
    }
  } finally { S.sending = false }
  S.online = !failed;
  mergeAndRender();
  if (sent) await refresh();
}

function addEntry(data, ver) {
  const entry = { id: newId(), m: S.month, cm: S.cat.month, ...data, by: S.me, ts: new Date().toISOString() };
  enqueue({ op: "add", entry, ...(ver ? { ver: true } : {}) });
  toast(`저장: ${entry.zone ? `구역 ${entry.zone} · ` : ""}${locName(entry.loc)} ${fmtInt(entry.qty)}本`);
}
/* 구역(TAG NO.): 반기 실사(6월말·12월말)에만 받는다 (사용자 요청 2026-12-01). 그 밖의 달은 예전처럼 메모(선택).
 * 구역은 입력 창이 아니라 품목 목록 위 '지금 구역' 줄에서 앱 키패드(print.js openZonePad)로 정하고,
 * 그 장소에서 저장하는 입력에 저절로 붙는다. 입력 창에는 구역이 글자로만 보이고, 기록을 [수정]할 때만 바꿀 수 있다.
 * (2026-11-30 입력 창 안 구역 칸은 일부 폰에서 안 넘어가고, 수량 칸에 잘못 넣는 일이 있어 없앰) */
// 2027년 1월부터는 매달 구역을 받는다 (현장 월별 점검, 사용자 요청 2026-12-17). 그 전 달은 6·12월만
const zoneOn = () => { const m = S.month || ""; return /-(06|12)$/.test(m) || m >= "2027-01" };
const zoneKey = loc => `rm-zone-${S.month}-${loc}`;
const curZone = loc => store.get(zoneKey(loc), "");
function recentZones(loc) {
  const seen = new Set();
  return active().filter(e => e.loc === loc && e.zone).sort((a, b) => String(b.ts).localeCompare(String(a.ts)))
    .map(e => e.zone).filter(z => !seen.has(z) && seen.add(z));
}
/* 구역 키패드 띄우기. 입력 창 없이 떴을 때도 폰 뒤로가기로 키패드만 닫히게 '뒤로가기 한 칸'을 넣는다 (2026-12-28) */
function zonePad(opt) {
  if (typeof window.openZonePad !== "function") { toast("구역 키패드를 불러오지 못했습니다. 앱을 닫았다가 다시 열어 주세요."); return }
  window.openZonePad({ ...opt, onClose: () => { if (!sheet && !zl && sheetHist) { sheetHist = false; skipPop = true; history.back() } } });
  if (!sheet) pushSheetHist();
}
/* 구역 바꾸는 걸 잊는 실수 막기 (2026-12-28): 앱을 새로 열었거나 이 장소에 30분 넘게 안 넣었으면, 새로 넣을 때 "아직 구역 N인가요?"를 한 번 묻는다 */
try { history.scrollRestoration = "manual" } catch (_) { }  // 뒤로가기 한 칸을 되돌릴 때 화면이 튀지 않게
const ZONE_ASK_MS = 30 * 60 * 1000, zoneSeen = {};
const seeZone = loc => { zoneSeen[zoneKey(loc)] = Date.now() };
const zoneStale = loc => zoneOn() && !!curZone(loc) && Date.now() - (zoneSeen[zoneKey(loc)] || 0) > ZONE_ASK_MS;
function askZone(loc, thenSave) {
  hideAskZone();
  const z = curZone(loc);
  $("sheetRoot").insertAdjacentHTML("beforeend", `<div id="askZone"${thenSave ? ' data-save="1"' : ""}><div class="askclose-scrim"></div>
    <div class="askclose" role="alertdialog" aria-modal="true" aria-labelledby="askZ"><h4 id="askZ">아직 구역 <b class="askz">${esc(z)}</b>인가요?</h4>
      <p>${esc(locName(loc))} · 자리를 옮겼으면 구역을 바꿔 주세요.</p>
      <div class="bt"><button class="btn ghost" data-act="zchange">구역 바꾸기</button><button class="btn" data-act="zsame">네, ${esc(z)}</button></div></div></div>`);
  $("askZone").querySelector('[data-act="zsame"]').focus();
}
const hideAskZone = () => $("askZone")?.remove();
function pickZone(loc, cur, onOk) {
  zonePad({ title: "구역(TAG NO.) 정하기", place: `${locName(loc)} · ${monthLabel(S.month)}`, current: cur, recent: recentZones(loc), onOk });
}
function setZone(loc, z) {
  store.set(zoneKey(loc), z); seeZone(loc);
  if (sheet) sheet.dup = null;
  if (S.tab === "input") renderLockBar();
  if (sheet) drawSheet();
  toast(`${locName(loc)} 지금 구역: ${z}`);
}
function zoneBarHtml(loc) {
  const z = curZone(loc);
  return `<div class="zonebar${z ? "" : " empty"}"><span class="zl">지금 구역<small>TAG NO.</small></span><b class="zv">${z ? esc(z) : "아직 안 정함"}</b><button id="zoneBtn">${z ? "구역 바꾸기" : "구역 정하기"}</button>${z ? (() => { const l = zlOf(loc, z); return `<button class="zcnt" data-zl="open">이 구역에 넣은 것 ${l.length}건 · ${fmtInt(l.reduce((s, e) => s + e.qty, 0))}本<span>보기 ›</span></button>` })() : ""}</div>`;
}
/* 지금 구역에 넣은 것 보기 (2026-12-28 사용자 요청): 지금 장소의 지금 구역 것만, 먼저 넣은 순서대로. 입력자 이름은 넣지 않는다.
 * [구역 옮기기]는 이미 넣은 기록 한 건의 구역만 바꾼다 ('지금 구역'은 그대로). 고칠 수 있는 기록(canChange)에만 나온다 */
let zl = null;  // {loc, z}
const zlOf = (loc, z) => active().filter(e => e.loc === loc && (e.zone || "") === z).sort((a, b) => String(a.ts || "").localeCompare(String(b.ts || "")));
function openZl() { const z = curZone(S.loc); if (!z || sheet) return; zl = { loc: S.loc, z }; drawZl(); pushSheetHist() }
function closeZl() {
  if (!zl) return;
  zl = null; drawZl();
  if (sheetHist) { sheetHist = false; skipPop = true; history.back() }
}
function drawZl() {
  let el = $("zlRoot");
  if (!zl) { if (el) el.innerHTML = ""; return }
  if (!el) { el = document.createElement("div"); el.id = "zlRoot"; document.body.appendChild(el) }
  const list = zlOf(zl.loc, zl.z), top = el.querySelector(".sheet")?.scrollTop || 0;
  el.innerHTML = `<div class="scrim" data-zl="close"></div><div class="sheet" role="dialog" aria-modal="true" aria-label="이 구역에 넣은 것">
    <div class="grab" aria-hidden="true"></div>
    <div class="sheet-head"><div><h2>${esc(locName(zl.loc))} · 구역 <span class="zln">${esc(zl.z)}</span></h2><div class="zlm">다음 자리로 가기 전에 빠진 것이 없는지 보세요</div></div><button class="x" data-zl="close" aria-label="닫기">✕</button></div>
    <div class="zls">${list.length}건 · ${fmtInt(list.reduce((s, e) => s + e.qty, 0))}本<small>먼저 넣은 순서</small></div>
    ${list.map(e => { const it = entryItem(e); return `<div class="zrow"><button class="zi" data-zl="item" data-id="${esc(e.id)}"><span class="g">${esc(it ? grpLabel(it.grp) : "목록에 없는 품목")}</span><span class="n">${esc(it ? `${it.spec}${it.len ?? ""}` : entryLabel(e).replace(/^\[추가\] /, ""))}</span><span class="e">${esc(e.expr)} <small>· ${esc(fmtTime(e.ts).split(" ").pop())}</small></span></button>
      <span class="zq"><b>${fmtInt(e.qty)}</b>${canChange(e) ? `<button class="mv" data-zl="move" data-id="${esc(e.id)}">구역 옮기기</button>` : ""}</span></div>` }).join("") || `<div class="empty">이 구역에 아직 넣은 것이 없습니다.</div>`}
    <button class="btn zlok" data-zl="close">닫고 계속 입력</button></div>`;
  el.querySelector(".sheet").scrollTop = top;
}
function zlClick(t) {
  const act = t.dataset.zl;
  if (act === "open") { openZl(); return }
  if (act === "close") { closeZl(); return }
  const e = S.entries.find(x => x.id === t.dataset.id && !x.del);
  if (!zl || !e) return;
  if (act === "item") { closeZl(); e.r != null ? openSheet(e.r) : openSheet(null, { cname: e.custom?.name || "", clen: e.custom?.len ? String(e.custom.len) : "" }); return }
  if (act !== "move") return;
  const from = e.zone || "";
  zonePad({ title: "옮길 구역", place: `${entryLabel(e)} · ${fmtInt(e.qty)}本`, current: from, recent: recentZones(e.loc).filter(z => z !== from), onOk: z => {
    const now = S.entries.find(x => x.id === e.id && !x.del);  // 번호를 넣는 사이 바뀌었을 수 있어 다시 찾는다
    if (!now || !canChange(now)) { toast("이 기록은 옮길 수 없습니다"); return }
    if (!z || z === (now.zone || "")) return;
    editEntry(now, now.expr, now.qty, now.memo || "", z); renderAll();
    toast(`구역 ${from || "없음"} → ${z} 로 옮겼습니다`);
  } });
}
/* 구역별 실사표 인쇄 (print.js): 장소·구역마다 입력 한 건이 한 줄, 입력한 시간 순서대로, 입력식은 넣은 그대로 (사용자 요청 2026-12-01).
 * 같은 품목도 구역이 다르면 따로, 같은 구역에서 두 번 넣었으면 두 줄 */
function printZones() {
  if (typeof window.openZonePrint !== "function") { toast("인쇄 화면을 불러오지 못했습니다. 새로고침 후 다시 눌러 주세요."); return }
  const groups = new Map();  // "장소|구역" → [입력...]
  for (const e of active()) {
    const gk = e.loc + "|" + (e.zone || "");
    if (!groups.has(gk)) groups.set(gk, []);
    groups.get(gk).push(e);
  }
  const order = l => LOCS.findIndex(x => x.key === l);
  const sections = [...groups.entries()].map(([gk, list]) => {
    const [loc, zone] = gk.split("|");
    list.sort((a, b) => String(a.ts || "").localeCompare(String(b.ts || "")));
    const rows = list.map(e => {
      const it = entryItem(e);
      const name = it ? [grpLabel(it.grp), `${it.spec}${it.len ?? ""}`] : ["[추가품목]", `${e.custom?.name || ""}${e.custom?.len ? " × " + e.custom.len : ""}`];
      // 수량 옆에 중량(kg) — 단중×길이×수량, 단중을 모르는 추가품목은 빈칸 (사용자 요청 2026-12-09)
      return [fmtTime(e.ts), ...name, e.expr, fmtInt(e.qty), it ? fmt(weightOf(it, e.qty)) : ""];
    });
    // 입력자는 줄마다 쓰지 않고 구역 머리글 옆에 작게 (사용자 요청 2026-12-01)
    const s = sumOf(list);
    return { loc, locName: locName(loc), locOrder: order(loc), zone, first: list[0]?.ts || "", who: [...new Set(list.map(e => whoName(e.by)))].join(", "),
      rows, sum: s.rows, total: s.total };
  });
  // 장소 전체 합계: 장소 맨 뒤에 그 장소 모든 구역을 품목별로 합쳐서 (사용자 요청 2026-12-09)
  const locSum = {};
  for (const l of new Set(active().map(e => e.loc))) locSum[l] = sumOf(active().filter(e => e.loc === l));
  // 품목별로도 뽑는다 (2026-12-28 사용자 요청): 품목마다 장소·구역별 입력식. 입력자 이름은 넣지 않는다
  const items = active().map(e => {
    const it = entryItem(e), c = e.custom;
    return { loc: e.loc, locName: locName(e.loc), locOrder: order(e.loc), zone: e.zone || "", ts: e.ts, expr: e.expr, qty: e.qty,
      key: it ? "r" + it.r : "c" + (c?.name || "") + "|" + (c?.len || ""), ord: it ? it.r : 1e9, kg: it ? weightOf(it, e.qty) : null,
      grp: it ? grpLabel(it.grp) : "[추가품목]", name: it ? `${it.spec}${it.len ?? ""}` : `${c?.name || e.spec || ""}${c?.len ? " × " + c.len : ""}` };
  });
  window.openZonePrint({ items, title: SITE.title, month: monthLabel(S.month), headers: ["입력 시각", "품목군", "규격·길이", "입력식", "수량(本)", "중량(kg)"], numCols: [4, 5],
    widths: [12, 24, 20, 17, 10, 12], sum: { headers: ["품목군", "규격·길이", "건수", "합계(本)", "중량(kg)"], widths: [34, 28, 10, 13, 15], numCols: [2, 3, 4] }, locSum, sections });
}
/* 품목별 합계: 같은 품목을 여러 번 넣었으면 합쳐서 건수·수량·중량 (구역 표 아래, 장소 전체 합계에 씀, 2026-12-09) */
function sumOf(list) {
  const sm = new Map();
  for (const e of list) {
    const it = entryItem(e);
    const k = it ? "r" + it.r : "c" + (e.custom?.name || "") + "|" + (e.custom?.len || "");
    const x = sm.get(k) || { it, e, n: 0, qty: 0 }; x.n++; x.qty += e.qty; sm.set(k, x);
  }
  const rows = [...sm.values()].sort((a, b) => (a.it?.r ?? 1e9) - (b.it?.r ?? 1e9)).map(x => x.it
    ? [grpLabel(x.it.grp), `${x.it.spec}${x.it.len ?? ""}`, `${x.n}건`, fmtInt(x.qty), fmt(weightOf(x.it, x.qty))]
    : ["[추가품목]", `${x.e.custom?.name || ""}${x.e.custom?.len ? " × " + x.e.custom.len : ""}`, `${x.n}건`, fmtInt(x.qty), ""]);
  const kg = list.reduce((s, e) => s + weightOf(entryItem(e), e.qty), 0);
  return { rows, total: `합계 ${fmtInt(list.reduce((s, e) => s + e.qty, 0))}本 · ${fmt(kg)} kg` };
}
/* 입력마다 구역(TAG NO.)을 받는다 → 엑셀의 장소별 TAG NO. 칸 */
function editEntry(e, expr, qty, memo, zone, ver) {
  enqueue({ op: "edit", id: e.id, expr, qty, memo, zone, by: S.me, at: new Date().toISOString(), ...(ver ? { ver: true, from: S.ver[e.id]?.st === "고침" && S.ver[e.id].expr === e.expr ? S.ver[e.id].from : e.expr } : {}) });
  const zMoved = qty === e.qty && (zone || "") !== (e.zone || "");
  toast(!ver ? "수정했습니다 (이전 값은 내역에 남습니다)"
    : zMoved ? `구역을 옮겼습니다: ${e.zone || "없음"} → ${zone || "없음"} (현장이 넣은 값은 남습니다)`
    : `고쳤습니다: ${fmtInt(e.qty)} → ${fmtInt(qty)}本 (현장이 넣은 값은 남습니다)`);
}
function deleteEntry(e) {
  enqueue({ op: "del", id: e.id, by: S.me, at: new Date().toISOString() });
  toast("삭제했습니다 (기록은 남습니다)");
}

/* ---------- 구역 잠금·관리자 모드·담당자 지정 (대화창) ---------- */
/* 대기열에 두지 않고 바로 보낸다 (통신이 될 때만) */
let dlg = null;
function openDlg(kind, loc) { dlg = { kind, loc, err: "", busy: false }; drawDlg(); if (kind === "lock") loadMiss(loc); if (kind === "pins") loadPins() }
/* 잠그기 전 확인: 지난달 이 구역에 있었는데 이번 달에 아직 안 넣은 품목 */
async function loadMiss(loc) {
  await loadPrev();
  const prev = S.prevM, list = S.prev;
  if (!dlg || dlg.kind !== "lock" || dlg.loc !== loc) return;
  if (!list || !list.length) { dlg.miss = { none: true, prev }; drawDlg(); return }
  const now = new Set(active().filter(e => e.loc === loc && e.r != null).map(curKey));
  const byKey = new Map();
  for (const e of list) {
    if (e.del || e.loc !== loc || e.r == null || isHidden(e)) continue;
    const k = prevKey(e);
    if (now.has(k)) continue;
    byKey.set(k, { e, k, qty: (byKey.get(k)?.qty || 0) + Number(e.qty || 0) });
  }
  const items = [...byKey.values()].map(({ e, k, qty }) => {
    const it = S.items.find(i => curKey(i) === k);
    return { label: it ? itemLabel(it) : `${e.grp} ${e.spec}${e.len ?? ""}`, row: it ? it.r : null, qty, sort: it ? it.r : 1e9 };
  }).sort((a, b) => a.sort - b.sort);
  dlg.miss = { prev, items };
  drawDlg();
}
function closeDlg() { dlg = null; $("dlgRoot").innerHTML = "" }
function adminOff(msg) {
  S.admin = ""; store.set("rm-admin", ""); S.inb = null;
  if (msg) toast(msg);
  mergeAndRender(true);
}
/* 담당자 칸: 지금 화면에 있는 값을 지키면서 다시 그린다 */
function mgrInputs() {
  const v = {};
  MGR_ROWS.forEach(l => { const el = $("mgr-" + l.key); if (el) v[l.key] = el.value });
  return v;
}
function drawDlg() {
  if (!dlg) return;
  const name = locName(dlg.loc);
  const n = active().filter(e => e.loc === dlg.loc).length;
  const mon = S.month ? monthLabel(S.month) : "";
  let body, okLabel;
  if (dlg.kind === "lock") {
    const ms = dlg.miss;
    const missHtml = !ms ? `<p>지난달과 비교하는 중…</p>`
      : ms.none ? `<p>${esc(monthLabel(ms.prev))} 입력 자료가 없어 지난달과 비교하지 않았습니다.</p>`
      : !ms.items.length ? `<p class="ok">✓ ${esc(monthLabel(ms.prev))}에 ${esc(name)}에 있던 품목은 모두 입력했습니다.</p>`
      : `<p class="dupwarn">${esc(monthLabel(ms.prev))}에 ${esc(name)}에 있었는데 이번에 안 넣은 품목 ${ms.items.length}개</p>
         <p>정말 없는지 확인해 주세요. 누르면 그 품목 입력 창이 열립니다.</p>
         <div class="miss">${ms.items.map(x => `<button ${x.row != null ? `data-miss="${x.row}"` : "disabled"}><span>${esc(x.label)}</span><small>지난달 ${fmtInt(x.qty)}</small></button>`).join("")}</div>`;
    body = `<h2>${esc(name)} 입력을 마칠까요?</h2>
       <p>잠그면 ${esc(mon)} ${esc(name)}에는 누구도 입력·수정·삭제할 수 없습니다. 지금까지 입력 ${n}건은 그대로 남습니다.</p>
       ${missHtml}
       <p>다시 고치려면 관리자가 잠금을 풀어야 합니다.</p>`;
    okLabel = ms && !ms.none && ms.items.length ? "그래도 잠그기" : "잠그기";
  } else if (dlg.kind === "unlock") {
    body = `<h2>${esc(name)} 잠금 해제</h2><p>풀면 ${esc(name)} 담당자가 다시 입력·수정·삭제할 수 있습니다.</p>`;
    okLabel = "잠금 해제";
  } else if (dlg.kind === "admin") {
    body = `<h2>관리자 모드</h2><p>관리자 코드를 넣으면 모든 구역에 입력·수정·삭제하고, 잠금·해제와 구역 담당자 지정을 할 수 있습니다.</p>
       <input id="adminCode" type="password" inputmode="numeric" maxlength="12" placeholder="관리자 코드" autocomplete="off">`;
    okLabel = "켜기";
  } else if (dlg.kind === "pins") {
    if (dlg.saved) {
      body = `<h2>담당자 PIN을 저장했습니다</h2>
         <p>아래 PIN을 각자에게 따로 알려 주세요. 이 창을 닫으면 다시 볼 수 없습니다 (잊으면 새로 정하면 됩니다).</p>
         <div class="dlg-body">${Object.entries(dlg.saved).map(([n, p]) => `<div class="mgr-row"><label>${esc(n)}</label><b class="pinv">${esc(p)}</b></div>`).join("")}</div>`;
      okLabel = "닫기";
    } else {
      const names = dlg.has ? pinDlgNames() : [];
      const v = dlg.vals || {};
      body = `<h2>담당자 PIN</h2>
         <p>담당자는 로그인할 때 이름과 PIN을 넣어야 입력·수정·삭제·잠금을 할 수 있습니다. PIN은 숫자 4자리로 정해 각자에게 따로 알려 주세요. 한 번 정하면 다음 달에도 그대로 씁니다.</p>
         ${!dlg.has ? `<p>불러오는 중…</p>` : !names.length ? `<p>${esc(mon)} 구역 담당자를 먼저 지정해 주세요.</p>`
           : `<div class="dlg-body">${names.map((n, i) => { const has = dlg.has.includes(n); return `<div class="mgr-row"><label for="pin-${i}">${esc(n)}<small class="${has ? "" : "nopin"}">${has ? "PIN 있음" : "PIN 없음"}</small></label><input id="pin-${i}" data-pinname="${esc(n)}" value="${esc(v[n] || "")}" inputmode="numeric" maxlength="8" placeholder="${has ? "바꿀 때만" : "새 PIN"}" autocomplete="off"></div>` }).join("")}</div>
           <button class="linkbtn" data-dlg="autopin">PIN 없는 사람 자동으로 정하기</button>`}`;
      okLabel = "저장";
    }
  } else {
    const v = dlg.vals || Object.fromEntries(MGR_ROWS.map(l => [l.key, mgrsOf(l.key).join(", ")]));
    body = `<h2>${esc(mon)} 구역 담당자</h2>
       <p>담당자만 그 구역에 입력하고, 자기가 넣은 기록을 수정·삭제하고, 구역을 잠글 수 있습니다. 비워 둔 구역은 관리자만 입력합니다.</p>
       <p>앱에 등록한 이름과 똑같이 쓰고, 여러 명이면 쉼표(,)로 나눕니다.</p>
       <p><b>검증</b>에는 현장에서 세어 확인할 사람을 적습니다. 이름과 PIN만으로 [검증] 탭을 쓸 수 있습니다.</p>
       <div class="dlg-body">${MGR_ROWS.map(l => `<div class="mgr-row"><label for="mgr-${l.key}">${l.name}</label><input id="mgr-${l.key}" value="${esc(v[l.key] || "")}" placeholder="예: 김명언, 김윤석" autocomplete="off"></div>`).join("")}</div>
       <button class="linkbtn" data-dlg="prev">지난달 담당자 불러오기</button>`;
    okLabel = "저장";
  }
  $("dlgRoot").innerHTML = `
    <div class="scrim" data-dlg="close"></div>
    <div class="dlg" role="dialog" aria-modal="true">
      ${body}
      <div class="err">${esc(dlg.err)}</div>
      <div class="dlg-btns">${dlg.saved ? "" : `<button class="btn ghost" data-dlg="close">취소</button>`}
        <button class="btn" data-dlg="ok" ${dlg.busy ? "disabled" : ""}>${dlg.busy ? "처리 중…" : okLabel}</button></div>
    </div>`;
  $("adminCode")?.focus();
}
const DLG_ERR = {
  admin: "관리자 코드가 맞지 않습니다.", noadmin: "관리자 코드가 아직 설정되지 않았습니다. 구글 시트 스크립트 속성에 ADMIN_CODE를 넣어 주세요.",
  notmgr: "이 구역 담당자만 할 수 있습니다.", notver: "검증 담당자나 관리자만 할 수 있습니다.", action: "저장소가 아직 새 버전이 아닙니다. 관리자에게 문의해 주세요.",
  pin: "PIN이 맞지 않습니다.", nopin: "아직 내 PIN이 정해지지 않았습니다. 관리자에게 PIN을 받아 주세요.",
  wait: "여러 번 틀려서 잠시 막혔습니다. 15~30분 뒤 다시 해 주세요.", expr: "입력식이 올바르지 않습니다.",
};
/* 담당자 PIN 창: 그달 담당자 + 이미 PIN을 정한 사람 */
const pinDlgNames = () => [...new Set([...nameList(S.mgrs).map(n => n.name), ...(dlg.has || [])])].sort((a, b) => a.localeCompare(b, "ko"));
function pinInputs() {
  const v = {};
  document.querySelectorAll("[data-pinname]").forEach(el => { v[el.dataset.pinname] = el.value.trim() });
  return v;
}
const randPin = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 10000).padStart(4, "0");
async function loadPins() {
  try {
    const j = await apiPost({ action: "pins" });
    if (!dlg || dlg.kind !== "pins") return;
    if (j.ok === false) dlg.err = DLG_ERR[j.error] || `PIN 목록을 받지 못했습니다 (${j.error}).`;
    dlg.has = j.names || [];
  } catch { if (dlg) { dlg.err = "통신이 안 됩니다."; dlg.has = [] } }
  drawDlg();
}
async function loadPrevMgrs() {
  if (!dlg || dlg.busy) return;
  const prev = addMonth(S.month, -1);
  dlg.vals = mgrInputs(); dlg.busy = true; drawDlg();
  try {
    const j = await apiGet({ action: "mgrs", month: prev });
    if (!dlg) return;
    const m = j.mgrs || {};
    if (!Object.keys(m).length) dlg.err = `${monthLabel(prev)} 담당자가 없습니다.`;
    else { dlg.vals = Object.fromEntries(MGR_ROWS.map(l => [l.key, (m[l.key] || []).join(", ")])); dlg.err = "" }
  } catch { if (dlg) dlg.err = "통신이 안 됩니다." }
  if (dlg) { dlg.busy = false; drawDlg() }
}
async function submitDlg() {
  if (!dlg || dlg.busy) return;
  const { kind, loc } = dlg;
  let body;
  if (kind === "admin") {
    const code = ($("adminCode")?.value || "").trim();
    if (!code) { dlg.err = "코드를 넣어 주세요."; drawDlg(); return }
    body = { action: "admin", admin: code };
  } else if (kind === "mgrs") {
    dlg.vals = mgrInputs();
    const mgrs = Object.fromEntries(MGR_ROWS.map(l => [l.key, [...new Set(String(dlg.vals[l.key] || "").split(/[,，]/).map(s => s.trim()).filter(Boolean))]]));
    body = { action: "setmgrs", month: S.month, mgrs, by: S.me };
  } else if (kind === "pins") {
    if (dlg.saved) { closeDlg(); return }
    dlg.vals = pinInputs();
    const pins = Object.fromEntries(Object.entries(dlg.vals).filter(([, p]) => p));
    const bad = Object.keys(pins).filter(n => !/^\d{4,8}$/.test(pins[n]));
    if (bad.length) { dlg.err = `PIN은 숫자 4~8자리로 넣어 주세요: ${bad.join(", ")}`; drawDlg(); return }
    if (!Object.keys(pins).length) { dlg.err = "정하거나 바꿀 PIN을 넣어 주세요."; drawDlg(); return }
    body = { action: "pins", pins, by: S.me };
  } else {
    if (S.outbox.length) { dlg.err = "아직 보내지 못한 입력이 있습니다. 먼저 보낸 뒤 다시 해 주세요."; drawDlg(); flush(); return }
    body = { action: kind, month: S.month, loc, by: S.me };
  }
  dlg.busy = true; dlg.err = ""; drawDlg();
  let j;
  try { j = await apiPost(body) }
  catch { if (dlg) { dlg.busy = false; dlg.err = "통신이 안 됩니다. 연결된 곳에서 다시 해 주세요."; drawDlg() } return }
  if (!dlg) return;
  dlg.busy = false;
  if (j.ok === false) {
    dlg.err = DLG_ERR[j.error] || `처리하지 못했습니다 (${j.error}).`;
    if (kind !== "admin" && (j.error === "admin" || j.error === "noadmin") && S.admin) adminOff();
    drawDlg(); return
  }
  if (kind === "pins") { dlg.saved = body.pins; dlg.has = j.names || dlg.has; toast("PIN을 저장했습니다"); drawDlg(); return }
  closeDlg();
  if (kind === "admin") { S.admin = body.admin; store.set("rm-admin", S.admin); toast("관리자 모드를 켰습니다"); mergeAndRender(true); return }
  if (kind === "mgrs") {
    S.mgrs = j.mgrs || {}; store.set("rm-mgrs-" + S.month, S.mgrs);
    S.wv++; toast("구역 담당자를 저장했습니다"); mergeAndRender(true); refresh(); return
  }
  S.locks = j.locks || S.locks; S.wv++;
  store.set("rm-locks-" + S.month, S.locks);
  toast(kind === "lock" ? `${locName(loc)}을(를) 잠갔습니다` : `${locName(loc)} 잠금을 풀었습니다`);
  mergeAndRender(true);
  if (kind === "unlock" && S.rejected.some(op => opLoc(op) === loc)) toast("잠금 전에 저장하지 못한 입력이 있습니다. 위 안내에서 다시 보내기를 눌러 주세요.");
  refresh();
}
const opLoc = op => op.op === "add" ? op.entry.loc : (S.entries.find(e => e.id === op.id) || (S.rejected.find(o => o.op === "add" && o.entry.id === op.id) || {}).entry || {}).loc;

/* ---------- 처음 설정: 현장 코드 → 그달 담당자 명단에서 이름 고르기 ---------- */
/* 이름을 손으로 치면 담당자 명단과 한 글자만 달라도 입력이 막히므로, 명단에서 고르게 한다 */
let setup = null;
function openSetup(msg, keepCode) {
  setup = { step: 1, names: [], pick: "", manual: false, mon: "" };
  $("setup").hidden = false;
  $("setCode").value = msg && !keepCode ? "" : S.code;
  $("setPin").value = "";
  $("setErr").textContent = msg || "";
  drawSetup();
}
function drawSetup() {
  const two = setup.step === 2;
  $("setStep1").hidden = two; $("setStep2").hidden = !two; $("setBack").hidden = !two;
  $("setBtn").textContent = two ? "시작하기" : "다음";
  if (!two) return;
  $("setMon").textContent = setup.mon ? `(${monthLabel(setup.mon)} 담당자)` : "";
  $("setNames").innerHTML = setup.names.map(n => `<button type="button" class="nm" data-nm="${esc(n.name)}" aria-pressed="${!setup.manual && setup.pick === n.name}">${esc(n.name)}<small>${esc(n.locs.join(", "))}</small></button>`).join("")
    + `<button type="button" class="nm other" data-nm="" aria-pressed="${setup.manual}">${setup.names.length ? "명단에 없어요 (관리자 등) · 직접 입력" : "이름 직접 입력"}</button>`;
  $("setNameWrap").hidden = !setup.manual;
  $("setPinWrap").hidden = setup.manual || !setup.pick;  // 명단에서 고른 담당자는 PIN을 넣는다
}
/* 담당자 명단 → [{name, locs:[구역명]}] */
function nameList(mgrs) {
  const m = new Map();
  MGR_ROWS.forEach(l => (mgrs[l.key] || []).forEach(n => { if (!m.has(n)) m.set(n, []); m.get(n).push(l.name) }));
  return [...m].map(([name, locs]) => ({ name, locs })).sort((a, b) => a.name.localeCompare(b.name, "ko"));
}
async function getWith(code, params) {
  const u = new URL(API);
  Object.entries({ ...params, code }).forEach(([k, v]) => u.searchParams.set(k, v));
  return (await fetch(u, { cache: "no-store" })).json();
}
$("setupForm").addEventListener("submit", async ev => {
  ev.preventDefault();
  if (setup.step === 1) {
    const code = $("setCode").value.trim();
    if (!code) { $("setErr").textContent = "현장 코드를 넣어 주세요."; return }
    $("setBtn").disabled = true; $("setErr").textContent = "확인 중…";
    let mgrs = {}, mon = S.month, online = !!API;
    if (API) {
      try {
        const j = await getWith(code, { action: "list", month: S.month || "0000-00" });
        if (j.ok === false && (j.error === "code" || j.error === "wait")) {
          $("setBtn").disabled = false; $("setErr").textContent = j.error === "wait" ? DLG_ERR.wait : "현장 코드가 맞지 않습니다."; return
        }
        mgrs = j.mgrs || {};
        // 이번 달 담당자가 아직 없으면 지난달 명단을 보여준다
        if (!Object.keys(mgrs).length && S.month) {
          mon = addMonth(S.month, -1);
          mgrs = (await getWith(code, { action: "mgrs", month: mon })).mgrs || {};
        }
      } catch { online = false }  // 통신이 안 되면 이름을 직접 받고, 연결될 때 코드를 다시 확인한다
    }
    $("setBtn").disabled = false;
    setup.code = code; setup.step = 2; setup.mon = Object.keys(mgrs).length ? mon : "";
    setup.names = nameList(mgrs);
    setup.pick = setup.names.some(n => n.name === S.me) ? S.me : "";
    setup.manual = !setup.names.length;
    $("setName").value = setup.manual ? S.me : "";
    $("setErr").textContent = !online ? "통신이 안 되어 명단을 못 불러왔습니다. 이름을 직접 넣어 주세요."
      : !setup.names.length ? "아직 담당자가 정해지지 않았습니다. 이름을 직접 넣어 주세요." : "";
    drawSetup();
    return;
  }
  const name = setup.manual ? $("setName").value.trim() : setup.pick;
  if (!name) { $("setErr").textContent = setup.manual ? "이름을 넣어 주세요." : "이름을 골라 주세요."; return }
  // 담당자는 PIN 확인 (통신이 안 되면 일단 받아 두고, 보낼 때 저장소가 다시 확인한다)
  const pin = setup.manual ? "" : $("setPin").value.trim();
  if (!setup.manual) {
    if (!/^\d{4,8}$/.test(pin)) { $("setErr").textContent = "관리자에게 받은 PIN(숫자 4자리)을 넣어 주세요."; $("setPin").focus(); return }
    if (API) {
      $("setBtn").disabled = true; $("setErr").textContent = "확인 중…";
      let j = null;
      try { j = await postWith(setup.code, { action: "whoami", by: name, pin }) } catch {}
      $("setBtn").disabled = false;
      if (!setup) return;
      // "action": 저장소가 아직 예전 버전 (PIN 확인 없음)
      if (j && j.ok === false && j.error !== "action") { $("setErr").textContent = DLG_ERR[j.error] || `확인하지 못했습니다 (${j.error}).`; return }
    }
  }
  S.me = name; S.code = setup.code; S.pin = pin;
  store.set("rm-name", name); store.set("rm-code", setup.code); store.set("rm-pin", pin);
  $("setup").hidden = true; setup = null;
  S.sig = ""; flush(); refresh(); loadPrev(); renderAll();
});

/* ---------- 화면 ---------- */
function renderAll() { renderPending = false; renderLocBar(); renderBanners(); renderSync(); renderTab(); if (sheet && !sheet.dirty) drawPrev(); if (zl) drawZl() }
/* 저장·주기적 새로 받기로 바뀐 화면은 '손이 쉴 때' 그린다 (2026-12-17).
 * 품목 목록(290여 개)을 통째로 새로 그리는 동안(폰에서 0.1~0.3초) 손가락이 닿아 있던 버튼이 바뀌면 누른 게 사라졌다.
 * 그래서 화면에 손가락이 닿아 있거나 방금 뗐을 때(0.3초), 입력 창이 열려 있을 때는 알림줄만 고치고 나머지는 미룬다 */
let renderPending = false, renderTimer = null, ptrDown = 0, ptrAt = 0;
const handBusy = () => ptrDown > 0 || Date.now() - ptrAt < 300 || !!sheet;
function renderSoon() {
  if (!handBusy()) { renderAll(); return }
  renderPending = true; renderBanners(); renderSync();
  clearTimeout(renderTimer); renderTimer = setTimeout(renderLater, 350);
}
function renderLater() {
  if (!renderPending) return;
  if (handBusy()) { clearTimeout(renderTimer); renderTimer = setTimeout(renderLater, 350); return }
  renderAll();
}
document.addEventListener("pointerdown", () => { ptrDown++; ptrAt = Date.now() }, true);
["pointerup", "pointercancel"].forEach(t => document.addEventListener(t, () => { ptrDown = Math.max(0, ptrDown - 1); ptrAt = Date.now() }, true));
window.addEventListener("blur", () => { ptrDown = 0 });
function renderSync() {
  $("admBadge").hidden = !S.admin;
  const el = $("sync");
  if (!API) { el.textContent = "저장소 미설정"; el.className = "sync off"; return }
  if (S.online === false) { el.textContent = "오프라인"; el.className = "sync off"; return }
  const t = S.syncedAt;
  el.textContent = t ? `동기화 ${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}` : "연결 중";
  el.className = "sync";
}
const LOCK_SVG = `<svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="7" width="10" height="7.5" rx="1.5" fill="currentColor"/><path d="M5.2 7V5a2.8 2.8 0 0 1 5.6 0v2" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>`;
function renderLocBar() {
  const { byLocCount } = tallies();
  $("locBar").hidden = S.tab === "all";  // 전체 탭은 구역과 상관없이 모두 보여준다
  const cnt = k => { if (S.tab !== "ver") return byLocCount[k] || 0; const c = verCount(active().filter(e => e.loc === k)); return `${c.done}/${c.n}` };
  const ver = S.tab === "ver";
  if (ver && VER_SKIP.has(S.loc)) { S.loc = verLocs()[0].key; S.vz = null }  // 검증 탭에는 야적장이 없다 (폰에 기억한 장소는 그대로)
  $("locBar").innerHTML = (ver ? verLocs() : LOCS).map(l =>
    `<button class="loc${isLocked(l.key) ? " locked" : ""}" data-loc="${l.key}" aria-pressed="${S.loc === l.key}">${isLocked(l.key) ? LOCK_SVG : ""}${l.name}<small>${cnt(l.key)}</small></button>`).join("");
}
function renderBanners() {
  const b = [];
  if (!API) b.push(`<div class="banner warn"><span>저장소 주소가 설정되지 않았습니다. 지금 입력은 이 폰에만 보관됩니다.</span></div>`);
  else if (S.outbox.length) b.push(S.sending
    ? `<div class="banner warn"><span>보내는 중… <b>${S.outbox.length}건</b> 남음 (앱을 켜 둔 채 기다려 주세요)</span><button id="retry" disabled>보내는 중</button></div>`
    : `<div class="banner warn"><span>아직 보내지 못한 입력 ${S.outbox.length}건 (이 폰에 보관 중, 연결되면 자동 전송)</span><button id="retry">지금 보내기</button></div>`);
  const errN = S.rejected.filter(op => op.why).length;  // 잠금·담당 문제가 아니라 시트 오류로 못 보낸 것
  if (offMonth()) b.unshift(`<div class="banner month"><span>지금 <b>${esc(monthLabel(S.month))}</b>을 보고 있습니다. 이번 실사는 <b>${esc(monthLabel(nowMonth()))}</b>입니다.</span><button id="goMonth">${esc(monthLabel(nowMonth()).replace(/^\d+년 /, ""))}로 가기</button></div>`);
  if (S.rejected.length) b.push(`<div class="banner warn"><span>${errN === S.rejected.length ? "저장소 오류로" : errN ? "잠금·담당 문제나 저장소 오류로" : "잠긴 구역이거나 담당 구역이 아니라"} 저장하지 못한 입력 ${S.rejected.length}건 (${[...new Set(S.rejected.map(op => locName(opLoc(op))).filter(Boolean))].join(", ")}). ${errN === S.rejected.length ? "이 폰에 보관 중입니다. 잠시 뒤 다시 보내세요." : "잠금 해제·담당자 지정 후 다시 보내세요."}</span><button id="resend">다시 보내기</button><button id="dropRej">${S.dropRej ? "버리기 확인" : "버리기"}</button></div>`);
  $("banners").innerHTML = b.join("");
}
/* 입력·입력 내역 탭 위의 구역 잠금 줄 */
const mgrText = loc => mgrsOf(loc).length ? `담당 ${mgrsOf(loc).join(", ")}` : "담당자 미지정";
function renderLockBar() {
  const name = locName(S.loc), lk = S.locks[S.loc];
  const html = lk
    ? `<div class="lockbar locked"><span>${LOCK_SVG}<b>${esc(name)} 잠김</b> · ${esc(whoName(lk.by))} ${fmtTime(lk.at)} · 입력·수정·삭제 불가${S.admin ? "" : " (해제는 관리자)"}</span>${S.admin ? `<button id="unlockBtn">잠금 해제</button>` : ""}</div>`
    : `<div class="lockbar"><span>${esc(name)} 입력 ${active().filter(e => e.loc === S.loc).length}건 · ${esc(mgrText(S.loc))}${canWrite(S.loc) ? "" : " · 보기만 가능"}</span>${canWrite(S.loc) ? `<button id="lockBtn">입력 완료 · 잠그기</button>` : ""}</div>`;
  $("lockBar1").innerHTML = html + (zoneOn() && !lk && canWrite(S.loc) ? zoneBarHtml(S.loc) : ""); $("lockBar2").innerHTML = html;
}
function renderTab() {
  $("tab-ver").hidden = !canVerify();
  if (S.tab === "ver" && !canVerify()) { S.tab = "input"; renderLocBar() }
  for (const t of ["input", "log", "ver", "all"]) {
    $("tab-" + t).setAttribute("aria-selected", S.tab === t);
    $("view-" + t).hidden = S.tab !== t;
  }
  $("locBar").hidden = S.tab === "all";
  if (S.tab !== "all") renderLockBar();
  if (S.tab === "input") renderItems();
  if (S.tab === "log") renderLog();
  if (S.tab === "ver") { if (typeof window.renderVerify === "function") window.renderVerify(); else $("verView").innerHTML = `<div class="empty">검증 화면을 불러오지 못했습니다. 앱을 닫았다가 다시 열어 주세요.</div>` }
  if (S.tab === "all") {
    $("seg-cmp").hidden = !S.admin;  // 비교(지난달·입고)는 관리자만
    if (!S.admin && S.allView === "cmp") S.allView = "items";
    for (const v of ["items", "log", "cmp", "sum"]) {
      $("seg-" + v).setAttribute("aria-pressed", S.allView === v);
      $("all-" + v).hidden = S.allView !== v;
    }
    if (S.allView === "items") renderAllItems();
    if (S.allView === "log") renderAllLog();
    if (S.allView === "cmp") renderCmp();
    if (S.allView === "sum") renderSum();
  }
}
/* 비교 (관리자): 품목별 지난달·이번 달 수량과 차이 (차이 큰 순). 목록에 없는 품목은 비교하지 않는다.
 * 필터: 차이 큰 것 / 입고 품목 / 전체. 앱 품목에 대응 안 된 입고는 아래에 따로 보여준다.
 * 모든 장소로 볼 때 이번 달 입고 자료가 있으면 "지난달 + 입고" 와 비교한다 (입고는 구역 구분이 없다).
 * 지난달에 야적장2 기록이 없으면(9월처럼 야적장에 같이 적은 달) 야적장·야적장2 를 합쳐 비교한다. */
function renderCmp() {
  const el = $("cmpView");
  if (!S.cat) return;
  const pm = addMonth(S.month, -1), mon = `${Number(S.month.split("-")[1])}월`;
  if (S.prev == null) { el.innerHTML = `<div class="empty">${esc(monthLabel(pm))} 입력을 불러오는 중입니다.</div>`; return }
  if (!S.prev.length) { el.innerHTML = `<div class="empty">${esc(monthLabel(pm))} 입력 자료가 없어 비교할 수 없습니다.</div>`; return }
  const add = (m, k, q) => m.set(k, (m.get(k) || 0) + q);
  const prevLive = S.prev.filter(e => !e.del);
  const yardMerged = !prevLive.some(e => e.loc === "M") && active().some(e => e.loc === "M");
  const lk = l => yardMerged && (l === "I" || l === "M") ? "IM" : l;
  const lname = k => k === "IM" ? "야적장+야적장2" : locName(k);
  // 구역별 합계 (위 표)
  const locList = yardMerged ? ["IM", ...LOCS.map(l => l.key).filter(k => k !== "I" && k !== "M")] : LOCS.map(l => l.key);
  const locRows = locList.map(k => ({ k,
    p: prevLive.filter(e => lk(e.loc) === k).reduce((s, e) => s + Number(e.qty || 0), 0),
    c: active().filter(e => lk(e.loc) === k).reduce((s, e) => s + e.qty, 0) }));
  const tp = locRows.reduce((s, x) => s + x.p, 0), tc = locRows.reduce((s, x) => s + x.c, 0);
  // 품목별 (고른 구역만). 입고는 모든 장소로 볼 때만 더한다
  const loc = S.cloc ? lk(S.cloc) : "";
  const inLoc = e => !loc || lk(e.loc) === loc;
  const useInb = !loc && !!(S.inb && S.inb.month === S.month && S.inb.rows && S.inb.rows.length);
  const cur = new Map(), pv = new Map(), inb = new Map();
  for (const e of active()) if (e.r != null && inLoc(e)) add(cur, curKey(e), e.qty);
  for (const e of prevLive) if (e.r != null && inLoc(e) && !isHidden(e)) add(pv, prevKey(e), Number(e.qty || 0));
  if (useInb) for (const x of S.inb.rows) if (x.grp) add(inb, curKey(x), x.qty);
  const ti = [...inb.values()].reduce((s, q) => s + q, 0);
  const byKey = new Map(S.items.map(i => [curKey(i), i]));
  const words = S.cq.toLowerCase().replace(/×/g, "x").split(/\s+/).filter(Boolean);
  const all = [...new Set([...cur.keys(), ...pv.keys(), ...inb.keys()])].map(k => {
    const [base, row] = k.split("#"), it = byKey.get(k), [grp, spec, len] = base.split("|");
    const p = pv.get(k) || 0, i = inb.get(k) || 0, c = cur.get(k) || 0, x = p + i;
    return { grp, label: `${spec}${len}${row ? ` (행 ${row})` : ""}`, hay: (it ? it.hay : `${grpLabel(grp)} ${spec} ${len} ${spec}${len}`.toLowerCase().replace(/×/g, "x")), p, i, c, x, d: c - x, big: bigDiff(x, c), ord: it ? it.r : 1e9 };
  }).filter(x => !words.length || words.every(w => x.hay.includes(w)));
  // 위 필터(차이 큰 것/입고 품목/전체)로 고른 뒤, 아래 필터로 + (실사가 많음) / − (실사가 적음) 를 나눈다
  const picked = all.filter(x => S.cfilt === "all" || (S.cfilt === "in" ? x.i > 0 : x.big));
  const nPlus = picked.filter(x => x.d > 0).length, nMinus = picked.filter(x => x.d < 0).length;
  $("cs-all").textContent = `± 모두 ${picked.length}`; $("cs-plus").textContent = `+ 실사가 많음 ${nPlus}`; $("cs-minus").textContent = `− 실사가 적음 ${nMinus}`;
  // 정렬: 차이 큰 순, 또는 집계표 품목 순(품목군 제목 줄을 넣는다)
  const rows = picked.filter(x => S.csign === "all" || (S.csign === "plus" ? x.d > 0 : x.d < 0))
    .sort(S.corder === "item" ? (a, b) => a.ord - b.ord || a.label.localeCompare(b.label) : (a, b) => Math.abs(b.d) - Math.abs(a.d));
  const ncol = 5;  // 품목·전월·(입고 또는 비율)·이번·차이
  let lastGrp = null;
  const grpRow = x => {
    if (S.corder !== "item" || x.grp === lastGrp) return "";
    lastGrp = x.grp;
    return `<tr class="grprow"><td colspan="${ncol}">${esc(grpLabel(x.grp))}</td></tr>`;
  };
  const unmatched = useInb ? S.inb.rows.filter(x => !x.grp) : [];
  const emptyMsg = picked.length ? (S.csign === "plus" ? "실사가 더 많은 품목이 없습니다." : "실사가 더 적은 품목이 없습니다.") : S.cfilt === "in" ? (useInb ? "조건에 맞는 입고 품목이 없습니다." : "입고 품목은 '모든 장소'로 볼 때, 그달 입고 자료가 있을 때만 볼 수 있습니다.")
    : S.cfilt === "big" ? "차이가 큰 품목이 없습니다." : "조건에 맞는 품목이 없습니다.";
  const sign = d => (d > 0 ? "+" : "") + fmtInt(d);
  const ratio = x => x.x && x.c ? `${Math.round(x.c / x.x * 100)}%` : x.c ? "신규" : "없음";
  const inbNote = loc ? "구역을 고르면 입고 없이 비교합니다 (입고는 구역 구분이 없음)."
    : useInb ? `${mon} 입고를 더해 '지난달 + 입고'와 비교합니다.`
    : S.inb && S.inb.month === S.month && !S.inb.err ? `${mon} 입고 자료가 아직 없어 입고 없이 비교합니다.` : "입고 자료를 불러오는 중이거나 받지 못해 입고 없이 비교합니다.";
  el.innerHTML = `
    <div class="tbl"><table>
      <thead><tr><th>장소</th><th>${esc(monthLabel(pm))}</th><th>이번 달</th><th>차이</th></tr></thead>
      <tbody>${locRows.map(x => `<tr><td>${esc(lname(x.k))}</td><td>${fmtInt(x.p)}</td><td>${fmtInt(x.c)}</td><td>${sign(x.c - x.p)}</td></tr>`).join("")}</tbody>
      <tfoot><tr><td>계</td><td>${fmtInt(tp)}</td><td>${fmtInt(tc)}</td><td>${sign(tc - tp)}</td></tr>
        ${useInb ? `<tr><td>+ ${mon} 입고</td><td>${fmtInt(ti)}</td><td></td><td></td></tr><tr><td>입고 반영</td><td>${fmtInt(tp + ti)}</td><td>${fmtInt(tc)}</td><td>${sign(tc - tp - ti)}</td></tr>` : ""}</tfoot>
    </table></div>
    <p class="cmpnote">${inbNote}${yardMerged ? ` ${esc(monthLabel(pm))}에는 야적장2를 따로 적지 않아 야적장+야적장2로 합쳐 비교합니다.` : ""}
      자릿수 실수처럼 크게 튄 값을 찾는 용도입니다. '차이 큰 것' = ${useInb ? "지난달+입고" : "전월"}의 2배 이상·절반 이하, 새로 생겼거나 빠진 품목${loc ? "" : " (모든 장소 합계 기준)"}. ${all.filter(x => x.big).length}개 / 전체 ${all.length}개.</p>
    ${rows.length ? `<div class="tbl"><table>
      <thead><tr><th>품목${loc ? ` (${esc(lname(loc))})` : ""}</th><th>전월</th>${useInb ? "<th>입고</th>" : ""}<th>이번</th><th>차이</th>${useInb ? "" : "<th>비율</th>"}</tr></thead>
      <tbody>${rows.slice(0, 400).map(x => `${grpRow(x)}<tr><td class="itm">${esc(x.label)}${S.corder === "item" ? "" : `<small>${esc(grpLabel(x.grp))}</small>`}</td><td>${x.p ? fmtInt(x.p) : "–"}</td>${useInb ? `<td>${x.i ? fmtInt(x.i) : "–"}</td>` : ""}<td>${x.c ? fmtInt(x.c) : "–"}</td><td class="${x.big ? "big" : ""}">${sign(x.d)}</td>${useInb ? "" : `<td class="${x.big ? "big" : ""}">${ratio(x)}</td>`}</tr>`).join("")}</tbody>
    </table></div>` : `<div class="empty">${emptyMsg}</div>`}
    ${useInb ? `<p class="cmpnote">입고 자료: ${S.inb.at ? fmtTime(S.inb.at) + " 반영" : ""}. 차이가 마이너스면 그만큼 쓴 것(불출), <b class="dupwarn">플러스</b>면 입고·지난달 실사 누락이나 입력 실수일 수 있습니다.</p>` : ""}
    ${unmatched.length ? `<div class="card"><h2>앱 품목에 대응 안 된 입고 ${unmatched.length}종 · ${fmtInt(unmatched.reduce((s, x) => s + x.qty, 0))}本</h2>
      <p>입고_품목대응표.csv 에 앱 품목을 적어 주면 다음 반영부터 비교에 들어갑니다.</p>
      ${unmatched.map(x => `<p>${esc(x.src || x.spec)} · ${fmtInt(x.qty)}本</p>`).join("")}</div>` : ""}`;
}
function renderItems() {
  if (!S.cat) return;
  const { byItemLoc, byItem } = tallies();
  const words = S.q.toLowerCase().replace(/×/g, "x").split(/\s+/).filter(Boolean);
  // 관리자가 이 구역에서 숨긴 품목: 이미 입력이 있거나 검색할 때만 보인다
  const nHidden = S.items.filter(it => hiddenAt(it, S.loc)).length;
  const rows = S.items.filter(it => {
    if (S.grp && it.grp !== S.grp) return false;
    if (words.length && !words.every(w => it.hay.includes(w))) return false;
    const hasHere = byItemLoc.has(`${it.r}|${S.loc}`);
    if (!hasHere && !words.length && hiddenAt(it, S.loc)) return false;
    if (S.filt === "todo" && hasHere) return false;
    if (S.filt === "done" && !hasHere) return false;
    return true;
  });
  const hideNote = nHidden ? `<div class="hidenote">${esc(locName(S.loc))}에 없는 품목 ${nHidden}개는 목록에서 숨겼습니다. 검색하면 나옵니다.</div>` : "";
  const custHtml = customListHtml(words);
  if (!rows.length) { $("itemList").innerHTML = hideNote + (custHtml || `<div class="empty">조건에 맞는 품목이 없습니다.<br>목록에 없는 품목이면 아래 [목록에 없는 품목 입력]을 쓰세요.</div>`); return }
  const grpCount = {}, grpDone = {};
  for (const it of rows) {
    grpCount[it.grp] = (grpCount[it.grp] || 0) + 1;
    if (byItemLoc.has(`${it.r}|${S.loc}`)) grpDone[it.grp] = (grpDone[it.grp] || 0) + 1;
  }
  let html = hideNote, g = null;
  for (const it of rows) {
    if (it.grp !== g) {
      if (g !== null) html += `</div></section>`;
      g = it.grp;
      html += `<section><div class="grp"><span>${esc(grpLabel(g))}</span><small>${grpDone[g] || 0}/${grpCount[g]}</small></div><div class="list">`;
    }
    const hidTag = hiddenAt(it, S.loc) ? `<span class="hidtag">${esc(locName(S.loc))} 목록에서 숨김</span>` : "";
    const hasHere = byItemLoc.has(`${it.r}|${S.loc}`);
    const here = byItemLoc.get(`${it.r}|${S.loc}`) || 0;
    const all = byItem.get(it.r) || 0;
    // 지난달 수량은 이번 수량과 헷갈리지 않게 왼쪽 아래 줄에 따로 꼬리표로 보여주고, 크게 다르면 주황색으로
    const pv = prevQty(it, S.loc);
    const pvTag = pv == null ? "" : `<span class="pvtag${hasHere && bigDiff(pv, here) ? " big" : ""}">지난달 ${pv ? fmtInt(pv) : "없음"}</span>`;
    html += `<button class="item${hasHere ? " done" : ""}" data-row="${it.r}">
      <span class="spec">${specHtml(it)}</span>
      <span class="qty${hasHere ? "" : " zero"}">${hasHere ? fmtInt(here) : "–"}<small>${all && all !== here ? "전체 " + fmtInt(all) : locName(S.loc)}</small></span>
      <span class="meta">${hidTag}${pvTag}${S.admin ? itemMeta(it) : ""}</span>
    </button>`;
  }
  $("itemList").innerHTML = html + `</div></section>` + custHtml;
}
/* 이 장소에 [목록에 없는 품목 입력]으로 넣은 품목 (2026-12-18): 목록 맨 아래에 이름·길이별 한 줄. 누르면 고치기·지우기 */
const custKey = (name, len) => `${String(name || "").trim()}|${Number(len) || ""}`;
function customListHtml(words) {
  if (S.grp || S.filt === "todo") return "";
  const g = new Map();
  for (const e of active()) {
    if (e.r != null || !e.custom || e.loc !== S.loc) continue;
    if (words.length && !words.every(w => entryLabel(e).toLowerCase().replace(/×/g, "x").includes(w))) continue;
    const k = custKey(e.custom.name, e.custom.len);
    if (!g.has(k)) g.set(k, { name: e.custom.name, len: e.custom.len, qty: 0, n: 0 });
    const x = g.get(k); x.qty += e.qty; x.n++;
  }
  if (!g.size) return "";
  S.custList = [...g.values()];
  return `<section><div class="grp"><span>목록에 없는 품목</span><small>${g.size}</small></div><div class="list">${S.custList.map((x, i) => `
    <button class="item done" data-cust="${i}"><span class="spec">${esc(x.name)}${x.len ? `<small class="len">×${x.len}</small>` : ""}</span>
      <span class="qty">${fmtInt(x.qty)}<small>${esc(locName(S.loc))}${x.n > 1 ? ` · ${x.n}건` : ""}</small></span>
      <span class="meta"><span class="pvtag">추가 품목 · 엑셀 '추가품목(모바일)' 시트</span></span></button>`).join("")}</div></section>`;
}
function fmtTime(ts) {
  const t = new Date(ts);
  return isNaN(t) ? "" : `${t.getMonth() + 1}/${t.getDate()} ${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
}
/* 입력 내역: 구역 탭은 고른 구역만, 전체 탭은 모든 구역 (장소 고르기 가능) */
function renderLog() { drawLog("logList", S.lq, S.showDel, S.loc, `${esc(locName(S.loc))}에 아직 입력이 없습니다.<br>[입력] 탭에서 품목을 눌러 수량을 넣으면 여기에 시간순으로 쌓입니다.`) }
function renderAllLog() { drawLog("allLogList", S.aq, S.showDelA, S.lloc, "아직 입력이 없습니다.") }
function drawLog(target, q, showDel, loc, emptyMsg) {
  const w = q.toLowerCase();
  const list = S.entries
    .filter(e => showDel || !e.del)
    .filter(e => !loc || e.loc === loc)
    .filter(e => !w || `${entryLabel(e)} ${e.memo || ""} ${e.zone ? "구역" + e.zone + " " + e.zone : ""} ${whoName(e.by)} ${e.expr}`.toLowerCase().includes(w))
    .sort((a, b) => String(b.ts || "").localeCompare(String(a.ts || "")));
  if (!S.loaded) { $(target).innerHTML = `<div class="empty">입력 내역을 불러오는 중입니다.</div>`; return }
  if (!list.length) { $(target).innerHTML = `<div class="empty">${w ? "검색에 맞는 입력이 없습니다." : emptyMsg}</div>`; return }
  const total = list.filter(e => !e.del).reduce((s, e) => s + e.qty, 0);
  $(target).innerHTML = `<div class="logsum">${list.filter(e => !e.del).length}건 · ${fmtInt(total)}本</div>` + list.map(e => {
    const hist = (e.edits || []).map(x => `${esc(x.expr)}→`).join("");
    return `<div class="entry${e.del ? " del" : ""}">
      <span class="what"><span class="tag">${esc(locName(e.loc))}</span> ${esc(entryLabel(e))}</span>
      <span class="how">${fmtInt(e.qty)}本<small>${esc(e.expr)}</small></span>
      <span class="who"><span>${fmtTime(e.ts)}</span><span>${esc(whoName(e.by))}</span>${e.zone ? `<span>구역 ${esc(e.zone)}</span>` : ""}${e.memo ? `<span>메모: ${esc(e.memo)}</span>` : ""}
        ${e.del || !S.ver[e.id] ? "" : verState(e) === "redo" ? `<span class="tag edit">검증 뒤 바뀜</span>` : `<span class="tag vok">검증 ${esc(verState(e))} · ${esc(S.ver[e.id].by)}</span>`}
        ${e.pending ? `<span class="tag edit">전송 대기</span>` : ""}
        ${e.edits?.length ? `<span class="tag edit">수정 ${e.edits.length}회: ${hist}${esc(e.expr)}</span>` : ""}
        ${e.del ? `<span class="tag delt">삭제됨 · ${esc(whoName(e.delBy))}</span>` : ""}</span>
    </div>`;
  }).join("");
}
/* 전체 입력값: 품목별로 구역마다 들어간 수량과 합계 (보기 전용) */
function renderAllItems() {
  if (!S.cat) return;
  const { byItemLoc, byItem } = tallies();
  const words = S.iq.toLowerCase().replace(/×/g, "x").split(/\s+/).filter(Boolean);
  const rows = S.items.filter(it => (S.allFilt === "all" || byItem.has(it.r)) && (!words.length || words.every(w => it.hay.includes(w))));
  const customs = active().filter(e => e.r == null && (!words.length || words.every(w => entryLabel(e).toLowerCase().replace(/×/g, "x").includes(w))));
  if (!rows.length && !customs.length) { $("allItemList").innerHTML = `<div class="empty">${S.allFilt === "done" && !words.length ? "아직 입력된 품목이 없습니다." : "조건에 맞는 품목이 없습니다."}</div>`; return }
  const cell = (r, l) => { const v = byItemLoc.get(`${r}|${l.key}`); return v == null ? "" : `<span class="lq"><i>${l.name}</i>${fmtInt(v)}</span>` };
  let html = "", g = null;
  for (const it of rows) {
    if (it.grp !== g) {
      if (g !== null) html += `</div></section>`;
      g = it.grp;
      html += `<section><div class="grp"><span>${esc(grpLabel(g))}</span></div><div class="list">`;
    }
    const all = byItem.get(it.r);
    html += `<div class="item ro${all ? " done" : ""}">
      <span class="spec">${specHtml(it)}</span>
      <span class="qty${all ? "" : " zero"}">${all ? fmtInt(all) : "–"}<small>${all ? "합계" : ""}</small></span>
      <span class="locq">${LOCS.map(l => cell(it.r, l)).join("")}</span>
    </div>`;
  }
  if (g !== null) html += `</div></section>`;
  if (customs.length) html += `<section><div class="grp"><span>목록에 없는 품목</span></div><div class="list">${customs.map(e => `
    <div class="item ro done"><span class="spec">${esc(entryLabel(e))}</span><span class="qty">${fmtInt(e.qty)}<small>${esc(locName(e.loc))}</small></span></div>`).join("")}</div></section>`;
  $("allItemList").innerHTML = html;
}
function renderSum() {
  const act = active();
  const per = LOCS.map(l => {
    const es = act.filter(e => e.loc === l.key);
    return { l, n: es.length, items: new Set(es.map(e => e.r ?? "c" + e.id)).size,
      qty: es.reduce((s, e) => s + e.qty, 0), wt: es.reduce((s, e) => s + weightOf(entryItem(e), e.qty), 0) };
  });
  const tot = per.reduce((a, p) => ({ n: a.n + p.n, qty: a.qty + p.qty, wt: a.wt + p.wt }), { n: 0, qty: 0, wt: 0 });
  const touched = new Set(act.filter(e => e.r != null).map(e => e.r)).size;
  const customs = act.filter(e => e.r == null).length;
  const vc = k => { if (k && VER_SKIP.has(k)) return "-"; const c = verCount(act.filter(e => !VER_SKIP.has(e.loc) && (!k || e.loc === k))); return `${c.done}/${c.n}` };
  const nLocked = LOCS.filter(l => isLocked(l.key)).length;
  $("sumView").innerHTML = `
    <div class="tbl"><table>
      <thead><tr><th>장소</th><th>담당자</th><th>입력 건</th><th>품목 수</th><th>수량(本)</th><th>중량(kg)</th>${canVerify() ? "<th>검증</th>" : ""}<th>상태</th></tr></thead>
      <tbody>${per.map(p => `<tr><td>${p.l.name}</td><td>${esc(mgrsOf(p.l.key).join(", ") || "-")}</td><td class="num">${p.n}</td><td class="num">${p.items}</td><td class="num">${fmtInt(p.qty)}</td><td class="num">${fmt(p.wt)}</td>${canVerify() ? `<td class="num">${vc(p.l.key)}</td>` : ""}<td>${isLocked(p.l.key) ? `<span class="tag lk">${LOCK_SVG}잠김</span>` : `<span class="tag">입력 중</span>`}</td></tr>`).join("")}</tbody>
      <tfoot><tr><td>계</td><td></td><td class="num">${tot.n}</td><td class="num">${touched}</td><td class="num">${fmtInt(tot.qty)}</td><td class="num">${fmt(tot.wt)}</td>${canVerify() ? `<td class="num">${vc()}</td>` : ""}<td>${nLocked}/${LOCS.length} 잠김</td></tr></tfoot>
    </table></div>
    <div class="card">
      <h2>구역별·품목별 실사표 인쇄</h2>
      <p>장소 → 구역별로 입력값을 표로 뽑습니다(같은 품목도 구역이 다르면 따로). 열린 창 위의 <b>[품목별]</b>을 누르면 한 품목이 어느 구역에 몇 本씩 있는지 입력식과 같이 나옵니다. 반기 회계법인 실사 때 꼬리표 대신 대조용으로 씁니다. PC에서 열면 깔끔하게 인쇄되고 PDF로도 저장됩니다.</p>
      <button class="btn" id="zonePrintBtn">구역별 실사표 열기</button>
    </div>
    <div class="card">
      <h2>PC 엑셀에 반영하기</h2>
      <p>입력은 구글 시트에 바로 저장됩니다. 조사가 끝나면 관리자가 아래 <b>[엑셀로 받기]</b>에서 그달 원자재집계 파일을 고르면 장소별 수량 칸에 계산식 그대로(예: =400*7+334) 넣은 새 파일을 받을 수 있습니다.</p>
      <p>품목 목록: ${esc(monthLabel(S.cat.month))} 집계표 기준${S.cat.month !== S.month ? " (그달 집계표가 아직 없어 이전 달 목록을 씁니다)" : ""}.</p>
      <p>전체 품목 ${S.items.length}개 중 ${touched}개 입력됨${customs ? ` · 추가품목 ${customs}건(별도 시트로 정리)` : ""}.</p>
    </div>
    ${S.admin ? `<div class="card">
      <h2>관리자</h2>
      <p>${esc(monthLabel(S.month))} 구역 담당자를 정합니다. 담당자는 달마다 따로 정하고, 정하지 않은 구역은 관리자만 입력합니다.</p>
      <button class="btn" id="mgrBtn">구역 담당자 지정</button>
      <button class="btn" id="pinBtn">담당자 PIN 정하기</button>
      <button class="btn" id="visBtn">구역별 품목·길이</button>
      <button class="btn ghost" id="adminOffBtn">관리자 모드 끄기</button>
    </div>
    <div class="card">
      <h2>재공품 화면</h2>
      <p>위 [재공품 →] 버튼과 재공품 입력 화면을 이 공장 모든 폰에서 ${wipOn() ? "<b>쓰고 있습니다</b>" : "<b>쓰지 않습니다</b> (버튼이 안 보입니다)"}. 끄더라도 이미 넣은 재공품 기록은 그대로 남습니다.</p>
      <button class="btn${wipOn() ? " ghost" : ""}" id="wipOptBtn" data-on="${wipOn() ? "off" : "on"}">${wipOn() ? "재공품 화면 끄기" : "재공품 화면 켜기"}</button>
    </div>
    ${xlCardHtml()}` : ""}
    <div class="card">
      <h2>이 폰 설정</h2>
      <p>입력자: <b>${esc(S.me || "-")}</b>${S.admin ? " · <b>관리자 모드</b>" : ""}</p>
      <p>${S.admin ? "모든 구역에 입력·수정·삭제하고 잠금·해제할 수 있습니다."
        : (() => { const mine = LOCS.filter(l => isMgr(l.key)).map(l => l.name); return !mine.length && isMgr(VER_KEY) ? "검증 담당자입니다. 위 [검증] 탭에서 현장 입력을 확인할 수 있습니다." : mine.length ? `담당 구역: <b>${esc(mine.join(", "))}</b> · 담당 구역에 입력하고, 내가 넣은 기록만 수정·삭제할 수 있습니다.${S.pin ? "" : " <b>PIN이 없습니다.</b> 아래 [이름·현장 코드 바꾸기]에서 관리자에게 받은 PIN을 넣어 주세요."}` : "이번 달 담당 구역이 없습니다. 담당자 목록의 이름과 위 입력자 이름이 똑같아야 합니다." })()}</p>
      <button class="btn ghost" id="openSetup">이름·현장 코드 바꾸기</button>
      ${S.admin ? "" : `<button class="btn ghost" id="adminBtn">관리자 모드</button>`}
    </div>`;
}

/* ---------- 입력 시트 ---------- */
let sheet = null;
function openSheet(row, opts = {}) {
  const it = row != null ? S.byRow.get(row) : null;
  // opts.ver: 검증에서 연 창 (잠긴 구역도 고치고, 저장하면 확인까지 된다)
  sheet = { it, custom: row == null, loc: opts.loc || S.loc, expr: opts.expr || "", memo: opts.memo || "", editing: opts.editing || null, zone: opts.zone || "", ver: !!opts.ver,
    cname: opts.cname || "", clen: opts.clen || "", fresh: true, prevOpen: false };
  drawSheet(); pushSheetHist();
  // 반기 실사인데 이 장소 구역을 아직 안 정했으면 구역 키패드부터 띄운다
  if (zoneOn() && !sheet.ver && canWrite(sheet.loc) && !isLocked(sheet.loc) && !curZone(sheet.loc)) { const loc = sheet.loc; pickZone(loc, "", z => setZone(loc, z)) }
  else askZoneIfStale();
}
function askZoneIfStale() { if (sheet && !sheet.ver && !sheet.editing && canWrite(sheet.loc) && !isLocked(sheet.loc) && zoneStale(sheet.loc)) askZone(sheet.loc) }
/* 입력 창 안 구역 표시. 고칠 때는 그 기록의 구역만 바꾸고,
 * 새로 넣을 때 [구역 바꾸기]를 누르면 이 장소의 '지금 구역'이 바뀐다 (2026-12-18: 창을 닫고 위에서 바꿀 필요 없게) */
function zoneLineHtml() {
  const own = sheet.editing || sheet.ver;
  const z = own ? sheet.zone : curZone(sheet.loc);
  const btn = own ? `<button data-act="zedit">구역 바꾸기</button>` : `<button data-act="zset">${z ? "구역 바꾸기" : "구역 정하기"}</button>`;
  return `<div class="zoneline${z ? "" : " empty"}"><span>구역</span><b>${z ? esc(z) : "아직 안 정함"}</b>${btn}</div>`;
}
function sheetState() {
  const val = evalExpr(sheet.expr);
  const num = typeof val === "number" && !isNaN(val);
  const ok = num && (!sheet.custom || sheet.cname.trim());
  return { val, num, ok };
}
function exprHtml() {
  return sheet.expr ? (sheet.sel ? `<mark class="sel">${esc(sheet.expr)}</mark>` : esc(sheet.expr)) : `<span class="ph">묶음 수량은 400 × 7 + 334 처럼 입력</span>`;
}
function resHtml() {
  const { val, num, ok } = sheetState();
  if (!sheet.expr) return `${locName(sheet.loc)}에 저장됩니다${cmpHtml(null)}`;
  if (!num) return `식이 끝나지 않았습니다${cmpHtml(null)}`;
  const wt = sheet.it && ok ? ` · ${fmt(weightOf(sheet.it, val))} kg` : "";
  const dup = sheet.dup ? `<div class="dupwarn">${minsAgo(sheet.dup.ts)} 같은 품목·구역에 ${fmtInt(val)}本을 이미 저장했습니다. 한 번 더 누르면 또 저장됩니다.</div>` : "";
  const sel = sheet.sel ? `<div class="selhint">숫자를 누르면 새로 씁니다 · 이어 쓰려면 + 또는 ×</div>` : "";
  return `= <b>${fmtInt(val)}</b> 本${wt}${sel}${cmpHtml(val)}${dup}`;
}
/* 전월 비교: 이 구역에 이번 달 이미 넣은 수량 + 지금 값 을 지난달 이 구역 수량과 비교 (막지 않고 알려만 준다) */
function cmpHtml(val) {
  if (!sheet.it) return "";
  const pv = prevQty(sheet.it, sheet.loc);
  if (pv == null) return "";
  const name = locName(sheet.loc);
  const others = active().filter(e => e.r === sheet.it.r && e.loc === sheet.loc && (!sheet.editing || e.id !== sheet.editing.id)).reduce((s, e) => s + e.qty, 0);
  if (val == null) return `<div class="cmpline">지난달 ${esc(name)} ${pv ? fmtInt(pv) + "本" : "없음"}${others ? ` · 이번 달 지금까지 ${fmtInt(others)}本` : ""}</div>`;
  const tot = others + val, d = tot - pv, big = bigDiff(pv, tot);
  if (!pv) return `<div class="cmpline big">지난달 ${esc(name)}에 없던 품목입니다. 맞는지 확인해 주세요.</div>`;
  const how = !big ? "" : tot >= pv * 2 ? ` · 지난달의 ${(tot / pv).toFixed(1)}배, 확인해 주세요` : ` · 지난달의 ${Math.round(tot / pv * 100)}%, 확인해 주세요`;
  return `<div class="cmpline${big ? " big" : ""}">지난달 ${fmtInt(pv)} → 저장하면 ${others ? "합계 " : ""}${fmtInt(tot)} (${d >= 0 ? "+" : ""}${fmtInt(d)})${how}</div>`;
}
/* 두 번 누름 방지: 10분 안에 내가 같은 장소·구역·품목·수량을 저장한 기록. 구역이 다르면 다른 자리라 묻지 않는다 (2026-12-28) */
const DUP_MS = 10 * 60 * 1000;
function findDup(val) {
  if (sheet.editing) return null;
  const cname = sheet.custom ? (($("cname")?.value ?? sheet.cname) || "").trim() : null;
  const now = Date.now(), z = sheet.ver ? sheet.zone || "" : curZone(sheet.loc);
  return active().filter(e => e.loc === sheet.loc && e.by === S.me && e.qty === val && (!zoneOn() || (e.zone || "") === z)
      && (sheet.custom ? e.custom?.name === cname : e.r === sheet.it.r)
      && now - new Date(e.ts).getTime() < DUP_MS)
    .sort((a, b) => String(b.ts).localeCompare(String(a.ts)))[0] || null;
}
/* 그 장소 합계가 지난달의 3배 이상이 되면 저장 전에 한 번 묻는다 (2026-12-28 사용자 요청: 지난달 3배 이상일 때만).
 * 지난달 기록이 없는 품목은 묻지 않는다. [네, 저장]을 누른 품목은 그때 합계의 3배가 될 때까지 다시 묻지 않는다 */
const BIG_TIMES = 3, bigOk = new Map();  // "달|장소|행" → 맞다고 한 합계
const locTotal = val => active().filter(e => e.loc === sheet.loc && e.r === sheet.it.r && (!sheet.editing || e.id !== sheet.editing.id)).reduce((s, e) => s + e.qty, 0) + val;
function bigWhy(val) {
  const pv = sheet.it ? prevQty(sheet.it, sheet.loc) : null;
  if (!pv || !val) return null;
  const tot = locTotal(val);
  if (tot < Math.max(pv, bigOk.get(bigKey()) || 0) * BIG_TIMES) return null;
  return { h: `지난달보다 많습니다. <b class="askz">${fmtInt(val)}</b>本이 맞나요?`, p: `지난달 ${locName(sheet.loc)}은 ${fmtInt(pv)}本이었습니다. 저장하면 ${tot !== val ? "합계 " : ""}${fmtInt(tot)}本(${(tot / pv).toFixed(1)}배)입니다.` };
}
const bigKey = () => `${S.month}|${sheet.loc}|${sheet.it?.r}`;
function askQty(w) {
  hideAskQty();
  $("sheetRoot").insertAdjacentHTML("beforeend", `<div id="askQty" data-kind="${w.kind || "big"}"><div class="askclose-scrim" data-act="qtyfix"></div>
    <div class="askclose" role="alertdialog" aria-modal="true" aria-labelledby="askQ"><h4 id="askQ">${w.h}</h4>
      <p>${esc(w.p.trim())}</p>
      <div class="bt"><button class="btn ghost" data-act="qtyok">네, 저장</button><button class="btn" data-act="qtyfix">수량 고치기</button></div></div></div>`);
  $("askQty").querySelector('[data-act="qtyfix"].btn').focus();
}
const hideAskQty = () => $("askQty")?.remove();
const minsAgo = ts => { const m = Math.floor((Date.now() - new Date(ts).getTime()) / 60000); return m < 1 ? "방금" : `${m}분 전에` };
/* 키패드 입력 때는 창 전체를 다시 그리지 않고 숫자 칸과 저장 버튼만 바꾼다 (깜빡임 방지) */
function updateDisplay() {
  if (!$("disp")) return;  // 잠긴 구역은 키패드가 없다
  const { num, ok } = sheetState();
  $("dexpr").innerHTML = exprHtml();
  $("dres").innerHTML = resHtml();
  $("disp").classList.toggle("bad", !!sheet.expr && !num);
  $("saveBtn").disabled = !ok;
  $("saveBtn").textContent = sheet.dup ? "또 저장" : saveLabel();
}
const saveLabel = () => sheet.ver ? (sheet.editing ? "이 수량으로 확인" : "추가하고 확인") : sheet.editing ? "수정 저장" : "저장";
function closeSheet() {
  sheet = null; $("sheetRoot").innerHTML = "";
  if (renderPending) { clearTimeout(renderTimer); renderTimer = setTimeout(renderLater, 350) }
  if (sheetHist) { sheetHist = false; skipPop = true; history.back() }  // 창을 열 때 넣어 둔 '뒤로가기 한 칸'을 되돌린다
}
/* 닫기 (2026-12-17): 바깥 누르기·✕·끌어내리기·폰 뒤로가기·Esc 는 모두 여기로 온다.
 * 넣던 수량이 있으면 바로 닫지 않고 "버릴까요?"를 한 번 묻는다. 비어 있으면 바로 닫는다. [저장]은 묻지 않고 닫는다 */
// 기록의 구역만 고치고 저장하지 않은 것도 묻는다 (2026-12-28)
const zoneDirty = () => !!sheet && !!sheet.editing && (sheet.zone || "") !== (sheet.editing.zone || "");
const sheetDirty = () => !!sheet && (zoneDirty() || !!sheet.expr && (!sheet.editing || sheet.expr !== sheet.editing.expr));
function tryClose() {
  if (!sheet) return;
  if ($("askClose")) return;
  if (!sheetDirty()) { closeSheet(); return }
  keepFields();
  const { val, num } = sheetState();
  const onlyZ = zoneDirty() && sheet.expr === sheet.editing.expr;
  $("sheetRoot").insertAdjacentHTML("beforeend", `<div id="askClose"><div class="askclose-scrim" data-act="keepon"></div>
    <div class="askclose" role="alertdialog" aria-modal="true" aria-labelledby="askT"><h4 id="askT">${onlyZ ? "바꾼 구역을 저장하지 않고 끝낼까요?" : "넣던 수량을 저장하지 않고 끝낼까요?"}</h4>
      <p>${onlyZ ? `구역 ${esc(sheet.editing.zone || "없음")} → ${esc(sheet.zone || "없음")}, 아직 저장하지 않았습니다. 계속하려면 [${saveLabel()}]을 눌러 주세요.` : `${esc(sheet.expr)}${num ? ` (${fmtInt(val)}本)` : ""}을 아직 저장하지 않았습니다.`}</p>
      <div class="bt"><button class="btn ghost danger" data-act="discard">버리고 닫기</button><button class="btn" data-act="keepon">계속 입력</button></div></div></div>`);
  $("askClose").querySelector('[data-act="keepon"].btn').focus();
}
const hideAsk = () => $("askClose")?.remove();
/* 기록 [수정]: 넣던 수량이 있으면 말없이 지우지 않고 한 번 묻는다 (2026-12-28) */
function startEdit(id) {
  const e = S.entries.find(x => x.id === id && !x.del);
  if (!sheet || !e || !canChange(e)) return;
  keepFields(); sheet.editing = e; sheet.expr = e.expr; sheet.sel = true; sheet.dup = null; sheet.memo = e.memo || ""; sheet.zone = e.zone || ""; sheet.loc = e.loc; drawSheet();
}
function askEdit(id) {
  hideAskEdit();
  const { val, num } = sheetState();
  const what = sheet.expr && (!sheet.editing || sheet.expr !== sheet.editing.expr) ? `${esc(sheet.expr)}${num && /[×+]/.test(sheet.expr) ? ` (${fmtInt(val)}本)` : num ? "本" : ""}을 아직 저장하지 않았습니다.` : "바꾼 구역을 아직 저장하지 않았습니다.";
  $("sheetRoot").insertAdjacentHTML("beforeend", `<div id="askEdit" data-id="${esc(id)}"><div class="askclose-scrim" data-act="editno"></div>
    <div class="askclose" role="alertdialog" aria-modal="true" aria-labelledby="askE"><h4 id="askE">넣던 것을 저장하지 않고 수정할까요?</h4>
      <p>${what} 수정하면 지워집니다.</p>
      <div class="bt"><button class="btn ghost danger" data-act="editok">버리고 수정</button><button class="btn" data-act="editno">계속 입력</button></div></div></div>`);
  $("askEdit").querySelector('[data-act="editno"].btn').focus();
}
const hideAskEdit = () => $("askEdit")?.remove();
/* 폰 뒤로가기 = 창 닫기: 창을 열 때 기록 한 칸을 넣어 두고, 뒤로가기가 오면 앱 대신 창을 닫는다 */
let sheetHist = false, skipPop = false, wantPush = false;
function pushSheetHist() {
  if (sheetHist) return;
  if (skipPop) { wantPush = true; return }  // 닫으며 부른 history.back()이 아직 안 끝났으면, 끝난 뒤에 넣는다
  try { history.pushState({ rmSheet: 1 }, ""); sheetHist = true } catch (_) { }
}
window.addEventListener("popstate", () => {
  if (skipPop) { skipPop = false; if (wantPush) { wantPush = false; if (sheet || zl || document.querySelector(".zpad-scrim")) pushSheetHist() } return }
  if (!sheetHist) return;
  sheetHist = false;
  if (!sheet && zl) { const p = document.querySelector(".zpad-scrim"); if (p) { p.click(); pushSheetHist() } else closeZl(); return }
  if (!sheet) { document.querySelector(".zpad-scrim")?.click(); return }  // 목록·검증에서 띄운 구역 키패드
  const zp = document.querySelector(".zpad-scrim");  // 구역 키패드가 떠 있으면 그것만 닫는다
  if (zp) { zp.click(); pushSheetHist(); return }
  if ($("askClose")) { hideAsk(); pushSheetHist(); return }
  if ($("askZone")) { hideAskZone(); pushSheetHist(); return }
  if ($("askQty")) { hideAskQty(); pushSheetHist(); return }
  if ($("askEdit")) { hideAskEdit(); pushSheetHist(); return }
  if (sheetDirty()) { pushSheetHist(); tryClose(); return }
  closeSheet();
});
/* 창 윗부분(제목 줄)을 아래로 끌어내리면 닫기 */
let drag = null;
document.addEventListener("pointerdown", ev => {
  if ((!sheet && !zl) || ev.button > 0) return;
  const h = ev.target.closest?.(".grab, .sheet-head");
  if (!h || ev.target.closest("button")) return;
  const el = sheet ? $("sheetEl") : h.closest("#zlRoot .sheet"); if (!el) return;
  drag = { y: ev.clientY, dy: 0, el, id: ev.pointerId };
  el.classList.add("drag");
});
document.addEventListener("pointermove", ev => {
  if (!drag || ev.pointerId !== drag.id) return;
  drag.dy = Math.max(0, ev.clientY - drag.y);
  drag.el.style.transform = drag.dy ? `translateY(${drag.dy}px)` : "";
});
["pointerup", "pointercancel"].forEach(tp => document.addEventListener(tp, ev => {
  if (!drag || ev.pointerId !== drag.id) return;
  const d = drag; drag = null;
  d.el.classList.remove("drag");
  if (tp === "pointerup" && d.dy > 90) { d.el.style.transform = ""; sheet ? tryClose() : closeZl(); return }
  d.el.classList.add("back"); d.el.style.transform = "";
  setTimeout(() => d.el.classList.remove("back"), 200);
}));
/* 이 품목 기록 (2026-12-17 바꿈): 키패드 위에 두고 평소엔 '건수·합계 + 가장 최근 1건'만 보인다.
 * 기록이 있든 없든 칸 높이가 같아서 키패드가 품목마다 같은 자리에 온다. [전체 보기]를 누르면 펼쳐지고 창이 위로만 커진다 */
function prevHtml() {
  const it = sheet.it;
  if (sheet.ver) return "";
  // 목록에 없는 품목은 같은 이름·길이로 넣은 기록을 보여준다 (2026-12-18: 지우거나 고칠 길이 없었다)
  const ck = sheet.custom ? custKey(sheet.cname, sheet.clen) : null;
  if (sheet.custom && !String(sheet.cname || "").trim()) return "";
  const same = e => sheet.custom ? e.r == null && e.custom && custKey(e.custom.name, e.custom.len) === ck : e.r === it.r;
  // 지금 넣는 장소의 기록만 (2026-12-17 사용자 요청: 다른 장소 기록은 고칠 수도 없고 헷갈린다)
  const prev = S.entries.filter(e => same(e) && !e.del && e.loc === sheet.loc).sort((a, b) => String(a.ts || "").localeCompare(String(b.ts || "")));
  const ln = esc(locName(sheet.loc));
  if (!prev.length) return `<div class="ph3"><b>${ln} 이 품목 기록 없음</b></div><div class="pempty">${ln}에 처음 입력하는 품목입니다</div>`;
  const tot = prev.reduce((s, e) => s + e.qty, 0);
  const rows = sheet.prevOpen ? prev : prev.slice(-1);
  return `<div class="ph3"><b>${ln} 기록 ${prev.length}건</b><span>· 합계 ${fmtInt(tot)}本</span>${prev.length > 1 || sheet.prevOpen ? `<button class="pmore" data-act="prevtoggle" aria-expanded="${!!sheet.prevOpen}">${sheet.prevOpen ? "접기 ▴" : "전체 보기 ▾"}</button>` : ""}</div>
    <div class="plist">${rows.map(e => `
    <div class="prow"><span class="e">${e.zone ? `<b class="ztag">구역 ${esc(e.zone)}</b> ` : ""}${esc(e.expr)} = ${fmtInt(e.qty)}${e.memo ? ` · ${esc(e.memo)}` : ""} · ${esc(whoName(e.by))}</span>
    <span class="acts">${canChange(e) ? `<button data-edit="${e.id}">수정</button>${sheet.confirmDel === e.id ? `<button class="danger" data-delok="${e.id}">삭제 확인</button>` : `<button data-del="${e.id}">삭제</button>`}`
      : `<span class="why">${isLocked(e.loc) ? "잠김" : !isMgr(e.loc) ? "담당자만" : "입력자만 수정"}</span>`}</span></div>`).join("")}</div>`;
}
/* 수정·삭제: 잠기지 않은 구역에서, 관리자는 전부, 담당자는 자기가 입력한 기록만 */
const canChange = e => !isLocked(e.loc) && (!!S.admin || (isMgr(e.loc) && e.by === S.me));
/* 입력 창에서 키패드 대신 보여줄 안내 (잠김·담당 아님) */
function blockHtml(loc) {
  const name = esc(locName(loc));
  if (isLocked(loc)) return `<div class="lockbar locked"><span>${LOCK_SVG}<b>${name}</b>은(는) 입력을 마치고 잠근 구역입니다. 고치려면 관리자가 잠금을 풀어야 합니다.</span></div>`;
  if (canWrite(loc)) return "";
  return `<div class="lockbar locked"><span>${mgrsOf(loc).length
    ? `<b>${name}</b>은(는) ${esc(mgrsOf(loc).join(", "))}만 입력할 수 있습니다. (내 이름: ${esc(whoName(S.me))})`
    : `<b>${name}</b>은(는) 아직 담당자가 정해지지 않았습니다. 관리자에게 담당자 지정을 요청해 주세요.`}</span></div>`;
}
/* 다른 사람이 같은 품목을 입력하면 아래 기록 목록만 새로 고친다 */
/* 입력 창 위 장소 버튼: 관리자는 모든 장소, 담당자는 넣을 수 있는 장소만 (2026-12-17).
 * 담당자가 남의 장소를 잘못 누르면 키패드가 사라지고 "○○만 입력" 안내만 나와 헷갈렸다. 고를 게 하나뿐이면 줄을 안 보인다 */
function sheetLocsHtml() {
  const ls = S.admin ? LOCS : LOCS.filter(l => l.key === sheet.loc || (canWrite(l.key) && !isLocked(l.key)));
  if (ls.length < 2) return "";
  return `<div class="locs">${ls.map(l => `<button class="loc${isLocked(l.key) ? " locked" : ""}" data-sloc="${l.key}" aria-pressed="${sheet.loc === l.key}">${isLocked(l.key) ? LOCK_SVG : ""}${l.name}</button>`).join("")}</div>`;
}
function drawPrev() { const el = $("prevBox"); if (el) { el.innerHTML = prevHtml(); el.hidden = !el.innerHTML; el.classList.toggle("open", !!sheet.prevOpen) } }
function drawSheet() {
  if (!sheet) return;
  const { it } = sheet;
  const { num, ok } = sheetState();
  const anim = sheet.fresh ? " anim" : "";
  sheet.fresh = false;
  const head = it
    ? `<h2 class="spechead">${esc(grpLabel(it.grp))} · ${specHtml(it)}</h2>${S.admin ? `<div class="meta">${itemMeta(it)}${S.alias && [...S.alias].some(([, f]) => f === it.r) ? ` · 같은 규격 ${[...S.alias].filter(([, f]) => f === it.r).map(([d]) => d + "행").join(", ")} 합침` : ""}</div>` : ""}`
    : `<h2>목록에 없는 품목</h2><div class="meta">집계표 '당월 추가품목'으로 따로 정리됩니다</div>`;
  $("sheetRoot").innerHTML = `
    <div class="scrim" data-act="close"></div>
    <div class="sheet${anim}" id="sheetEl" role="dialog" aria-modal="true" aria-label="수량 입력">
      <div class="grab" aria-hidden="true"></div>
      <div class="sheet-head"><div>${head}</div><button class="x" data-act="close" aria-label="닫기">✕</button></div>
      ${offMonth() ? `<div class="monthwarn">${esc(monthLabel(S.month))}에 저장됩니다. 이번 실사는 ${esc(monthLabel(nowMonth()))}입니다.</div>` : ""}
      ${sheet.custom ? `<div class="custom-fields"><input id="cname" placeholder="품명·규격 (예: ONE SHEET 63.5×480×)" value="${esc(sheet.cname)}"${sheet.editing ? " readonly" : ""}><input id="clen" inputmode="numeric" placeholder="길이(mm)" value="${esc(sheet.clen)}"${sheet.editing ? " readonly" : ""}></div>` : ""}
      ${sheet.ver ? `<div class="vsheet">${esc(locName(sheet.loc))} 검증 · ${sheet.editing ? `현장이 넣은 수량 <b>${esc(sheet.editing.expr)}${/[×+]/.test(sheet.editing.expr) ? " = " + fmtInt(sheet.editing.qty) : ""}本</b> · 실제로 센 수량을 넣으세요 (없으면 0)` : "빠진 품목 추가"}</div>` : sheetLocsHtml()}
      ${(!sheet.ver && blockHtml(sheet.loc)) || `
      ${sheet.editing && !sheet.ver ? `<div class="editing"><span>기존 입력 수정 중 (이전 값 ${esc(sheet.editing.expr)})</span><button data-act="canceledit">새로 입력으로</button></div>` : ""}
      <div class="display${sheet.expr && !num ? " bad" : ""}" id="disp">
        <div class="expr" id="dexpr">${exprHtml()}</div>
        <div class="res" id="dres">${resHtml()}</div>
      </div>
      ${zoneOn() ? zoneLineHtml()
        : `<div class="memo"><input id="memo" placeholder="메모 (선택: 섹터 1-11, 랙 위치 등)" value="${esc(sheet.memo)}"></div>`}
      ${prevBoxHtml()}
      <div class="keys">
        ${["7", "8", "9"].map(k => `<button class="k" data-k="${k}">${k}</button>`).join("")}<button class="k fn" data-k="back" aria-label="한 글자 지우기">⌫</button>
        ${["4", "5", "6"].map(k => `<button class="k" data-k="${k}">${k}</button>`).join("")}<button class="k op" data-k="×">×</button>
        ${["1", "2", "3"].map(k => `<button class="k" data-k="${k}">${k}</button>`).join("")}<button class="k op" data-k="+">+</button>
        <button class="k fn" data-k="clear">지움</button><button class="k" data-k="0">0</button><button class="k save" id="saveBtn" data-act="save" ${ok ? "" : "disabled"} style="grid-column: span 2">${saveLabel()}</button>
      </div>`}
      ${!sheet.ver && blockHtml(sheet.loc) ? prevBoxHtml() : ""}
    </div>`;
}
/* 키패드가 있으면 키패드 바로 위, 잠김·담당 아님이면 안내 아래에 둔다 */
function prevBoxHtml() { const h = prevHtml(); return h ? `<div class="prev${sheet.prevOpen ? " open" : ""}" id="prevBox">${h}</div>` : `<div class="prev" id="prevBox" hidden></div>` }
function press(k) {
  if (!sheet.ver && (isLocked(sheet.loc) || !canWrite(sheet.loc))) return;
  // [수정]을 누른 바로 뒤 첫 숫자는 예전 수량을 지우고 새로 쓴다 (2026-12-28: 235 뒤에 60 이 붙어 23560 이 저장되던 실수). + × ⌫ 는 이어서 고친다
  let s = sheet.sel && /^\d$/.test(k) ? "" : sheet.expr;
  sheet.sel = false;
  if (k === "back") s = s.slice(0, -1);
  else if (k === "clear") s = "";
  else if (k === "×" || k === "+") { if (!s || /[×+]$/.test(s)) return; s += k }
  else s += k;
  if (s.length > 60) return;
  sheet.expr = s; sheet.dup = null; updateDisplay();
}
function saveSheet() {
  if (sheet.ver) { if (!canVerify()) { toast("검증 담당자나 관리자만 할 수 있습니다"); return } }
  else {
    if (isLocked(sheet.loc)) { toast("잠긴 구역에는 저장할 수 없습니다"); return }
    if (!canWrite(sheet.loc)) { toast("이 구역 담당자만 입력할 수 있습니다"); return }
    if (sheet.editing && !canChange(sheet.editing)) { toast("이 기록은 수정할 수 없습니다"); return }
  }
  const val = evalExpr(sheet.expr);
  if (typeof val !== "number" || isNaN(val)) return;
  // 같은 값을 방금 저장했으면 한 번 경고하고, 한 번 더 누르면 저장한다
  if (!sheet.dup) { const d = findDup(val); if (d) { sheet.dup = d; updateDisplay(); return } }
  // 반기 실사(zoneOn)면 구역 필수·메모 없음, 아니면 예전처럼 메모(선택)만. 고칠 때 있던 메모·구역은 그대로 둔다
  const memo = zoneOn() ? (sheet.editing?.memo || "") : ($("memo")?.value || "").trim();
  let zone = sheet.editing?.zone || "";
  if (zoneOn()) {
    zone = sheet.editing || sheet.ver ? (sheet.zone || "") : curZone(sheet.loc);
    if (!zone) {
      toast("구역을 먼저 정해 주세요"); updateDisplay();
      const loc = sheet.loc;
      pickZone(loc, "", z => sheet && (sheet.editing || sheet.ver) ? (sheet.zone = z, drawSheet()) : setZone(loc, z));
      return;
    }
  }
  // 다시 확인하지 않고 넘어온 경우(뒤로가기 등)에도 저장 전에 한 번 묻는다
  if (!sheet.editing && !sheet.ver && zoneStale(sheet.loc)) { updateDisplay(); askZone(sheet.loc, true); return }
  // 수량 칸에 구역 번호를 넣은 것은 아닌지 (2026-12-28): 넣은 숫자가 이 기록의 구역 번호와 똑같으면 한 번 묻는다
  if (zone && sheet.expr === zone && sheet.zoneOk !== zone && !(sheet.editing && val === sheet.editing.qty)) {
    updateDisplay();
    askQty({ kind: "zone", h: `수량이 <b class="askz">${fmtInt(val)}</b>本이 맞나요?`, p: `지금 구역 번호(${zone})와 같습니다. 구역 번호를 수량에 넣은 것은 아닌지 봐 주세요.` }); return;
  }
  // 고치는데 수량은 그대로(구역만 바꿈)면 묻지 않는다
  if (sheet.bigOk !== sheet.expr && !(sheet.editing && val === sheet.editing.qty)) { const w = bigWhy(val); if (w) { updateDisplay(); askQty(w); return } }
  if (!sheet.editing && !sheet.ver && zoneOn()) seeZone(sheet.loc);
  const expr = sheet.expr;
  if (sheet.editing) {
    const e = sheet.editing;
    if (sheet.loc !== e.loc) {
      deleteEntry(e);
      addEntry({ r: e.r, grp: e.grp, spec: e.spec, len: e.len, code: e.code, custom: e.custom, loc: sheet.loc, expr, qty: val, memo, zone });
    } else if (sheet.ver && val === e.qty && zone === (e.zone || "")) { setVer(e, true); toast("현장이 넣은 수량과 같아 [맞음]으로 확인했습니다") }  // 식이 달라도 수량이 같으면 맞음
    else editEntry(e, expr, val, memo, zone, sheet.ver);
  } else if (sheet.custom) {
    const cname = ($("cname")?.value || "").trim(), clen = Number(($("clen")?.value || "").trim()) || null;
    if (!cname) return;
    addEntry({ r: null, custom: { name: cname, len: clen }, loc: sheet.loc, expr, qty: val, memo, zone }, sheet.ver);
  } else {
    const it = sheet.it;
    addEntry({ r: it.r, grp: it.grp, spec: it.spec, len: it.len, code: it.code, loc: sheet.loc, expr, qty: val, memo, zone }, sheet.ver);
  }
  closeSheet();
}

/* 키패드는 손가락이 닿는 순간 받는다 (2026-12-17). 예전엔 손을 뗄 때 오는 click 으로 받아서
 * 장갑을 끼거나 손가락이 조금 미끄러지면 폰이 '민 것'으로 보고 숫자가 빠졌다. 뒤따르는 click 은 무시한다.
 * ⌫ 는 닿는 순간 한 글자 지우고, 0.5초 넘게 누르고 있으면 다 지운다 (사용자 요청 2026-11-18) */
let lpTimer = null, keyPtrAt = 0;
document.addEventListener("pointerdown", ev => {
  if (ev.button > 0) return;
  const t = ev.target.closest?.(".k[data-k]");
  if (!t || t.disabled || !sheet) return;
  keyPtrAt = Date.now();
  keepFields(); press(t.dataset.k);
  if (t.dataset.k !== "back") return;
  clearTimeout(lpTimer);
  lpTimer = setTimeout(() => { if (!sheet) return; keepFields(); press("clear"); navigator.vibrate?.(30) }, 500);
});
["pointerup", "pointercancel", "pointerleave"].forEach(t => document.addEventListener(t, () => clearTimeout(lpTimer), true));
document.addEventListener("contextmenu", ev => { if (ev.target.closest?.(".k")) ev.preventDefault() });

let toastTimer;
function toast(msg) {
  $("toastRoot").innerHTML = `<div class="toast" role="status">${esc(msg)}</div>`;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $("toastRoot").innerHTML = "", 2600);
}

/* ---------- 이벤트 ---------- */
document.addEventListener("click", ev => {
  const t = ev.target.closest("button, [data-act], [data-zl]");
  if (!t) return;
  if (t.dataset.zl) { zlClick(t); return }
  if (setup && t.dataset.nm !== undefined) {
    setup.manual = t.dataset.nm === ""; setup.pick = t.dataset.nm; $("setErr").textContent = ""; drawSetup();
    $(setup.manual ? "setName" : "setPin").focus();
    return
  }
  if (t.id === "setBack") { setup.step = 1; $("setErr").textContent = ""; drawSetup(); return }
  if (t.dataset.miss) { const r = Number(t.dataset.miss); closeDlg(); openSheet(r); return }
  if (t.dataset.dlg === "autopin") {
    dlg.vals = pinInputs();
    pinDlgNames().forEach(n => { if (!dlg.has.includes(n) && !dlg.vals[n]) dlg.vals[n] = randPin() });
    dlg.err = ""; drawDlg(); return
  }
  if (t.dataset.dlg) { t.dataset.dlg === "ok" ? submitDlg() : t.dataset.dlg === "prev" ? loadPrevMgrs() : closeDlg(); return }
  if (t.id === "adminBtn") { openDlg("admin"); return }
  if (t.id === "adminOffBtn") { adminOff("관리자 모드를 껐습니다"); return }
  if (t.id === "wipOptBtn") { setWipOpt(t); return }
  if (t.id === "xlPick") { $("xlFile").click(); return }
  if (t.id === "mgrBtn") { openDlg("mgrs"); return }
  if (t.id === "pinBtn") { openDlg("pins"); return }
  if (t.id === "grpBtn") { openGrp(); return }
  if (t.id === "visBtn") { openVis(S.loc); return }
  if (vis) {
    if (t.dataset.act === "visclose") {
      if (vis.dirty && !vis.closeArm) { vis.closeArm = true; toast("저장하지 않은 변경이 있습니다. 한 번 더 누르면 저장하지 않고 닫습니다."); return }
      vis = null; drawVis(); return
    }
    if (t.dataset.act === "vissave") { saveVis(t); return }
    if (t.dataset.visloc) {
      if (vis.dirty) { toast("먼저 [저장]을 눌러 주세요"); return }
      openVis(t.dataset.visloc); return
    }
    if (t.dataset.visgrp !== undefined) { const its = S.items.filter(i => i.grp === t.dataset.visgrp); visSet(its, its.some(i => vis.hidden.has(itemKey(i)))); return }
    if (t.dataset.vislen !== undefined) {
      const len = t.dataset.len === "" ? null : Number(t.dataset.len);
      const its = S.items.filter(i => i.grp === t.dataset.vislen && (i.len ?? null) === len);
      visSet(its, its.some(i => vis.hidden.has(itemKey(i)))); return
    }
    return;
  }
  if (t.dataset.act === "grpclose") { closeGrp(); return }
  if (t.dataset.gopt !== undefined) { S.grp = t.dataset.gopt; closeGrp(); setGrpBtn(); renderItems(); window.scrollTo({ top: 0 }); return }
  if (t.id === "zonePrintBtn") { printZones(); return }
  if (t.id === "zoneBtn") { const loc = S.loc; pickZone(loc, curZone(loc), z => setZone(loc, z)); return }
  if (t.dataset.loc) { S.vz = null; S.loc = t.dataset.loc; store.set("rm-loc", S.loc); renderLocBar(); renderTab(); return }
  if (t.classList.contains("tab")) {
    if (S.tab === "ver") { const k = store.get("rm-loc", S.loc); if (LOCS.some(l => l.key === k)) S.loc = k }  // 검증 탭에서 나오면 고른 장소로 돌아간다
    S.vz = null; S.tab = t.id.slice(4); renderLocBar(); renderTab(); return
  }
  if (t.id.startsWith("seg-")) { S.allView = t.id.slice(4); renderTab(); if (S.allView === "cmp") loadInb(); return }
  if (t.id === "af-done" || t.id === "af-all") {
    S.allFilt = t.id.slice(3); ["done", "all"].forEach(f => $("af-" + f).setAttribute("aria-pressed", S.allFilt === f)); renderAllItems(); return
  }
  if (t.id === "co-diff" || t.id === "co-item") {
    S.corder = t.id.slice(3); ["diff", "item"].forEach(f => $("co-" + f).setAttribute("aria-pressed", S.corder === f)); renderCmp(); return
  }
  if (t.id === "cs-all" || t.id === "cs-plus" || t.id === "cs-minus") {
    S.csign = t.id.slice(3); ["all", "plus", "minus"].forEach(f => $("cs-" + f).setAttribute("aria-pressed", S.csign === f)); renderCmp(); return
  }
  if (t.id === "cf-big" || t.id === "cf-in" || t.id === "cf-all") {
    S.cfilt = t.id.slice(3); ["big", "in", "all"].forEach(f => $("cf-" + f).setAttribute("aria-pressed", S.cfilt === f)); renderCmp(); return
  }
  if (t.id === "lockBtn") { openDlg("lock", S.loc); return }
  if (t.id === "unlockBtn") { openDlg("unlock", S.loc); return }
  if (t.id === "showDelA") { S.showDelA = !S.showDelA; t.setAttribute("aria-pressed", S.showDelA); renderAllLog(); return }
  if (t.id === "goMonth") {
    const m = nowMonth();
    if (![...$("monthSel").options].some(o => o.value === m)) { location.reload(); return }  // 앱을 오래 켜 두어 목록에 없는 달
    $("monthSel").value = m; setMonth(m).catch(() => toast("품목 목록을 불러오지 못했습니다. 새로고침해 주세요.")); return
  }
  if (t.id === "resend") { S.rejected.forEach(op => { delete op.tries; delete op.why }); S.outbox.push(...S.rejected); S.rejected = []; S.dropRej = false; saveOutbox(); renderBanners(); flush(); return }
  if (t.id === "dropRej") {
    if (!S.dropRej) { S.dropRej = true; renderBanners(); return }
    S.rejected = []; S.dropRej = false; saveOutbox(); renderBanners(); return
  }
  if (t.id === "f-all" || t.id === "f-todo" || t.id === "f-done") {
    S.filt = t.id.slice(2); ["all", "todo", "done"].forEach(f => $("f-" + f).setAttribute("aria-pressed", S.filt === f)); renderItems(); return
  }
  if (t.id === "showDel") { S.showDel = !S.showDel; t.setAttribute("aria-pressed", S.showDel); renderLog(); return }
  if (t.id === "retry") { flush(); return }
  if (t.id === "openSetup") { openSetup(); return }
  if (t.id === "addCustom") { openSheet(null); return }
  if (t.dataset.row) { openSheet(Number(t.dataset.row)); return }
  if (t.dataset.cust) { const x = (S.custList || [])[Number(t.dataset.cust)]; if (x) openSheet(null, { cname: x.name, clen: x.len ? String(x.len) : "" }); return }
  if (!sheet) return;
  if (t.dataset.act === "close") { tryClose(); return }
  if (t.dataset.act === "keepon") { hideAsk(); return }
  if (t.dataset.act === "discard") { hideAsk(); closeSheet(); return }
  if (t.dataset.act === "zsame") { const save = $("askZone")?.dataset.save; seeZone(sheet.loc); hideAskZone(); if (save) saveSheet(); return }
  if (t.dataset.act === "zchange") { hideAskZone(); keepFields(); const loc = sheet.loc; pickZone(loc, curZone(loc), z => setZone(loc, z)); return }
  if (t.dataset.act === "qtyfix") { hideAskQty(); return }
  if (t.dataset.act === "qtyok") { const kind = $("askQty")?.dataset.kind; hideAskQty(); if (kind === "zone") { sheet.zoneOk = sheet.expr; saveSheet(); return } sheet.bigOk = sheet.expr; const v = evalExpr(sheet.expr); if (sheet.it && v) bigOk.set(bigKey(), locTotal(v)); saveSheet(); return }
  if (t.dataset.act === "prevtoggle") { sheet.prevOpen = !sheet.prevOpen; sheet.confirmDel = null; drawPrev(); return }
  if (t.dataset.sloc) { sheet.loc = t.dataset.sloc; sheet.dup = null; keepFields(); drawSheet(); askZoneIfStale(); return }
  if (t.dataset.k) { if (Date.now() - keyPtrAt < 1500) return; keepFields(); press(t.dataset.k); return }  // 손가락으로 누른 건 pointerdown 에서 이미 받았다
  if (t.dataset.act === "save") { keepFields(); t.disabled = true; saveSheet(); return }
  if (t.dataset.act === "canceledit") { sheet.editing = null; sheet.sel = false; sheet.expr = ""; drawSheet(); return }
  if (t.dataset.act === "editno") { hideAskEdit(); return }
  if (t.dataset.act === "editok") { const id = $("askEdit")?.dataset.id; hideAskEdit(); startEdit(id); return }
  if (t.dataset.act === "zedit") { keepFields(); pickZone(sheet.loc, sheet.zone, z => { if (sheet) { sheet.zone = z; drawSheet() } }); return }
  if (t.dataset.act === "zset") { keepFields(); const loc = sheet.loc; pickZone(loc, curZone(loc), z => setZone(loc, z)); return }
  if (t.dataset.edit) { sheetDirty() ? askEdit(t.dataset.edit) : startEdit(t.dataset.edit); return }
  if (t.dataset.del) { keepFields(); sheet.confirmDel = t.dataset.del; drawPrev(); return }
  if (t.dataset.delok) { const e = S.entries.find(x => x.id === t.dataset.delok); sheet.confirmDel = null; if (e && canChange(e)) deleteEntry(e); drawPrev(); return }
});
function keepFields() {
  if (!sheet) return;
  if ($("memo")) sheet.memo = $("memo").value;
  if ($("cname")) sheet.cname = $("cname").value;
  if ($("clen")) sheet.clen = $("clen").value;
}
document.addEventListener("input", ev => {
  if (ev.target.id === "q") { S.q = ev.target.value; renderItems() }
  if (ev.target.id === "lq") { S.lq = ev.target.value; renderLog() }
  if (ev.target.id === "aq") { S.aq = ev.target.value; renderAllLog() }
  if (ev.target.id === "iq") { S.iq = ev.target.value; renderAllItems() }
  if (ev.target.id === "cq") { S.cq = ev.target.value; renderCmp() }
  if (ev.target.id === "visq" && vis) { vis.q = ev.target.value; drawVisList() }
  if ((ev.target.id === "cname" || ev.target.id === "clen") && sheet) { sheet[ev.target.id] = ev.target.value; sheet.dup = null; updateDisplay(); drawPrev() }
});
document.addEventListener("change", ev => {
  if (ev.target.dataset?.viskey && vis) {
    const k = ev.target.dataset.viskey;
    ev.target.checked ? vis.hidden.delete(k) : vis.hidden.add(k);
    vis.dirty = true; vis.closeArm = false; drawVisList(); return
  }
  if (ev.target.id === "monthSel") setMonth(ev.target.value).catch(() => toast("품목 목록을 불러오지 못했습니다. 새로고침해 주세요."));
  if (ev.target.id === "lloc") { S.lloc = ev.target.value; renderAllLog() }
  if (ev.target.id === "cloc") { S.cloc = ev.target.value; renderCmp() }
});
document.addEventListener("keydown", ev => {
  if (dlg) { if (ev.key === "Enter") { ev.preventDefault(); submitDlg() } else if (ev.key === "Escape") closeDlg(); return }
  if ($("grpRoot").innerHTML && ev.key === "Escape") { closeGrp(); return }
  if (zl && !sheet) { if (ev.key === "Escape" && !document.querySelector(".zpad-scrim")) closeZl(); return }
  if (!sheet) return;
  if ($("askClose")) { if (ev.key === "Escape") hideAsk(); return }
  if ($("askZone")) { if (ev.key === "Escape") hideAskZone(); return }
  if ($("askQty")) { if (ev.key === "Escape") hideAskQty(); return }
  if ($("askEdit")) { if (ev.key === "Escape") hideAskEdit(); return }
  if (ev.target.tagName === "INPUT") return;
  if (/^[0-9]$/.test(ev.key)) press(ev.key);
  else if (ev.key === "*" || ev.key === "x") press("×");
  else if (ev.key === "+") press("+");
  else if (ev.key === "Backspace") press("back");
  else if (ev.key === "Enter") saveSheet();
  else if (ev.key === "Escape") tryClose();
});

/* 다른 사람 입력을 받아오고, 보관 중인 입력을 보낸다: 화면이 켜져 있는 동안 20초마다, 앱으로 돌아올 때, 통신이 다시 될 때 */
setInterval(() => { if (!document.hidden) { S.outbox.length ? flush() : refresh() } }, 20000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) { flush(); refresh() } });
window.addEventListener("online", () => { flush(); refresh() });

/* 고정 헤더 높이를 품목군 이름의 고정 위치로 쓴다 */
const hdr = document.querySelector("header");
const setHdr = () => document.documentElement.style.setProperty("--hdr", hdr.offsetHeight + "px");
setHdr();
if (window.ResizeObserver) new ResizeObserver(setHdr).observe(hdr);

if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).catch(() => {});
  // 새 버전이 깔리면 한 번 다시 열어 바로 새 화면을 보여준다 (입력 중이 아닐 때만)
  let reloaded = false;
  const hadOld = !!navigator.serviceWorker.controller;  // 처음 설치 때는 다시 열 필요 없다
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadOld || reloaded || sheet || dlg) return;
    reloaded = true; location.reload();
  });
}

(async function start() {
  S.loc = store.get("rm-loc", "I");
  if (!LOCS.some(l => l.key === S.loc)) S.loc = "I";
  S.me = store.get("rm-name", ""); S.code = store.get("rm-code", ""); S.admin = store.get("rm-admin", ""); S.pin = store.get("rm-pin", "");
  // 글자 크게(가+)는 잘 안 써서 없앴다 (사용자 요청 2026-12-17). 켜 두었던 폰도 원래 크기로 돌린다
  if (localStorage.getItem("rm-big") != null) localStorage.removeItem("rm-big");
  setHide(store.get("rm-hide", {}));
  S.opts = store.get("rm-opts", {}); renderWipLink();
  $("lloc").insertAdjacentHTML("beforeend", LOCS.map(l => `<option value="${l.key}">${l.name}</option>`).join(""));
  $("cloc").insertAdjacentHTML("beforeend", LOCS.map(l => `<option value="${l.key}">${l.name}</option>`).join(""));
  try { await loadCatalogs() } catch { $("itemList").innerHTML = `<div class="empty">품목 목록을 불러오지 못했습니다. 통신을 확인하고 새로고침해 주세요.</div>`; return }
  S.server = store.get("rm-cache-" + S.month, []);
  S.locks = store.get("rm-locks-" + S.month, {});
  S.mgrs = store.get("rm-mgrs-" + S.month, {});
  S.vers = store.get("rm-vers-" + S.month, {}); S.verOk = store.get("rm-verok", false);
  merge(); renderAll();
  setPrev(addMonth(S.month, -1), store.get("rm-cache-" + addMonth(S.month, -1), null));
  if (!S.me || !S.code) openSetup();
  else { flush(); refresh(); loadPrev() }
})();
