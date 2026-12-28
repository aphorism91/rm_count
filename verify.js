/* 검증 화면 (2026-12-17): 예전에 꼬리표를 보며 전수로 세던 것을 앱에서 한다.
 * 관리자·검증 담당자가 장소를 고르고, 자재에 붙은 구역 번호를 눌러 나온 품목을 세어 [맞음] 또는 [수량 고침]을 누른다.
 * 자재는 있는데 목록에 없으면 [빠진 품목 추가]. 확인한 뒤 현장에서 값을 바꾸면 "다시 확인"이 된다.
 * 구역을 안 쓰는 달(6·12월 말고)은 구역 고르기 없이 그 장소 품목이 바로 나온다.
 * app.js 보다 먼저 불러오고, app.js 의 함수(S, active, verState …)는 화면을 그릴 때 쓴다 */
(function () {
  "use strict";
  const zn = z => z ? `구역 ${z}` : "구역 없음";
  const byZone = (a, b) => !a ? 1 : !b ? -1 : a.localeCompare(b, "ko", { numeric: true });
  const left = list => list.filter(e => { const s = verState(e); return !s || s === "redo" });
  /* 그 장소 입력을 구역별로 */
  function groups() {
    const m = new Map();
    for (const e of active()) if (e.loc === S.loc) { const z = e.zone || ""; if (!m.has(z)) m.set(z, []); m.get(z).push(e) }
    return [...m.entries()].sort((a, b) => byZone(a[0], b[0]));
  }
  const exprQty = (expr, qty) => /[×+]/.test(expr) ? `${esc(expr)} = ${fmtInt(qty)}` : fmtInt(qty);

  function card(e) {
    const it = entryItem(e), st = verState(e), v = S.ver[e.id];
    const ok = st && st !== "redo";
    const wt = it ? weightOf(it, e.qty) : 0;
    const head = it ? `<div class="g">${esc(grpLabel(it.grp))}</div><div class="s">${specHtml(it)}</div>` : `<div class="s">${esc(entryLabel(e))}</div>`;
    // 결과 문구 (2026-12-18): 수량을 고쳤는지, 구역만 옮겼는지 나눠 보여준다 (서버는 둘 다 '고침'으로 남긴다)
    const zoneOnly = st === "고침" && v && (v.from || "") === v.expr;
    const done = !ok ? "" : st === "맞음" ? "✓ 맞음" : st === "추가" ? "✓ 빠진 것 추가" : zoneOnly ? `✓ 구역 옮김 → ${esc(v.zone || "없음")}` : `✓ 수량 고침 ${esc(v.from || "")} → ${esc(v.expr)}`;
    return `<div class="vcard${ok ? " ok" : st === "redo" ? " redo" : ""}">
      ${head}
      <div class="q"><span class="ex">${esc(e.expr)}</span><span class="t">${fmtInt(e.qty)}<small>本${wt ? ` · ${fmt(wt)} kg` : ""}</small></span></div>
      <div class="i">${esc(zn(e.zone))} · ${esc(whoName(e.by))} ${fmtTime(e.ts)}${e.memo ? ` · 메모: ${esc(e.memo)}` : ""}${st === "redo" ? ` · <b>확인한 뒤 바뀌었습니다 (확인한 값 ${esc(v.expr)}${(v.zone || "") !== (e.zone || "") ? `, ${esc(zn(v.zone))}` : ""})</b>` : ""}</div>
      ${ok ? `<div class="vdone"><span>${done} · ${esc(v.by)}</span><button data-v="undo" data-id="${esc(e.id)}">되돌리기</button></div>`
        : `<div class="vacts"><button class="yes" data-v="ok" data-id="${esc(e.id)}">✓ 맞음</button><button data-v="fix" data-id="${esc(e.id)}">수량 다름</button><button data-v="zfix" data-id="${esc(e.id)}">구역 다름</button></div>`}
    </div>`;
  }

  window.renderVerify = function () {
    const el = $("verView"); if (!el || !S.cat) return;
    if (!S.verOk) {
      el.innerHTML = `<div class="empty">${S.online === false ? "통신이 안 되어 검증 자료를 받지 못했습니다." : S.syncedAt ? "저장소가 아직 새 버전이 아닙니다.<br>Apps Script에 새 Code.gs를 붙여 넣고 새 버전으로 배포해 주세요." : "검증 자료를 불러오는 중입니다."}</div>`;
      return;
    }
    const gs = groups(), all = gs.flatMap(g => g[1]), name = locName(S.loc);
    const c = verCount(all), redo = all.filter(e => verState(e) === "redo").length;
    const zoned = zoneOn() || gs.some(g => g[0]);
    if (S.vz !== null && zoned && !gs.some(g => g[0] === S.vz)) S.vz = null;
    const lockTxt = isLocked(S.loc) ? "현장 입력이 끝나 잠긴 장소입니다." : "현장이 아직 잠그지 않았습니다. 입력이 더 들어올 수 있습니다.";
    const prog = `<div class="vprog"><div class="vprog-h"><b>${esc(name)} 검증</b><span>${c.done} / ${c.n}건</span></div>
      <div class="vbar"><i style="width:${c.n ? c.done / c.n * 100 : 0}%"></i></div>
      <p>${!c.n ? "아직 현장 입력이 없습니다." : c.done === c.n ? "모두 확인했습니다." : `남은 ${c.n - c.done}건${zoned ? ` · 구역 ${gs.filter(g => !left(g[1]).length).length}/${gs.length} 끝` : ""}`}${redo ? ` · <b>다시 확인 ${redo}건</b>` : ""} · ${lockTxt}</p></div>`;
    const addBtn = `<button class="addcustom" data-v="add">＋ ${zoned && S.vz ? `${esc(zn(S.vz))}에 ` : ""}빠진 품목 추가</button>`;
    const todoChip = `<div class="filters" style="padding-top:10px"><button class="chip" data-v="todo" aria-pressed="${S.vtodo}">안 센 것만 보기</button></div>`;

    // 구역 안: 입력한 순서대로 (현장에서 세는 순서와 같다). 구역을 안 쓰는 달은 집계표 품목 순서
    if (S.vz !== null || !zoned) {
      const list = (zoned ? (gs.find(g => g[0] === S.vz) || [0, []])[1] : all).slice()
        .sort(zoned ? (a, b) => String(a.ts || "").localeCompare(String(b.ts || "")) : (a, b) => (a.r ?? 1e9) - (b.r ?? 1e9) || String(a.ts).localeCompare(String(b.ts)));
      const rest = left(list), show = S.vtodo ? rest : list;
      const at = gs.findIndex(g => g[0] === S.vz);  // 다음 구역: 지금 구역 뒤부터, 없으면 앞에서 빠뜨린 구역
      const next = zoned && !rest.length ? [...gs.slice(at + 1), ...gs.slice(0, at)].find(g => left(g[1]).length) : null;
      el.innerHTML = (zoned ? `<div class="vtop"><button class="btn ghost" data-v="back">← 구역 목록</button><div><b>${esc(zn(S.vz))}</b><small>${esc(name)} · ${list.length - rest.length}/${list.length}건 확인</small></div></div>` : prog)
        + todoChip
        + (show.map(card).join("") || `<div class="empty">${list.length ? "안 센 것이 없습니다." : "아직 입력이 없습니다."}</div>`)
        + (zoned && !rest.length ? `<button class="btn vnext" data-v="${next ? "zone" : "back"}" data-z="${esc(next ? next[0] : "")}">${next ? `확인 끝 · 다음 ${esc(zn(next[0]))}` : "모든 구역 확인 끝 · 구역 목록으로"}</button>` : "")
        + addBtn;
      return;
    }

    // 구역 고르기
    const shown = gs.filter(g => !S.vtodo || left(g[1]).length);
    const fixes = all.filter(e => ["고침", "추가"].includes(verState(e)));
    el.innerHTML = prog
      + `<div class="vfind"><button class="btn" data-v="find">구역 번호로 찾기</button></div>`
      + todoChip
      + `<div class="vzones">${shown.map(([z, list]) => {
        const r = left(list).length, re = list.some(e => verState(e) === "redo");
        return `<button class="vz${z ? "" : " none"}${re ? " redo" : r ? "" : " done"}" data-v="zone" data-z="${esc(z)}"><b>${z ? esc(z) : "구역 없음"}</b><small>${re ? "다시 확인" : r ? `${list.length - r}/${list.length}건` : `✓ ${list.length}건`}</small></button>` }).join("")}</div>`
      + (shown.length ? "" : `<div class="empty">${gs.length ? "안 센 구역이 없습니다." : "아직 입력이 없습니다."}</div>`)
      + (fixes.length ? `<div class="vsec">검증에서 고치거나 추가한 것 ${fixes.length}건</div><div class="card">${fixes.map(e => { const v = S.ver[e.id];
        return `<div class="vfix"><span>${esc(entryLabel(e))}<small>${esc(zn(e.zone))} · 입력 ${esc(whoName(v.st === "추가" ? "없음" : e.by))} · 확인 ${esc(v.by)}</small></span><span>${v.st === "추가" ? `추가 ${exprQty(e.expr, e.qty)}` : (v.from || "") === v.expr ? `구역 → ${esc(v.zone || "없음")}` : `${esc(v.from || "")} → ${exprQty(e.expr, e.qty)}`}</span></div>` }).join("")}</div>` : "")
      + addBtn;
  };

  /* ---------- 빠진 품목 고르기 ---------- */
  const root = () => document.getElementById("verRoot") || document.body.appendChild(Object.assign(document.createElement("div"), { id: "verRoot" }));
  let pq = "", pz = "";
  function openPick(zone) {
    pq = ""; pz = zone || "";
    root().innerHTML = `<div class="scrim" data-v="pclose"></div>
      <div class="gpick" role="dialog" aria-modal="true" aria-label="빠진 품목 고르기" style="height:75%">
        <div class="gpick-h"><b>빠진 품목 추가</b><small>${esc(locName(S.loc))}${pz ? " · " + esc(zn(pz)) : ""}</small><button class="x" data-v="pclose" aria-label="닫기">✕</button></div>
        <div class="search"><input id="vpq" type="search" placeholder="규격·길이 검색 (예: 250 4820)" autocomplete="off"></div>
        <div class="gpick-list" id="vpList"></div></div>`;
    drawPick(); $("vpq").focus();
  }
  function drawPick() {
    const words = pq.toLowerCase().replace(/×/g, "x").split(/\s+/).filter(Boolean);
    const list = S.items.filter(it => words.every(w => it.hay.includes(w)));
    $("vpList").innerHTML = list.slice(0, 80).map(it => `<button class="gopt" data-v="pick" data-r="${it.r}"><span>${specHtml(it)}</span><small>${esc(grpLabel(it.grp))}</small></button>`).join("")
      + (list.length > 80 ? `<div class="empty">${list.length - 80}개 더 있습니다. 규격이나 길이를 넣어 좁혀 주세요.</div>` : "")
      + `<button class="gopt" data-v="pick" data-r=""><span>목록에 없는 품목 직접 넣기</span><small>품명·길이</small></button>`;
  }
  const closePick = () => { root().innerHTML = "" };
  document.addEventListener("input", ev => { if (ev.target.id === "vpq") { pq = ev.target.value; drawPick() } });

  document.addEventListener("click", ev => {
    const t = ev.target.closest("[data-v]"); if (!t) return;
    const act = t.dataset.v, e = t.dataset.id ? S.entries.find(x => x.id === t.dataset.id) : null;
    const top = () => window.scrollTo({ top: 0 });
    if (act === "zone") { S.vz = t.dataset.z; window.renderVerify(); top(); return }
    if (act === "back") { S.vz = null; window.renderVerify(); top(); return }
    if (act === "todo") { S.vtodo = !S.vtodo; window.renderVerify(); return }
    if (act === "ok" && e) { setVer(e, true); return }
    if (act === "undo" && e) { setVer(e, false); return }
    if (act === "fix" && e) { openSheet(e.r, { editing: e, ver: true, loc: e.loc, zone: e.zone || "", memo: e.memo || "", cname: e.custom?.name || "", clen: e.custom?.len || "" }); return }
    if (act === "zfix" && e) {
      // 수량은 맞는데 자재에 붙은 구역 번호가 다를 때: 구역만 바꾸고 확인 처리 (현장이 넣은 구역은 수정이력에 남는다)
      if (!canVerify()) { toast("검증 담당자나 관리자만 할 수 있습니다"); return }
      zonePad({ title: "실제 구역 번호", place: `${locName(e.loc)} · ${entryLabel(e)}`, current: e.zone || "", recent: recentZones(e.loc), onOk: z => {
        if (z === (e.zone || "")) { setVer(e, true); toast("구역이 같아 [맞음]으로 확인했습니다"); return }
        editEntry(e, e.expr, e.qty, e.memo || "", z, true);
      } });
      return;
    }
    if (act === "add") { openPick(S.vz); return }
    if (act === "pclose") { closePick(); return }
    if (act === "pick") { const r = t.dataset.r === "" ? null : Number(t.dataset.r); closePick(); openSheet(r, { ver: true, loc: S.loc, zone: pz }); return }
    if (act === "find") {
      // 현장에서 자재에 붙은 번호를 보고 찾는다. 앱에 없는 번호면 빠진 입력이므로 바로 추가하게 한다
      zonePad({ check: false, title: "구역 번호로 찾기", place: `${locName(S.loc)} · 자재에 붙은 번호`, current: "", recent: [], onOk: z => {
        const hit = groups().find(g => g[0] === z || window.normZone(g[0]) === z);
        if (hit) { S.vz = hit[0]; window.renderVerify(); top(); return }
        toast(`${locName(S.loc)}에 구역 ${z} 입력이 없습니다. 빠진 품목이면 골라서 넣어 주세요.`); openPick(z);
      } });
    }
  });
})();
