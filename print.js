/* 구역별 실사표 인쇄 (원자재 index.html · 재공품 wip.html 같이 씀, 2026-11-25)
 * 반기 때 회계법인 실사에서 예전 꼬리표 대신 대조할 수 있게, 장소 → 구역별로 입력값을 표로 뽑는다.
 * 같은 품목이라도 구역이 다르면 따로 나온다.
 * 새 창(팝업)은 폰·설치된 앱에서 막히는 일이 많아서, 앱 화면 위에 전체 화면으로 띄우고 인쇄할 때는 이 표만 나가게 한다.
 *
 * openZonePrint({ title, month, headers, numCols, sections:[{loc, locName, locOrder, zone, first, rows:[[칸...]], total}] })
 *   rows 는 입력 한 건이 한 줄(입력한 시간순, 입력식 그대로). first = 그 구역 첫 입력 시각 ('입력한 순서' 정렬용)
 *   headers: 표 머리글 (맨 앞 No 가 저절로 붙는다. '확인' 칸은 2026-12-01 사용자 요청으로 뺌)
 *   who: 그 구역 입력자 이름들 → 구역 머리글 옆에 작게
 *   widths: 머리글마다 칸 너비(%) — 구역마다 칸이 맞게 고정 (2026-12-09)
 *   sum: {headers, widths, numCols} + 구역마다 section.sum = [[칸...]] → 표 아래 '품목별 합계' (같은 품목은 합쳐서)
 *   locSum: {장소: {rows, total}} → 장소 맨 뒤 '전체 합계' (sum 머리글 그대로)
 *   위 선택 줄: 장소·구역 고르기, 구역 순서, 품목별 합계·장소 전체 합계·중량 보이기(머리글에 '중량'인 칸), 구역마다 새 쪽.
 *   items: [{loc, locName, locOrder, zone, ts, key, ord, grp, name, expr, qty, kg}] 가 있으면 [구역별/품목별] 버튼이 생긴다 (2026-12-28, 원자재만).
 *     품목별 = 품목마다 (장소)·구역·입력식·수량·중량과 합계. 입력자 이름은 넣지 않는다 (사용자 요청)
 *   (맨 앞 구역 목록은 2026-12-09 넣었다가 같은 날 사용자 요청으로 뺌)
 */
(function () {
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const natural = (a, b) => String(a).localeCompare(String(b), "ko", { numeric: true });
  const CSS = `
  #zonePrint { position: fixed; inset: 0; z-index: 100; overflow: auto; background: #fff; color: #111; font-family: "Malgun Gothic", "Apple SD Gothic Neo", sans-serif; font-size: 12px }
  #zonePrint * { box-sizing: border-box }
  #zonePrint .zp-bar { position: sticky; top: 0; z-index: 1; display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; padding: 10px 14px; background: #eef1f4; border-bottom: 1px solid #ccc; color: #111 }
  #zonePrint .zp-bar b { font-size: 15px } #zonePrint .zp-bar select, #zonePrint .zp-bar button { font: inherit; font-size: 14px; padding: 5px 10px; color: #111 }
  #zonePrint .zp-bar .zp-go { background: #1f5fbf; color: #fff; border: 0; border-radius: 6px; font-weight: 700 }
  #zonePrint .zp-bar .zp-x { background: #fff; border: 1px solid #999; border-radius: 6px }
  #zonePrint .zp-bar small { color: #555; flex-basis: 100% }
  #zonePrint main { padding: 10px 14px }
  #zonePrint .zone { margin: 0 0 16px; break-inside: avoid }
  #zonePrint .zh { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 4px 10px; border-bottom: 2px solid #111; padding: 5px 0 4px; margin-bottom: 4px }
  #zonePrint .zh h2 { margin: 0; font-size: 16px; color: #111 } #zonePrint .zh h2 span { display: inline-block; line-height: 1.35; margin-left: 8px; padding: 1px 8px; border: 2px solid #111; border-radius: 4px; font-size: 15px }
  #zonePrint .zm { color: #444; font-size: 11px }
  #zonePrint .zh h2 small.zw { margin-left: 8px; font-size: 11px; font-weight: 400; color: #555 }
  #zonePrint table { width: 100%; border-collapse: collapse; background: #fff; font-size: 12px }
  #zonePrint th, #zonePrint td { border: 1px solid #999; padding: 3px 5px; text-align: left; vertical-align: top; white-space: normal; color: #111 }
  #zonePrint th { background: #f0f0f0; font-weight: 700; font-size: 11px } #zonePrint td.num { text-align: right; font-family: Consolas, monospace; white-space: nowrap }
  #zonePrint .n { width: 30px; text-align: center } #zonePrint .ck { width: 46px } #zonePrint tr { break-inside: avoid }
  #zonePrint .empty { color: #666; padding: 20px }
  #zonePrint .zp-bar label { white-space: nowrap }
  #zonePrint.nosum .zs, #zonePrint.nolocsum .locsum, #zonePrint.nowt .wt { display: none }
  #zonePrint .locsum .zh { border-bottom-style: double; border-bottom-width: 3px } #zonePrint .locsum .zh h2 span { background: #111; color: #fff }
  #zonePrint table.fix { table-layout: fixed } #zonePrint table.fix td { overflow-wrap: anywhere }
  #zonePrint .zs { margin: 6px 0 0 34px; break-inside: avoid }
  #zonePrint .zs-h { font-size: 11px; font-weight: 700; margin-bottom: 2px } #zonePrint .zs-h small { font-weight: 400; color: #555; margin-left: 4px }
  #zonePrint .zs table { font-size: 11px } #zonePrint .zs th { background: #f7f7f7 }
  #zonePrint.pp .zone.on ~ .zone.on { break-before: page }
  #zonePrint .zone.off { display: none }
  #zonePrint .seg { display: inline-flex; border: 1px solid #1f5fbf; border-radius: 6px; overflow: hidden }
  #zonePrint .zp-bar .seg button { border: 0; border-radius: 0; background: #fff; color: #1f5fbf; font-weight: 700; padding: 6px 14px } #zonePrint .zp-bar .seg button[aria-pressed="true"] { background: #1f5fbf; color: #fff }
  #zonePrint:not(.byitem) .mi, #zonePrint.byitem .mz { display: none } #zonePrint .zp-bar select { max-width: 230px }
  #zonePrint .pit td, #zonePrint .pit th { vertical-align: middle; padding: 4px 7px }
  #zonePrint .pit tbody { break-inside: avoid; border-top: 2px solid #111; border-bottom: 2px solid #111 }
  #zonePrint .pi-nm b { display: block; font-size: 14px } #zonePrint .pi-nm span { color: #444; font-size: 11px }
  #zonePrint .pi-l b { display: block; font-size: 13px } #zonePrint .pi-l span { color: #444; font-size: 11px } #zonePrint .pi-lf td { border-top: 1.5px solid #555 }
  #zonePrint .pi-z { font-weight: 700; font-size: 14px } #zonePrint .pi-ex { font-size: 14px }
  #zonePrint .pi-sum td { background: #f0f0f0; font-weight: 700 } #zonePrint .pi-sum td.num { font-size: 13px }
  @media print {
    @page { size: A4; margin: 12mm }
    html.zp-printing body > *:not(#zonePrint) { display: none !important }
    html.zp-printing, html.zp-printing body { background: #fff !important; zoom: 1 !important }
    #zonePrint { position: static; overflow: visible }
    #zonePrint .zp-bar { display: none }
    #zonePrint main { padding: 0 }
  }`;
  window.openZonePrint = function (opt) {
    if (!document.getElementById("zonePrintCss")) {
      const st = document.createElement("style"); st.id = "zonePrintCss"; st.textContent = CSS; document.head.appendChild(st);
    }
    document.getElementById("zonePrint")?.remove();
    // 장소는 locOrder 순서, 구역은 숫자 순서(1, 2, 10 …), 구역 없는 입력은 맨 뒤
    const secs = opt.sections.slice().sort((a, b) =>
      (a.locOrder ?? 0) - (b.locOrder ?? 0) || (a.zone === "" ? 1 : 0) - (b.zone === "" ? 1 : 0) || natural(a.zone, b.zone));
    const locs = [...new Map(secs.map(s => [s.loc, s.locName])).entries()];
    const now = new Date();
    const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    secs.forEach((s, i) => s.idx = i);
    // 칸 너비를 고정해서 구역마다 표의 칸이 위아래로 맞게 한다 (widths: 머리글마다 %, No 칸은 따로).
    // 중량 칸(머리글에 '중량')은 class wt → [중량] 끄면 칸째 숨긴다
    const wtIdx = hs => (hs || []).map((h, j) => /중량/.test(h) ? j : -1).filter(j => j >= 0);
    const W = wtIdx(opt.headers), WS = wtIdx(opt.sum && opt.sum.headers);
    const cols = (w, no, wi) => w && w.length ? `<colgroup>${no ? `<col style="width:34px">` : ""}${w.map((x, j) => `<col class="${wi.includes(j) ? "wt" : ""}" style="width:${x}%">`).join("")}</colgroup>` : "";
    const cls = (j, nums, wi) => [(nums || []).includes(j) ? "num" : "", wi.includes(j) ? "wt" : ""].join(" ").trim();
    const table = (hs, widths, nums, wi, rows, no) => `<table class="fix">${cols(widths, no, wi)}<thead><tr>${no ? `<th class="n">No</th>` : ""}${hs.map((h, j) => `<th class="${wi.includes(j) ? "wt" : ""}">${esc(h)}</th>`).join("")}</tr></thead>
        <tbody>${rows.map((r, i) => `<tr>${no ? `<td class="n">${i + 1}</td>` : ""}${r.map((c, j) => `<td class="${cls(j, nums, wi)}">${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
    const tot = t => t ? " · " + esc(t).replace(/ · ([\d,.]+ kg)$/, `<span class="wt"> · $1</span>`) : "";
    const body = secs.map(s => `
      <section class="zone on" data-loc="${esc(s.loc)}" data-z="${esc(s.zone)}" data-i="${s.idx}">
        <div class="zh"><h2>${esc(s.locName)}<span>구역 ${esc(s.zone || "없음")}</span>${s.who ? `<small class="zw">입력 ${esc(s.who)}</small>` : ""}</h2><div class="zm">${esc(opt.title)} · ${esc(opt.month)} · ${s.rows.length}건${tot(s.total)}</div></div>
        ${table(opt.headers, opt.widths, opt.numCols, W, s.rows, true)}
        ${s.sum && s.sum.length && opt.sum ? `<div class="zs"><div class="zs-h">품목별 합계 <small>같은 품목·규격은 합쳐서</small></div>
        ${table(opt.sum.headers, opt.sum.widths, opt.sum.numCols, WS, s.sum)}</div>` : ""}
      </section>`).join("") || `<p class="empty">구역이 들어간 입력이 없습니다.</p>`;
    // 장소 전체 합계 (opt.locSum[장소] = {rows, total}): 그 장소 구역들 뒤에 붙는다 (사용자 요청 2026-12-09)
    const locSum = ([k, n]) => {
      const ls = opt.locSum && opt.locSum[k];
      if (!ls || !opt.sum) return "";
      const nz = secs.filter(s => s.loc === k && s.zone).length + "개" + (secs.some(s => s.loc === k && !s.zone) ? " + 구역 없음" : "");
      return `<section class="zone locsum on" data-loc="${esc(k)}" data-ls="1">
        <div class="zh"><h2>${esc(n)}<span>전체 합계</span></h2><div class="zm">${esc(opt.title)} · ${esc(opt.month)} · 구역 ${nz}${tot(ls.total)}</div></div>
        ${table(opt.sum.headers, opt.sum.widths, opt.sum.numCols, WS, ls.rows)}</section>`;
    };
    const el = document.createElement("div");
    el.id = "zonePrint";
    // 위 선택 줄: 장소·구역 고르기, 구역 순서, 품목별 합계·장소 전체 합계·중량 보이기, 구역마다 새 쪽 (2026-12-09)
    const hasSum = secs.some(s => s.sum && s.sum.length) && opt.sum, hasLoc = !!(opt.locSum && opt.sum), hasWt = W.length > 0;
    el.innerHTML = `<div class="zp-bar"><b>${esc(opt.title)} ${opt.items ? "" : "구역별 "}실사표</b><span>${esc(opt.month)} · 출력 ${stamp}</span>
      ${opt.items ? `<span class="seg"><button data-md="z" aria-pressed="true">구역별</button><button data-md="i" aria-pressed="false">품목별</button></span>` : ""}
      <label>장소 <select class="zp-loc"><option value="">전체</option>${locs.map(([k, n]) => `<option value="${esc(k)}">${esc(n)}</option>`).join("")}</select></label>
      ${opt.items ? `<label class="mi">품목군 <select class="zp-grp"></select></label><label class="mi">품목 <select class="zp-item"></select></label>` : ""}
      <label class="mz">구역 <select class="zp-zone"></select></label>
      <label class="mz">구역 순서 <select class="zp-ord"><option value="num">구역 번호순</option><option value="time">입력한 순서</option></select></label>
      ${hasSum ? `<label class="mz"><input type="checkbox" class="zp-sum" checked> 품목별 합계</label>` : ""}
      ${hasLoc ? `<label class="mz"><input type="checkbox" class="zp-ls" checked> 장소 전체 합계</label>` : ""}
      ${hasWt ? `<label><input type="checkbox" class="zp-wt" checked> 중량</label>` : ""}
      <label class="mz"><input type="checkbox" class="zp-pp"> 구역마다 새 쪽</label>
      <button class="zp-go">인쇄</button><button class="zp-x">닫기</button>
      <small>PC에서 열면 깔끔하게 인쇄됩니다. 인쇄 창에서 'PDF로 저장'도 됩니다. <span class="mz">같은 품목도 구역이 다르면 따로 나옵니다.</span><span class="mi">한 품목이 어느 구역에 몇 本씩 있는지 모아서 나옵니다.</span></small></div>
      <main class="mz">${body}${locs.map(locSum).join("")}</main>${opt.items ? `<main class="mi zp-items"></main>` : ""}`;
    document.body.appendChild(el);
    const $q = c => el.querySelector(c);
    // 구역 고르기: 장소를 고르면 그 장소 구역만, 전체면 '장소 구역'으로. 구역 하나를 고르면 장소 전체 합계는 숨긴다
    const fillZones = () => {
      const lv = $q(".zp-loc").value;
      $q(".zp-zone").innerHTML = `<option value="">전체</option>` + secs.filter(s => !lv || s.loc === lv)
        .map(s => `<option value="${esc(s.loc + "|" + s.zone)}">${lv ? "" : esc(s.locName) + " "}${esc(s.zone || "구역 없음")}</option>`).join("");
    };
    const filter = () => {
      const lv = $q(".zp-loc").value, zv = $q(".zp-zone").value;
      el.querySelectorAll(".zone").forEach(z => {
        const on = (!lv || z.dataset.loc === lv) && (!zv || (!z.dataset.ls && z.dataset.loc + "|" + z.dataset.z === zv));
        z.classList.toggle("on", on); z.classList.toggle("off", !on);
      });
    };
    fillZones();
    $q(".zp-loc").onchange = () => { fillZones(); filter(); if (opt.items) { fillItems(); drawItems() } };
    /* 품목별 표 (2026-12-28): 장소·품목군·품목을 고를 때마다 다시 그린다 */
    const inLoc = () => { const lv = $q(".zp-loc").value; return (opt.items || []).filter(x => !lv || x.loc === lv) };
    const fillSel = (sel, pairs) => { const old = sel.value; sel.innerHTML = `<option value="">전체</option>` + pairs.map(([k, n]) => `<option value="${esc(k)}">${esc(n)}</option>`).join(""); sel.value = pairs.some(p => p[0] === old) ? old : "" };
    const fillItems = () => {
      const list = inLoc().slice().sort((a, b) => a.ord - b.ord);
      fillSel($q(".zp-grp"), [...new Map(list.map(x => [x.grp, x.grp])).entries()]);
      const gv = $q(".zp-grp").value;
      fillSel($q(".zp-item"), [...new Map(list.filter(x => !gv || x.grp === gv).map(x => [x.key, (gv ? "" : x.grp + " ") + x.name])).entries()]);
    };
    const nf = n => Math.round(n).toLocaleString("ko-KR"), kf = n => (Math.round(n * 10) / 10).toLocaleString("ko-KR");
    const drawItems = () => {
      const lv = $q(".zp-loc").value, gv = $q(".zp-grp").value, iv = $q(".zp-item").value;
      const list = inLoc().filter(x => (!gv || x.grp === gv) && (!iv || x.key === iv));
      const by = new Map(); for (const x of list) { if (!by.has(x.key)) by.set(x.key, []); by.get(x.key).push(x) }
      const qs = a => a.reduce((s, x) => s + x.qty, 0), ks = a => a.reduce((s, x) => s + (x.kg || 0), 0), kt = a => a.some(x => x.kg != null) ? kf(ks(a)) : "";
      const tb = [...by.values()].sort((a, b) => a[0].ord - b[0].ord || natural(a[0].key, b[0].key)).map(L => {
        L.sort((a, b) => a.locOrder - b.locOrder || (a.zone === "" ? 1 : 0) - (b.zone === "" ? 1 : 0) || natural(a.zone, b.zone) || String(a.ts || "").localeCompare(String(b.ts || "")));
        const many = L.length > 1, nl = new Set(L.map(x => x.loc)).size, nz = new Set(L.map(x => x.loc + "|" + x.zone)).size;
        return `<tbody>${L.map((x, i) => {
          const p = L[i - 1], fl = !p || p.loc !== x.loc, fz = fl || p.zone !== x.zone, ll = L.filter(y => y.loc === x.loc), lz = ll.filter(y => y.zone === x.zone);
          return `<tr class="${!lv && fl && i ? "pi-lf" : ""}">${i ? "" : `<td class="pi-nm" rowspan="${L.length + (many ? 1 : 0)}"><b>${esc(x.name)}</b><span>${esc(x.grp)}</span></td>`}${!lv && fl ? `<td class="pi-l" rowspan="${ll.length}"><b>${esc(x.locName)}</b>${ll.length > 1 ? `<span>소계 ${nf(qs(ll))}本</span>` : ""}</td>` : ""}${fz ? `<td class="pi-z" rowspan="${lz.length}">${esc(x.zone || "없음")}</td>` : ""}<td class="pi-ex">${esc(x.expr)}</td><td class="num">${nf(x.qty)}</td><td class="num wt">${x.kg == null ? "" : kf(x.kg)}</td></tr>`;
        }).join("")}${many ? `<tr class="pi-sum"><td colspan="${lv ? 2 : 3}">합계 · ${lv ? "" : `장소 ${nl}곳 · `}구역 ${nz}곳 · ${L.length}건</td><td class="num">${nf(qs(L))}</td><td class="num wt">${kt(L)}</td></tr>` : ""}</tbody>`;
      }).join("");
      const ws = lv ? [31, 13, 29, 13, 14] : [26, 15, 12, 22, 12, 13], hs = ["품목", ...(lv ? [] : ["장소"]), "구역", "입력식", "수량(本)", "중량(kg)"];
      $q(".zp-items").innerHTML = !list.length ? `<p class="empty">고른 조건에 맞는 입력이 없습니다.</p>` : `<section class="pit"><div class="zh"><h2>${esc(lv ? list[0].locName : "전체 장소")}<span>품목별</span></h2><div class="zm">${esc(opt.title)} · ${esc(opt.month)} · 품목 ${by.size}개 · ${list.length}건 · 합계 ${nf(qs(list))}本<span class="wt"> · ${kf(ks(list))} kg</span></div></div>
        <table class="fix"><colgroup>${ws.map((x, j) => `<col class="${j === ws.length - 1 ? "wt" : ""}" style="width:${x}%">`).join("")}</colgroup><thead><tr>${hs.map((h, j) => `<th class="${j === hs.length - 1 ? "wt" : ""}">${h}</th>`).join("")}</tr></thead>${tb}</table></section>`;
    };
    if (opt.items) {
      fillItems(); drawItems();
      $q(".zp-grp").onchange = () => { fillItems(); drawItems() };
      $q(".zp-item").onchange = drawItems;
      el.querySelectorAll("[data-md]").forEach(b => b.onclick = () => {
        el.classList.toggle("byitem", b.dataset.md === "i"); el.scrollTop = 0;
        el.querySelectorAll("[data-md]").forEach(x => x.setAttribute("aria-pressed", x === b));
      });
    }
    $q(".zp-zone").onchange = filter;
    $q(".zp-pp").onchange = e => el.classList.toggle("pp", e.target.checked);
    if (hasSum) $q(".zp-sum").onchange = e => el.classList.toggle("nosum", !e.target.checked);
    if (hasLoc) $q(".zp-ls").onchange = e => el.classList.toggle("nolocsum", !e.target.checked);
    if (hasWt) $q(".zp-wt").onchange = e => el.classList.toggle("nowt", !e.target.checked);
    // 구역 순서: 번호순(기본) / 그 구역에 처음 입력한 시각 순. 장소 순서는 그대로, 장소 전체 합계는 그 장소 맨 뒤
    const arrange = byTime => {
      const order = secs.slice().sort((a, b) => byTime ? (a.locOrder ?? 0) - (b.locOrder ?? 0) || String(a.first || "").localeCompare(String(b.first || "")) : a.idx - b.idx);
      const main = el.querySelector("main");
      for (const [k] of locs) {
        order.filter(s => s.loc === k).forEach(s => { const n = main.querySelector(`.zone[data-i="${s.idx}"]`); if (n) main.appendChild(n) });
        const ls = [...main.querySelectorAll(".locsum")].find(n => n.dataset.loc === k); if (ls) main.appendChild(ls);
      }
    };
    arrange(false);
    el.querySelector(".zp-ord").onchange = e => arrange(e.target.value === "time");
    // 이 화면이 떠 있는 동안에는 브라우저 메뉴로 인쇄해도 표만 나가게 한다
    const on = () => document.documentElement.classList.add("zp-printing");
    const off = () => document.documentElement.classList.remove("zp-printing");
    window.addEventListener("beforeprint", on);
    window.addEventListener("afterprint", off);
    el.querySelector(".zp-x").onclick = () => { el.remove(); off(); window.removeEventListener("beforeprint", on); window.removeEventListener("afterprint", off) };
    el.querySelector(".zp-go").onclick = () => { on(); window.print() };
  };

  /* 구역(TAG NO.) 정하기 키패드 (2026-12-01, 반기 실사용)
   * 폰 기본 키보드를 띄우지 않고 앱 자체 키패드(숫자와 -)로만 받는다. 일부 폰에서 키보드 입력칸이 안 넘어가던 문제와
   * 수량 칸에 구역을 잘못 넣는 실수를 막으려고, 구역은 입력 창이 아니라 이 창에서만 바꾼다.
   * openZonePad({ title, place, current, recent:[...], onOk(zone), onClose(), check:false }) */
  /* 구역 번호 정리 (2026-12-28): 앞의 0 과 끝의 - 를 뗀다. 05 와 5, 12- 와 12 가 다른 구역으로 갈라지지 않게 */
  window.normZone = z => String(z ?? "").trim().split("-").filter(Boolean).map(x => /^\d+$/.test(x) ? x.replace(/^0+(?=\d)/, "") : x).join("-");
  window.openZonePad = function (opt) {
    document.getElementById("zonePad")?.remove();
    let val = "", warn = false, ptrAt = 0, lp = null;
    const el = document.createElement("div");
    el.id = "zonePad";
    const keys = [["7", "8", "9", "back"], ["4", "5", "6", "-"], ["1", "2", "3", "clear"]];
    const label = k => k === "back" ? "⌫" : k === "clear" ? "지움" : k;
    const cls = k => k === "back" || k === "clear" ? "k fn" : k === "-" ? "k op" : "k";
    const recent = (opt.recent || []).filter(z => z && z !== opt.current).slice(0, 8);
    el.innerHTML = `<div class="scrim zpad-scrim" data-zact="x"></div>
      <div class="zpad" role="dialog" aria-modal="true" aria-label="구역 정하기">
        <div class="zpad-h"><div><b>${esc(opt.title || "구역 정하기")}</b><small>${esc(opt.place || "")}</small></div><button class="zpad-x" data-zact="x" aria-label="닫기">✕</button></div>
        <div class="zpad-disp"><span>구역</span><b id="zpVal"></b></div>
        <div class="zpad-warn" id="zpWarn" hidden></div>
        ${opt.current ? `<div class="zpad-cur">지금 구역 <b>${esc(opt.current)}</b> · 그대로 두려면 [닫기]</div>` : `<div class="zpad-cur">담당자가 정한 구역 번호를 넣으세요 (꼬리표 대신)</div>`}
        ${recent.length ? `<div class="zpad-recent"><span>최근</span>${recent.map(z => `<button class="chip" data-zpick="${esc(z)}">${esc(z)}</button>`).join("")}</div>` : ""}
        <div class="keys">${keys.map(r => r.map(k => `<button class="${cls(k)}" data-zk="${k}">${label(k)}</button>`).join("")).join("")}
          <button class="k" data-zk="0">0</button><button class="k save" data-zact="ok" style="grid-column: span 3">확인</button></div>
      </div>`;
    document.body.appendChild(el);
    const draw = () => {
      el.querySelector("#zpVal").innerHTML = val ? esc(val) : `<i>${opt.current ? esc(opt.current) + " →" : "예: 102"}</i>`;
      const b = el.querySelector('[data-zact="ok"]'), w = el.querySelector("#zpWarn");
      b.disabled = !window.normZone(val); b.textContent = warn ? "이 번호가 맞음" : "확인";
      w.hidden = !warn; w.textContent = warn ? `구역 번호가 깁니다 (${window.normZone(val)}). 수량을 넣은 것은 아닌지 확인해 주세요.` : "";
    };
    const close = () => { clearTimeout(lp); el.remove(); document.removeEventListener("keydown", onKey, true); opt.onClose && opt.onClose() };
    // 숫자가 4자리 넘게 이어지면(수량을 잘못 넣은 경우) 한 번 묻는다. 이미 쓰고 있는 구역이면 묻지 않는다
    const isLong = z => opt.check !== false && /\d{4}/.test(z) && z !== opt.current && !(opt.recent || []).includes(z);
    const okTyped = () => { const z = window.normZone(val); if (!z) return; if (!warn && isLong(z)) { warn = true; draw(); return } ok(z) };
    const ok = z => { z = String(z || "").trim().slice(0, 30); if (!z) return; close(); opt.onOk && opt.onOk(z) };
    const press = k => {
      warn = false;
      if (k === "back") val = val.slice(0, -1);
      else if (k === "clear") val = "";
      else if (k === "-") { if (val && !val.endsWith("-") && val.length < 30) val += "-" }
      else if (val.length < 30) val += k;
      draw();
    };
    // 숫자는 손가락이 닿는 순간 받는다 (수량 키패드와 같게, 2026-12-28). 뒤따르는 click 은 무시. ⌫ 는 0.5초 누르면 다 지움
    el.addEventListener("pointerdown", ev => {
      const t = ev.button > 0 ? null : ev.target.closest("[data-zk]");
      if (!t) return;
      ptrAt = Date.now(); press(t.dataset.zk);
      clearTimeout(lp);
      if (t.dataset.zk === "back") lp = setTimeout(() => { press("clear"); navigator.vibrate?.(30) }, 500);
    });
    ["pointerup", "pointercancel", "pointerleave"].forEach(n => el.addEventListener(n, () => clearTimeout(lp)));
    el.addEventListener("click", ev => {
      ev.stopPropagation();
      const t = ev.target.closest("[data-zk], [data-zact], [data-zpick]");
      if (!t) return;
      if (t.dataset.zk) { if (Date.now() - ptrAt > 1500) press(t.dataset.zk) }
      else if (t.dataset.zpick) ok(t.dataset.zpick);
      else if (t.dataset.zact === "ok") okTyped();
      else if (t.dataset.zact === "x") close();
    });
    // PC 키보드도 받는다 (뒤의 입력 창 키패드로 새지 않게 먼저 가로챈다)
    function onKey(ev) {
      const m = { Backspace: "back", Delete: "clear", "-": "-" };
      if (/^\d$/.test(ev.key)) press(ev.key);
      else if (m[ev.key]) press(m[ev.key]);
      else if (ev.key === "Enter") okTyped();
      else if (ev.key === "Escape") close();
      else return;
      ev.preventDefault(); ev.stopPropagation();
    }
    document.addEventListener("keydown", onKey, true);
    draw();
  };
})();
