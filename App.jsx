import React, { useState, useEffect, useRef } from "react";
import {
  Clock, ChevronDown, ChevronRight, Plus, X, RotateCcw, Check,
  AlertTriangle, ListChecks, Settings2, Users, Download, Upload,
} from "lucide-react";
import { loadState as loadStateFromStorage, saveState as saveStateToStorage, exportStateToFile, importStateFromFile } from "./storage.js";

/* ============================================================
   定数
============================================================ */
const REST_MS = 20 * 60 * 1000; // 目安の色分けに使用(制限としては使わない)

const CATEGORY_DEFS = [
  { key: "men_team", label: "男子団体", kind: "team" },
  { key: "women_team", label: "女子団体", kind: "team" },
  { key: "men_singles", label: "男子シングルス", kind: "singles" },
  { key: "women_singles", label: "女子シングルス", kind: "singles" },
  { key: "men_doubles", label: "男子ダブルス", kind: "doubles" },
  { key: "women_doubles", label: "女子ダブルス", kind: "doubles" },
];

function defaultState() {
  const categories = {};
  CATEGORY_DEFS.forEach((c) => (categories[c.key] = null));
  return { tournamentName: "", courts: [], categories, players: {} };
}
function defaultTeamFormat() {
  return {
    subMatches: [
      { type: "doubles", label: "ダブルス1" },
      { type: "singles", label: "シングルス1" },
      { type: "doubles", label: "ダブルス2" },
      { type: "singles", label: "シングルス2" },
      { type: "singles", label: "シングルス3" },
    ],
    stopWhenDecided: false,
  };
}

/* ============================================================
   ユーティリティ
============================================================ */
let idSeq = 0;
function uid(prefix) {
  idSeq += 1;
  return prefix + "_" + Date.now().toString(36) + "_" + idSeq + "_" + Math.random().toString(36).slice(2, 7);
}
function nextPow2(n) { let p = 1; while (p < n) p *= 2; return p; }
function seedOrder(size) {
  if (size <= 1) return [1];
  const prev = seedOrder(size / 2);
  const out = [];
  prev.forEach((s) => { out.push(s); out.push(size + 1 - s); });
  return out;
}
function newMatch(round, index, leafStart) {
  return {
    id: uid("m"), round, index, leafStart,
    entryA: null, entryB: null,
    winner: null, completedAt: null, note: null,
    nextMatchId: null, nextSlot: null,
    subMatches: null,
    assignedCourtId: null, assignedAt: null,
  };
}

// 同じ所属の対戦をできるだけ避けつつ、上位シードの優位な配置は維持する(局所的な入れ替えによるヒューリスティック)
function seedAssignmentWithConflictAvoidance(entries, size, order) {
  const n = entries.length;
  const assignment = entries.slice(); // assignment[i] は seed(i+1) に対応するエントリ
  const hasAffiliation = entries.some((e) => e.affiliation);
  if (!hasAffiliation) return assignment;
  for (let i = 0; i < size / 2; i++) {
    const seedA = order[i * 2], seedB = order[i * 2 + 1];
    if (seedA > n || seedB > n) continue;
    const entryA = assignment[seedA - 1], entryB = assignment[seedB - 1];
    if (entryA.affiliation && entryB.affiliation && entryA.affiliation === entryB.affiliation) {
      let bestSeed = null, bestDist = Infinity;
      for (let j = 0; j < size / 2; j++) {
        if (j === i) continue;
        const s2A = order[j * 2], s2B = order[j * 2 + 1];
        for (const candSeed of [s2A, s2B]) {
          if (candSeed > n) continue;
          const cand = assignment[candSeed - 1];
          if (cand.affiliation === entryA.affiliation) continue;
          const partnerSeed = candSeed === s2A ? s2B : s2A;
          const partner = partnerSeed <= n ? assignment[partnerSeed - 1] : null;
          if (partner && partner.affiliation && partner.affiliation === entryB.affiliation) continue;
          const dist = Math.abs(candSeed - seedB);
          if (dist < bestDist) { bestDist = dist; bestSeed = candSeed; }
        }
      }
      if (bestSeed) { const tmp = assignment[seedB - 1]; assignment[seedB - 1] = assignment[bestSeed - 1]; assignment[bestSeed - 1] = tmp; }
    }
  }
  return assignment;
}

// entries は既に決まっている並び順(=シード順)で渡す。
// 人数が2の累乗でない場合、上位シードは予選なしで本戦へ進み、
// 残りの下位シードだけが「予選」で実際に対戦する(不戦勝の試合枠は作らない=試合数を最小化)。
// さらに、可能な範囲で同じ所属(affiliation)同士の対戦を遠ざける。
function buildBracket(entries) {
  const n = entries.length;
  if (n < 2) return [];
  const size = nextPow2(n);
  const order = seedOrder(size);
  const rounds = Math.log2(size);
  const assignment = seedAssignmentWithConflictAvoidance(entries, size, order);

  const grid = [];
  for (let r = 1; r < rounds; r++) {
    const count = size / Math.pow(2, r + 1);
    const row = [];
    for (let i = 0; i < count; i++) row.push(newMatch(r, i, i * Math.pow(2, r + 1)));
    grid[r] = row;
  }
  for (let r = 1; r < rounds - 1; r++) {
    grid[r].forEach((m, i) => { m.nextMatchId = grid[r + 1][Math.floor(i / 2)].id; m.nextSlot = i % 2 === 0 ? "A" : "B"; });
  }
  const round0 = [];
  for (let i = 0; i < size / 2; i++) {
    const seedA = order[i * 2], seedB = order[i * 2 + 1];
    const entryA = seedA <= n ? assignment[seedA - 1] : null;
    const entryB = seedB <= n ? assignment[seedB - 1] : null;
    const targetMatch = grid[1] ? grid[1][Math.floor(i / 2)] : null;
    const targetSlot = i % 2 === 0 ? "A" : "B";
    if (entryA && entryB) {
      const m = newMatch(0, round0.length, i * 2);
      m.entryA = entryA.id; m.entryB = entryB.id;
      if (targetMatch) { m.nextMatchId = targetMatch.id; m.nextSlot = targetSlot; }
      round0.push(m);
    } else {
      const winEntry = entryA || entryB;
      if (winEntry && targetMatch) { if (targetSlot === "A") targetMatch.entryA = winEntry.id; else targetMatch.entryB = winEntry.id; }
    }
  }
  grid[0] = round0;
  const matches = [];
  for (let r = 0; r < rounds; r++) matches.push(...(grid[r] || []));
  return matches;
}
function hasPrelimRound(entryCount) { return nextPow2(entryCount) !== entryCount; }
// 種目の進行状況。団体戦は「対戦(ブラケット上のカード)」と「試合(個々のゲーム)」を分けて数える。
// 個人戦(シングルス・ダブルス)は対戦=試合として同じ数になる。
function categoryProgress(cat) {
  const tieTotal = cat.matches.length;
  const tieDone = cat.matches.filter((m) => m.winner).length;
  if (cat.kind !== "team") return { tieTotal, tieDone, gameTotal: tieTotal, gameDone: tieDone };
  const slotCount = cat.teamFormat ? cat.teamFormat.subMatches.length : 0;
  let gameTotal = 0, gameDone = 0;
  cat.matches.forEach((m) => {
    const played = m.subMatches ? m.subMatches.filter((s) => s.winner).length : 0;
    if (m.winner) { gameTotal += played; gameDone += played; } // 決着済みの対戦は、実際に行われた試合数だけを数える(早期終了分は含めない)
    else { gameTotal += slotCount; gameDone += played; } // 進行中・未着手の対戦は、想定される試合数を見込みとして数える
  });
  return { tieTotal, tieDone, gameTotal, gameDone };
}
function roundLabel(roundIndex, totalRounds, hasPrelim) {
  if (hasPrelim && roundIndex === 0) return "予選";
  const idx = hasPrelim ? roundIndex - 1 : roundIndex;
  const total = hasPrelim ? totalRounds - 1 : totalRounds;
  const fromEnd = total - 1 - idx;
  if (fromEnd === 0) return "決勝";
  if (fromEnd === 1) return "準決勝";
  if (fromEnd === 2) return "準々決勝";
  return idx + 1 + "回戦";
}
// 試合番号: 「ラウンド-そのラウンド内の上からの順番」。例: 1回戦の1番上なら "1-1"
function matchNumber(m) { return `${m.round + 1}-${m.index + 1}`; }
function getOrCreatePlayerId(playersMap, rawName) {
  const name = (rawName || "").trim();
  if (!name) return null;
  for (const id in playersMap) if (playersMap[id].name === name) return id;
  const id = uid("p");
  playersMap[id] = { id, name, lastMatchEndTime: null };
  return id;
}
function findEntry(category, entryId) { if (!category || !entryId) return null; return category.entries.find((e) => e.id === entryId) || null; }
function findMatch(category, matchId) { if (!category) return null; return category.matches.find((m) => m.id === matchId) || null; }
function fmtEntryName(category, entryId) { if (!entryId) return "―"; const e = findEntry(category, entryId); return e ? e.name : "―"; }

function ensureTeamSubMatches(category, match) {
  if (category.kind !== "team") return;
  if (match.subMatches) return;
  if (!match.entryA || !match.entryB || match.winner) return;
  const entryA = findEntry(category, match.entryA);
  const entryB = findEntry(category, match.entryB);
  const tmpl = category.teamFormat && category.teamFormat.subMatches ? category.teamFormat.subMatches : [];
  match.subMatches = tmpl.map((t, i) => ({
    id: uid("sm"), type: t.type, label: t.label,
    playersA: (entryA && entryA.lineup && entryA.lineup[i]) ? entryA.lineup[i].playerIds : [],
    playersB: (entryB && entryB.lineup && entryB.lineup[i]) ? entryB.lineup[i].playerIds : [],
    winner: null, completedAt: null, note: null,
    assignedCourtId: null, assignedAt: null,
  }));
}
function normalizeTeamMatches(draft) {
  Object.values(draft.categories).forEach((cat) => { if (cat && cat.kind === "team") cat.matches.forEach((m) => ensureTeamSubMatches(cat, m)); });
}
function groupElapsed(playersMap, playerIds, now) {
  let min = null;
  (playerIds || []).forEach((pid) => {
    const p = playersMap[pid];
    if (p && p.lastMatchEndTime) { const el = now - p.lastMatchEndTime; if (min === null || el < min) min = el; }
  });
  return min;
}
function fmtElapsed(ms) {
  const totalMin = Math.max(0, Math.floor(ms / 60000));
  const h = Math.floor(totalMin / 60), m = totalMin % 60;
  return (h > 0 ? `${h}時間${m}分` : `${m}分`) + "経過";
}
function fmtClock(ts) { const d = new Date(ts); return d.getHours().toString().padStart(2, "0") + ":" + d.getMinutes().toString().padStart(2, "0"); }

function isCourtOccupied(state, courtId) {
  return CATEGORY_DEFS.some((def) => {
    const cat = state.categories[def.key];
    if (!cat) return false;
    return cat.matches.some((m) => m.assignedCourtId === courtId || (m.subMatches && m.subMatches.some((s) => s.assignedCourtId === courtId)));
  });
}
// 現在どこかのコートで試合中(結果未確定・コート割当済み)の選手ID一覧
function playersCurrentlyPlaying(data) {
  const set = new Set();
  CATEGORY_DEFS.forEach((def) => {
    const cat = data.categories[def.key];
    if (!cat) return;
    cat.matches.forEach((m) => {
      if (m.winner) return;
      if (m.assignedCourtId) {
        const entryA = findEntry(cat, m.entryA), entryB = findEntry(cat, m.entryB);
        (entryA ? entryA.playerIds : []).forEach((pid) => set.add(pid));
        (entryB ? entryB.playerIds : []).forEach((pid) => set.add(pid));
      }
      if (m.subMatches) m.subMatches.forEach((sm) => {
        if (!sm.winner && sm.assignedCourtId) { sm.playersA.forEach((pid) => set.add(pid)); sm.playersB.forEach((pid) => set.add(pid)); }
      });
    });
  });
  return set;
}
function busyNamesAmong(data, playerIds) {
  const busy = playersCurrentlyPlaying(data);
  return (playerIds || []).filter((pid) => busy.has(pid)).map((pid) => data.players[pid]?.name || "?");
}
function clearCourtEverywhere(draft, courtId) {
  Object.values(draft.categories).forEach((cat) => {
    if (!cat) return;
    cat.matches.forEach((m) => {
      if (m.assignedCourtId === courtId) { m.assignedCourtId = null; m.assignedAt = null; }
      if (m.subMatches) m.subMatches.forEach((s) => { if (s.assignedCourtId === courtId) { s.assignedCourtId = null; s.assignedAt = null; } });
    });
  });
}

/* ============================================================
   結果の記録・取り消し・コート・入れ替え
============================================================ */
function finalizeMatch(draft, catKey, matchId, winnerSlot, updateRestTimes, note) {
  const cat = draft.categories[catKey];
  const m = findMatch(cat, matchId);
  if (!m || m.winner) return;
  const now = Date.now();
  m.winner = winnerSlot; m.completedAt = now; m.note = note || null;
  m.assignedCourtId = null; m.assignedAt = null;
  if (updateRestTimes) {
    const entryA = findEntry(cat, m.entryA), entryB = findEntry(cat, m.entryB);
    const ids = [...(entryA ? entryA.playerIds : []), ...(entryB ? entryB.playerIds : [])];
    ids.forEach((pid) => { if (draft.players[pid]) draft.players[pid].lastMatchEndTime = now; });
  }
  if (m.nextMatchId) {
    const next = findMatch(cat, m.nextMatchId);
    const winId = winnerSlot === "A" ? m.entryA : m.entryB;
    if (next) { if (m.nextSlot === "A") next.entryA = winId; else next.entryB = winId; }
  }
}
function recordIndividualResult(draft, catKey, matchId, winnerSlot, note) { finalizeMatch(draft, catKey, matchId, winnerSlot, true, note); }

function recordSubMatchResult(draft, catKey, matchId, subId, winnerSlot, note) {
  const cat = draft.categories[catKey];
  const m = findMatch(cat, matchId);
  if (!m || !m.subMatches) return;
  const sm = m.subMatches.find((s) => s.id === subId);
  if (!sm || sm.winner) return;
  const now = Date.now();
  sm.winner = winnerSlot; sm.completedAt = now; sm.note = note || null;
  sm.assignedCourtId = null; sm.assignedAt = null;
  [...sm.playersA, ...sm.playersB].forEach((pid) => { if (draft.players[pid]) draft.players[pid].lastMatchEndTime = now; });
  const total = m.subMatches.length;
  const doneList = m.subMatches.filter((s) => s.winner);
  const winsA = doneList.filter((s) => s.winner === "A").length;
  const winsB = doneList.filter((s) => s.winner === "B").length;
  const majority = Math.floor(total / 2) + 1;
  const stopEarly = !!(cat.teamFormat && cat.teamFormat.stopWhenDecided);
  let decided = null;
  if (winsA >= majority) decided = "A";
  else if (winsB >= majority) decided = "B";
  else if (doneList.length === total) decided = winsA > winsB ? "A" : winsB > winsA ? "B" : null;
  if (decided !== null && (stopEarly || doneList.length === total)) finalizeMatch(draft, catKey, matchId, decided, false);
}
function recomputeAllPlayerRestTimes(draft) {
  Object.values(draft.players).forEach((p) => (p.lastMatchEndTime = null));
  Object.values(draft.categories).forEach((cat) => {
    if (!cat) return;
    cat.matches.forEach((m) => {
      if (cat.kind === "team") {
        if (m.subMatches) m.subMatches.forEach((sm) => {
          if (sm.winner && sm.completedAt) [...sm.playersA, ...sm.playersB].forEach((pid) => {
            const p = draft.players[pid];
            if (p && (p.lastMatchEndTime === null || sm.completedAt > p.lastMatchEndTime)) p.lastMatchEndTime = sm.completedAt;
          });
        });
      } else if (m.winner && m.completedAt) {
        const entryA = findEntry(cat, m.entryA), entryB = findEntry(cat, m.entryB);
        const ids = [...(entryA ? entryA.playerIds : []), ...(entryB ? entryB.playerIds : [])];
        ids.forEach((pid) => { const p = draft.players[pid]; if (p && (p.lastMatchEndTime === null || m.completedAt > p.lastMatchEndTime)) p.lastMatchEndTime = m.completedAt; });
      }
    });
  });
}
function undoIndividualMatch(draft, catKey, matchId) {
  const cat = draft.categories[catKey];
  const m = findMatch(cat, matchId);
  if (!m || !m.winner) return { ok: false, reason: "取り消せる結果がありません" };
  if (m.nextMatchId) {
    const next = findMatch(cat, m.nextMatchId);
    if (next && (next.winner || (next.subMatches && next.subMatches.some((s) => s.winner)))) return { ok: false, reason: "この結果を使って次の試合がすでに行われているため取り消せません" };
  }
  m.winner = null; m.completedAt = null; m.note = null;
  if (m.nextMatchId) { const next = findMatch(cat, m.nextMatchId); if (next) { if (m.nextSlot === "A") next.entryA = null; else next.entryB = null; } }
  recomputeAllPlayerRestTimes(draft);
  return { ok: true };
}
function undoLastSubMatch(draft, catKey, matchId) {
  const cat = draft.categories[catKey];
  const m = findMatch(cat, matchId);
  if (!m || !m.subMatches) return { ok: false, reason: "対象が見つかりません" };
  const done = m.subMatches.filter((s) => s.winner).sort((a, b) => b.completedAt - a.completedAt);
  if (done.length === 0) return { ok: false, reason: "取り消せる結果がありません" };
  const last = done[0];
  if (m.winner && m.nextMatchId) {
    const next = findMatch(cat, m.nextMatchId);
    if (next && (next.winner || (next.subMatches && next.subMatches.some((s) => s.winner)))) return { ok: false, reason: "この対戦の結果を使って次の試合がすでに行われているため取り消せません" };
  }
  if (m.winner) {
    if (m.nextMatchId) { const next = findMatch(cat, m.nextMatchId); if (next) { if (m.nextSlot === "A") next.entryA = null; else next.entryB = null; } }
    m.winner = null; m.completedAt = null;
  }
  last.winner = null; last.completedAt = null; last.note = null; // playersA/Bは編成(ラインナップ)由来なので消さない
  recomputeAllPlayerRestTimes(draft);
  return { ok: true };
}
function canResetCategory(cat) { if (!cat) return true; return cat.matches.every((m) => !m.winner); }
function swapEntries(draft, catKey, matchIdA, slotA, matchIdB, slotB) {
  const cat = draft.categories[catKey];
  const mA = findMatch(cat, matchIdA), mB = findMatch(cat, matchIdB);
  if (!mA || !mB || mA.winner || mB.winner) return;
  const keyA = slotA === "A" ? "entryA" : "entryB", keyB = slotB === "A" ? "entryA" : "entryB";
  const tmp = mA[keyA]; mA[keyA] = mB[keyB]; mB[keyB] = tmp;
}
function assignMatchToCourt(draft, catKey, matchId, courtId) {
  const cat = draft.categories[catKey];
  const m = findMatch(cat, matchId);
  if (!m) return;
  const entryA = findEntry(cat, m.entryA), entryB = findEntry(cat, m.entryB);
  const ids = [...(entryA ? entryA.playerIds : []), ...(entryB ? entryB.playerIds : [])];
  const busy = playersCurrentlyPlaying(draft);
  if (ids.some((pid) => busy.has(pid))) return; // 出場者が既に別の試合に入っているので割当しない
  clearCourtEverywhere(draft, courtId);
  m.assignedCourtId = courtId; m.assignedAt = Date.now();
}
function releaseCourt(draft, catKey, matchId) {
  const m = findMatch(draft.categories[catKey], matchId);
  if (m) { m.assignedCourtId = null; m.assignedAt = null; }
}
function assignSubMatchToCourt(draft, catKey, matchId, subId, courtId) {
  const m = findMatch(draft.categories[catKey], matchId);
  const sm = m && m.subMatches ? m.subMatches.find((s) => s.id === subId) : null;
  if (!sm) return;
  const ids = [...sm.playersA, ...sm.playersB];
  const busy = playersCurrentlyPlaying(draft);
  if (ids.some((pid) => busy.has(pid))) return;
  clearCourtEverywhere(draft, courtId);
  sm.assignedCourtId = courtId; sm.assignedAt = Date.now();
}
function releaseSubMatchCourt(draft, catKey, matchId, subId) {
  const m = findMatch(draft.categories[catKey], matchId);
  const sm = m && m.subMatches ? m.subMatches.find((s) => s.id === subId) : null;
  if (sm) { sm.assignedCourtId = null; sm.assignedAt = null; }
}

/* ============================================================
   UI 部品
============================================================ */
function CourtMark({ className = "w-6 h-6" }) {
  return (
    <svg viewBox="0 0 40 40" className={className} fill="none">
      <rect x="4" y="6" width="32" height="28" rx="2" stroke="currentColor" strokeWidth="2.5" />
      <line x1="4" y1="20" x2="36" y2="20" stroke="currentColor" strokeWidth="3" />
      <line x1="20" y1="6" x2="20" y2="34" stroke="currentColor" strokeWidth="1.2" strokeDasharray="2 2" />
    </svg>
  );
}
function Btn({ variant = "primary", size = "md", className = "", ...props }) {
  const base = "inline-flex items-center justify-center gap-1.5 rounded-lg font-bold transition-colors disabled:opacity-40 disabled:cursor-not-allowed";
  const sizes = { sm: "px-2.5 py-1 text-xs", md: "px-4 py-2 text-sm", lg: "px-5 py-2.5 text-[15px]" };
  const variants = {
    primary: "bg-amber-400 text-emerald-950 hover:bg-amber-300",
    dark: "bg-emerald-900 text-white hover:bg-emerald-800",
    ghost: "bg-white text-emerald-800 hover:bg-emerald-50 border border-emerald-200",
    danger: "bg-white text-rose-600 border border-rose-200 hover:bg-rose-50",
    subtle: "bg-stone-100 text-stone-600 hover:bg-stone-200",
  };
  return <button className={`${base} ${sizes[size]} ${variants[variant]} ${className}`} {...props} />;
}
function Pill({ tone = "wait", children }) {
  const tones = { ready: "bg-emerald-100 text-emerald-800", rest: "bg-amber-100 text-amber-800", wait: "bg-slate-100 text-slate-600", live: "bg-emerald-600 text-white" };
  return <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold ${tones[tone]}`}>{children}</span>;
}
function Card({ className = "", children }) { return <div className={`bg-white rounded-2xl border border-stone-200 shadow-sm ${className}`}>{children}</div>; }
function TextField({ label, value, onChange, onEnter }) {
  return (
    <div>
      <label className="block text-[11px] text-stone-500 mb-1">{label}</label>
      <input className="border border-stone-300 rounded-lg px-2.5 py-1.5 text-sm w-40 focus:outline-none focus:ring-2 focus:ring-emerald-500"
        value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && onEnter) onEnter(); }} />
    </div>
  );
}
function EntryLabel({ category, entryId, className = "" }) {
  const e = findEntry(category, entryId);
  if (!e) return <span className={className}>―</span>;
  return <span className={className}>{e.name}{e.affiliation ? <span className="text-stone-400 font-normal"> {e.affiliation}</span> : null}</span>;
}
function CourtPicker({ state, onAssign, blocked, blockedReason }) {
  const [picking, setPicking] = useState(false);
  if (blocked) return <Btn size="sm" variant="ghost" disabled><AlertTriangle className="w-3.5 h-3.5" />{blockedReason}</Btn>;
  const emptyCourts = state.courts.filter((c) => !isCourtOccupied(state, c.id));
  if (!picking) return <Btn size="sm" variant="ghost" onClick={() => setPicking(true)} disabled={emptyCourts.length === 0}><ListChecks className="w-3.5 h-3.5" />{state.courts.length === 0 ? "コート未登録" : emptyCourts.length === 0 ? "空きコートなし" : "コートに入れる"}</Btn>;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {emptyCourts.map((c) => (<button key={c.id} onClick={() => { onAssign(c.id); setPicking(false); }} className="text-xs font-bold px-2.5 py-1 rounded-md bg-emerald-100 text-emerald-800 hover:bg-emerald-200">{c.name}</button>))}
      <button onClick={() => setPicking(false)} className="text-xs text-stone-400">キャンセル</button>
    </div>
  );
}

/* ============================================================
   アプリ本体
============================================================ */
export default function App() {
  const [state, setState] = useState(null);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(Date.now());
  const [tab, setTab] = useState("setup");
  const [saveState, setSaveState] = useState("idle");
  const saveTimer = useRef(null);

  useEffect(() => {
    const loaded = loadStateFromStorage(defaultState);
    setState(loaded);
    setLoading(false);
  }, []);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 15000); return () => clearInterval(t); }, []);
  useEffect(() => {
    if (loading || !state) return;
    setSaveState("saving");
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      const ok = saveStateToStorage(state);
      setSaveState(ok ? "idle" : "error");
    }, 400);
    return () => { if (saveTimer.current) clearTimeout(saveTimer.current); };
  }, [state, loading]);

  function updateState(fn) {
    setState((prev) => { const draft = JSON.parse(JSON.stringify(prev)); fn(draft); normalizeTeamMatches(draft); return draft; });
  }
  function replaceState(newState) { setState(newState); }

  if (loading || !state) return <div className="min-h-[300px] flex items-center justify-center text-stone-400 text-sm">読み込み中…</div>;

  return (
    <div className="min-h-screen bg-stone-50" style={{ fontFamily: '"Hiragino Sans", "Yu Gothic", "Noto Sans JP", system-ui, sans-serif' }}>
      <header className="bg-emerald-950 text-white">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 py-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <CourtMark className="w-7 h-7 text-amber-400 shrink-0" />
            <div className="min-w-0">
              <div className="text-[11px] tracking-widest text-emerald-300 font-bold uppercase">Tournament Control</div>
              <div className="text-base font-bold truncate">{state.tournamentName || "バドミントン大会運営"}</div>
            </div>
          </div>
          <SaveIndicator saveState={saveState} />
        </div>
        <nav className="max-w-4xl mx-auto px-4 sm:px-6 flex gap-1">
          <TabBtn active={tab === "setup"} onClick={() => setTab("setup")} icon={<Settings2 className="w-4 h-4" />}>大会設定</TabBtn>
          <TabBtn active={tab === "live"} onClick={() => setTab("live")} icon={<ListChecks className="w-4 h-4" />}>進行管理</TabBtn>
          <TabBtn active={tab === "courts"} onClick={() => setTab("courts")} icon={<CourtMark className="w-4 h-4" />}>コート状況</TabBtn>
        </nav>
      </header>
      <main className="max-w-4xl mx-auto px-4 sm:px-6 py-6 pb-20">
        {tab === "setup" && <SetupScreen state={state} updateState={updateState} replaceState={replaceState} />}
        {tab === "live" && <LiveScreen state={state} updateState={updateState} now={now} />}
        {tab === "courts" && <CourtBoard state={state} updateState={updateState} now={now} />}
      </main>
    </div>
  );
}
function SaveIndicator({ saveState }) {
  if (saveState === "error") return <span className="text-xs text-rose-300 flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5" />保存エラー</span>;
  if (saveState === "saving") return <span className="text-xs text-emerald-300">保存中…</span>;
  return <span className="text-xs text-emerald-400">保存済み</span>;
}
function TabBtn({ active, onClick, icon, children }) {
  return <button onClick={onClick} className={`flex items-center gap-1.5 px-4 py-2.5 text-sm font-bold border-b-2 transition-colors ${active ? "border-amber-400 text-white" : "border-transparent text-emerald-300 hover:text-white"}`}>{icon}{children}</button>;
}

/* ============================================================
   設定画面
============================================================ */
function SetupScreen({ state, updateState, replaceState }) {
  return (
    <div>
      <Card className="p-5 mb-4">
        <label className="block text-xs font-bold text-stone-500 mb-1.5">大会名</label>
        <input className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
          value={state.tournamentName} onChange={(e) => updateState((d) => { d.tournamentName = e.target.value; })} placeholder="例: 第10回 ○○招待バドミントン大会" />
      </Card>
      <CourtSettings state={state} updateState={updateState} />
      <BackupSettings state={state} replaceState={replaceState} />
      <div className="text-xs text-stone-500 mb-4 leading-relaxed px-1">
        他の種目にも出場する選手は、すべて同じ表記で名前を入力してください。同一人物として認識され、経過時間の表示に使われます。
      </div>
      <div className="space-y-4">
        {CATEGORY_DEFS.map((def) => (<CategoryEditor key={def.key} def={def} category={state.categories[def.key]} players={state.players} tournamentName={state.tournamentName} updateState={updateState} />))}
      </div>
    </div>
  );
}
function BackupSettings({ state, replaceState }) {
  const fileInputRef = useRef(null);
  const [msg, setMsg] = useState(null);
  function handleExport() {
    const dateStr = new Date().toISOString().slice(0, 10);
    const safeName = (state.tournamentName || "バドミントン大会").replace(/[\\/:*?"<>|]/g, "_");
    exportStateToFile(state, `${safeName}_バックアップ_${dateStr}.json`);
  }
  function handleImportClick() { setMsg(null); if (fileInputRef.current) fileInputRef.current.click(); }
  async function handleFileChange(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const parsed = await importStateFromFile(file);
      replaceState(parsed);
      setMsg({ ok: true, text: "読み込みました。" });
    } catch (err) {
      setMsg({ ok: false, text: "読み込みに失敗しました。正しいバックアップファイルか確認してください。" });
    } finally {
      e.target.value = "";
    }
  }
  return (
    <Card className="p-5 mb-6">
      <label className="block text-xs font-bold text-stone-500 mb-1.5">データのバックアップ</label>
      <div className="flex flex-wrap items-center gap-2">
        <Btn size="sm" variant="ghost" onClick={handleExport}><Download className="w-3.5 h-3.5" />バックアップを保存</Btn>
        <Btn size="sm" variant="ghost" onClick={handleImportClick}><Upload className="w-3.5 h-3.5" />バックアップから復元</Btn>
        <input ref={fileInputRef} type="file" accept="application/json" className="hidden" onChange={handleFileChange} />
      </div>
      {msg && <div className={`text-xs mt-2 ${msg.ok ? "text-emerald-600" : "text-rose-600"}`}>{msg.text}</div>}
      <div className="text-[11px] text-stone-400 mt-2">データはこの端末のブラウザだけに保存されます。別の端末に移すときや、念のため定期的にバックアップを保存しておくことをおすすめします。</div>
    </Card>
  );
}
function CourtSettings({ state, updateState }) {
  const [name, setName] = useState("");
  function add() { if (!name.trim()) return; updateState((d) => { d.courts.push({ id: uid("c"), name: name.trim() }); }); setName(""); }
  function remove(id) { updateState((d) => { d.courts = d.courts.filter((c) => c.id !== id); Object.values(d.categories).forEach((cat) => { if (cat) cat.matches.forEach((m) => { if (m.assignedCourtId === id) { m.assignedCourtId = null; m.assignedAt = null; } if (m.subMatches) m.subMatches.forEach((s) => { if (s.assignedCourtId === id) { s.assignedCourtId = null; s.assignedAt = null; } }); }); }); }); }
  return (
    <Card className="p-5 mb-6">
      <label className="block text-xs font-bold text-stone-500 mb-1.5">コート</label>
      <div className="flex flex-wrap gap-1.5 mb-2">
        {state.courts.map((c) => (<span key={c.id} className="inline-flex items-center gap-1 bg-stone-100 rounded-full px-2.5 py-1 text-xs font-semibold text-stone-700">{c.name}<button onClick={() => remove(c.id)} className="text-stone-400 hover:text-rose-600"><X className="w-3 h-3" /></button></span>))}
        {state.courts.length === 0 && <span className="text-xs text-stone-400">まだコートが登録されていません</span>}
      </div>
      <div className="flex items-end gap-2"><TextField label="コート名（例: 南コート）" value={name} onChange={setName} onEnter={add} /><Btn size="sm" onClick={add}><Plus className="w-3.5 h-3.5" />追加</Btn></div>
    </Card>
  );
}

function CategoryEditor({ def, category, players, tournamentName, updateState }) {
  const [open, setOpen] = useState(false);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const enabled = !!category;
  const confirmed = enabled && category.matches.length > 0;
  const hasPrelim = enabled && hasPrelimRound(category.entries.length);
  function toggle() { updateState((d) => { if (d.categories[def.key]) d.categories[def.key] = null; else d.categories[def.key] = { kind: def.kind, label: def.label, entries: [], matches: [], teamFormat: def.kind === "team" ? defaultTeamFormat() : null }; }); setOpen(true); }
  function confirmBracket() { updateState((d) => { d.categories[def.key].matches = buildBracket(d.categories[def.key].entries); }); }
  function resetBracket() { updateState((d) => { d.categories[def.key].matches = []; }); setConfirmingReset(false); }
  return (
    <Card>
      <button onClick={() => (enabled ? setOpen((o) => !o) : toggle())} className="w-full flex items-center justify-between px-5 py-4 text-left">
        <div className="flex items-center gap-3">
          <input type="checkbox" checked={enabled} onChange={toggle} onClick={(e) => e.stopPropagation()} className="w-4 h-4 accent-emerald-700" />
          <span className="font-bold text-stone-800">{def.label}</span>
          {enabled && <Pill tone={confirmed ? "ready" : "wait"}>{confirmed ? `組み合わせ確定（${category.entries.length}）` : `${category.entries.length}件エントリー`}</Pill>}
        </div>
        {enabled && (open ? <ChevronDown className="w-4 h-4 text-stone-400" /> : <ChevronRight className="w-4 h-4 text-stone-400" />)}
      </button>
      {enabled && open && (
        <div className="px-5 pb-5 border-t border-stone-100 pt-4">
          {def.kind === "team" && <TeamFormatEditor category={category} def={def} updateState={updateState} disabled={confirmed} />}
          <EntryEditor category={category} def={def} players={players} updateState={updateState} disabled={confirmed} />
          <div className="mt-4 flex items-center gap-2 flex-wrap">
            {!confirmed ? (
              <Btn variant="primary" size="sm" disabled={category.entries.length < 2} onClick={confirmBracket}><Check className="w-3.5 h-3.5" />この{category.entries.length}件で組み合わせを確定（最少試合数・同所属を回避）</Btn>
            ) : !confirmingReset ? (
              <Btn variant="ghost" size="sm" onClick={() => canResetCategory(category) && setConfirmingReset(true)} disabled={!canResetCategory(category)}><RotateCcw className="w-3.5 h-3.5" />組み合わせをリセット</Btn>
            ) : (
              <div className="flex items-center gap-2 text-xs flex-wrap"><span className="text-rose-600 font-bold">エントリーと対戦表が消えます。よろしいですか？</span><Btn variant="danger" size="sm" onClick={resetBracket}>はい、リセット</Btn><Btn variant="subtle" size="sm" onClick={() => setConfirmingReset(false)}>キャンセル</Btn></div>
            )}
            {confirmed && !canResetCategory(category) && <span className="text-xs text-stone-400">すでに試合結果があるためリセットできません</span>}
          </div>
          {confirmed && <BracketMini category={category} def={def} updateState={updateState} hasPrelim={hasPrelim} tournamentName={tournamentName} className="mt-5" />}
        </div>
      )}
    </Card>
  );
}

function TeamFormatEditor({ category, def, updateState, disabled }) {
  const tf = category.teamFormat;
  function addSlot() { updateState((d) => { const t = d.categories[def.key].teamFormat; t.subMatches.push({ type: "singles", label: `試合${t.subMatches.length + 1}` }); }); }
  function removeSlot(idx) { updateState((d) => { const t = d.categories[def.key].teamFormat; if (t.subMatches.length <= 1) return; t.subMatches.splice(idx, 1); }); }
  function toggleType(idx) { updateState((d) => { const s = d.categories[def.key].teamFormat.subMatches[idx]; s.type = s.type === "singles" ? "doubles" : "singles"; }); }
  function setLabel(idx, v) { updateState((d) => { d.categories[def.key].teamFormat.subMatches[idx].label = v; }); }
  function toggleStopEarly() { updateState((d) => { const t = d.categories[def.key].teamFormat; t.stopWhenDecided = !t.stopWhenDecided; }); }
  return (
    <div className="mb-4 bg-stone-50 rounded-xl p-3">
      <div className="text-xs font-bold text-stone-500 mb-2">団体戦の対戦構成・出場順（1カードあたりの試合）</div>
      <div className="space-y-1.5 mb-2">
        {tf.subMatches.map((s, idx) => (
          <div key={idx} className="flex items-center gap-2">
            <span className="text-[10px] text-stone-400 w-4">{idx + 1}</span>
            <button disabled={disabled} onClick={() => toggleType(idx)} className={`text-xs font-bold px-2 py-1 rounded-md w-20 shrink-0 ${s.type === "singles" ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"}`}>{s.type === "singles" ? "シングルス" : "ダブルス"}</button>
            <input disabled={disabled} value={s.label} onChange={(e) => setLabel(idx, e.target.value)} className="flex-1 text-sm border border-stone-200 rounded-md px-2 py-1 disabled:bg-stone-100" />
            {!disabled && <button onClick={() => removeSlot(idx)} className="text-stone-400 hover:text-rose-600"><X className="w-3.5 h-3.5" /></button>}
          </div>
        ))}
      </div>
      {!disabled && <Btn size="sm" variant="subtle" onClick={addSlot}><Plus className="w-3.5 h-3.5" />試合を追加</Btn>}
      <label className="flex items-center gap-2 mt-3 text-xs text-stone-600"><input type="checkbox" checked={tf.stopWhenDecided} onChange={toggleStopEarly} disabled={disabled} className="accent-emerald-700" />勝敗が決まった時点で残りの試合を行わず終了する（奇数構成を推奨）</label>
      <div className="text-[11px] text-stone-400 mt-2">上の順番どおりに各大学がエントリー時に選手を割り当てます。試合順を厳密に守る必要はなく、複数の試合を同時に別コートで進めることもできます。</div>
    </div>
  );
}

function EntryEditor({ category, def, players, updateState, disabled }) {
  const [n1, setN1] = useState("");
  const [n2, setN2] = useState("");
  const [aff, setAff] = useState("");
  const [teamName, setTeamName] = useState("");
  const [lineup, setLineup] = useState({});
  function setLineupField(idx, pos, val) { setLineup((prev) => { const arr = prev[idx] ? [...prev[idx]] : ["", ""]; arr[pos] = val; return { ...prev, [idx]: arr }; }); }
  const lineupComplete = def.kind === "team" && category.teamFormat.subMatches.every((slot, i) => { const arr = lineup[i] || []; return slot.type === "singles" ? !!(arr[0] || "").trim() : !!(arr[0] || "").trim() && !!(arr[1] || "").trim(); });

  function addSingles() { if (!n1.trim()) return; updateState((d) => { const cat = d.categories[def.key]; const pid = getOrCreatePlayerId(d.players, n1); cat.entries.push({ id: uid("e"), name: n1.trim(), playerIds: [pid], affiliation: aff.trim() || null }); }); setN1(""); }
  function addDoubles() { if (!n1.trim() || !n2.trim()) return; updateState((d) => { const cat = d.categories[def.key]; const p1 = getOrCreatePlayerId(d.players, n1); const p2 = getOrCreatePlayerId(d.players, n2); cat.entries.push({ id: uid("e"), name: `${n1.trim()}・${n2.trim()}`, playerIds: [p1, p2], affiliation: aff.trim() || null }); }); setN1(""); setN2(""); }
  function addTeam() {
    if (!teamName.trim() || !lineupComplete) return;
    updateState((d) => {
      const cat = d.categories[def.key];
      const lineupData = cat.teamFormat.subMatches.map((slot, i) => {
        const arr = lineup[i] || [];
        const ids = slot.type === "singles" ? [getOrCreatePlayerId(d.players, arr[0])] : [getOrCreatePlayerId(d.players, arr[0]), getOrCreatePlayerId(d.players, arr[1])];
        return { type: slot.type, label: slot.label, playerIds: ids };
      });
      cat.entries.push({ id: uid("e"), name: teamName.trim(), playerIds: lineupData.flatMap((l) => l.playerIds), lineup: lineupData });
    });
    setTeamName(""); setLineup({});
  }
  function removeEntry(id) { updateState((d) => { const cat = d.categories[def.key]; cat.entries = cat.entries.filter((e) => e.id !== id); }); }
  function move(id, dir) { updateState((d) => { const cat = d.categories[def.key]; const i = cat.entries.findIndex((e) => e.id === id); const j = i + dir; if (j < 0 || j >= cat.entries.length) return; const tmp = cat.entries[i]; cat.entries[i] = cat.entries[j]; cat.entries[j] = tmp; }); }

  return (
    <div>
      <div className="text-xs font-bold text-stone-500 mb-2">エントリー（上から順にシード順。同所属はできるだけ離して組み合わせます）</div>
      <div className="space-y-1.5 mb-3">
        {category.entries.map((e, idx) => (
          <div key={e.id} className="bg-stone-50 rounded-lg px-3 py-1.5 text-sm">
            <div className="flex items-center gap-2">
              <span className="text-stone-400 font-mono w-5 text-xs">{idx + 1}</span>
              <span className="flex-1 text-stone-800">{e.name}{e.affiliation && <span className="text-stone-400 text-xs"> {e.affiliation}</span>}</span>
              {!disabled && (<><button onClick={() => move(e.id, -1)} className="text-stone-400 hover:text-stone-700 disabled:opacity-20" disabled={idx === 0}>▲</button><button onClick={() => move(e.id, 1)} className="text-stone-400 hover:text-stone-700 disabled:opacity-20" disabled={idx === category.entries.length - 1}>▼</button><button onClick={() => removeEntry(e.id)} className="text-stone-400 hover:text-rose-600"><X className="w-3.5 h-3.5" /></button></>)}
            </div>
            {def.kind === "team" && e.lineup && <div className="pl-7 text-[11px] text-stone-400 mt-0.5">{e.lineup.map((l) => `${l.label}:${l.playerIds.map((pid) => players[pid]?.name || "?").join("・")}`).join(" / ")}</div>}
          </div>
        ))}
        {category.entries.length === 0 && <div className="text-xs text-stone-400 py-2">まだエントリーがありません</div>}
      </div>
      {!disabled && (
        <div className="flex flex-wrap items-end gap-2">
          {def.kind === "singles" && (<><TextField label="選手名" value={n1} onChange={setN1} onEnter={addSingles} /><TextField label="所属(任意)" value={aff} onChange={setAff} onEnter={addSingles} /><Btn size="sm" onClick={addSingles}><Plus className="w-3.5 h-3.5" />追加</Btn></>)}
          {def.kind === "doubles" && (<><TextField label="選手1" value={n1} onChange={setN1} onEnter={addDoubles} /><TextField label="選手2" value={n2} onChange={setN2} onEnter={addDoubles} /><TextField label="所属(任意)" value={aff} onChange={setAff} onEnter={addDoubles} /><Btn size="sm" onClick={addDoubles}><Plus className="w-3.5 h-3.5" />追加</Btn></>)}
          {def.kind === "team" && (
            <div className="w-full bg-emerald-50/60 rounded-xl p-3 space-y-2">
              <TextField label="チーム名（大学名など）" value={teamName} onChange={setTeamName} />
              <div className="text-[11px] font-bold text-stone-500 pt-1">出場順（この大学が提出する順番どおりに入力）</div>
              {category.teamFormat.subMatches.map((slot, i) => (
                <div key={i} className="flex items-end gap-2">
                  <span className="text-xs text-stone-500 w-16 shrink-0">{slot.label}</span>
                  <TextField label={slot.type === "doubles" ? "選手1" : "選手名"} value={(lineup[i] || [])[0] || ""} onChange={(v) => setLineupField(i, 0, v)} />
                  {slot.type === "doubles" && <TextField label="選手2" value={(lineup[i] || [])[1] || ""} onChange={(v) => setLineupField(i, 1, v)} />}
                </div>
              ))}
              <Btn size="sm" onClick={addTeam} disabled={!teamName.trim() || !lineupComplete}><Plus className="w-3.5 h-3.5" />チームを登録</Btn>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ============================================================
   トーナメント表(SVG・線あり) — 表示/編集/印刷で共用
============================================================ */
function BracketSvg({ category, hasPrelim, editMode, selected, onSlotClick }) {
  const rounds = Math.max(...category.matches.map((m) => m.round)) + 1;
  const size = Math.pow(2, rounds);
  const UNIT = 44, BOX_W = 186, BOX_H = 42, GAP = 50;
  const width = rounds * (BOX_W + GAP) - GAP + 24;
  const height = size * UNIT + 26;
  function centerY(m) { const span = m.round === 0 ? 2 : Math.pow(2, m.round + 1); return 14 + (m.leafStart + span / 2) * UNIT; }
  function xOf(r) { return 12 + r * (BOX_W + GAP); }
  const byId = {}; category.matches.forEach((m) => (byId[m.id] = m));
  function isEditable(m) { if (m.winner) return false; if (category.kind === "team" && m.subMatches && m.subMatches.some((s) => s.winner)) return false; return true; }
  return (
    <svg width={width} height={height} style={{ minWidth: width }}>
      {Array.from({ length: rounds }).map((_, r) => (<text key={r} x={xOf(r) + BOX_W / 2} y={11} textAnchor="middle" fontSize="11" fontWeight="700" fill="#047857">{roundLabel(r, rounds, hasPrelim)}</text>))}
      {category.matches.map((m) => {
        if (!m.nextMatchId) return null;
        const next = byId[m.nextMatchId];
        if (!next) return null;
        const x1 = xOf(m.round) + BOX_W, y1 = centerY(m), midX = x1 + GAP / 2, y2 = centerY(next);
        return (
          <g key={"line-" + m.id} stroke="#a7c9b6" strokeWidth="1.4" fill="none">
            <line x1={x1} y1={y1} x2={midX} y2={y1} />
            <line x1={midX} y1={Math.min(y1, y2)} x2={midX} y2={Math.max(y1, y2)} />
            <line x1={midX} y1={y2} x2={xOf(next.round)} y2={y2} />
          </g>
        );
      })}
      {category.matches.map((m) => {
        const x = xOf(m.round), y = centerY(m) - BOX_H / 2;
        const editableHere = editMode && isEditable(m);
        return (
          <g key={m.id}>
            <text x={x + 2} y={y - 3} fontSize="9" fontWeight="700" fill="#94a3b8">No.{matchNumber(m)}</text>
            <foreignObject x={x} y={y} width={BOX_W} height={BOX_H}>
              <div className="border border-stone-300 rounded-md bg-white overflow-hidden" style={{ height: BOX_H, fontSize: 11, lineHeight: 1.1 }}>
                {["A", "B"].map((slot) => {
                  const entryId = slot === "A" ? m.entryA : m.entryB;
                  const entry = findEntry(category, entryId);
                  const isSel = selected && selected.matchId === m.id && selected.slot === slot;
                  const clickable = editableHere && entryId;
                  return (
                    <div key={slot} onClick={() => onSlotClick && onSlotClick(m, slot)}
                      className={`px-1.5 flex items-center truncate ${m.winner === slot ? "bg-emerald-50 font-bold text-emerald-800" : "text-stone-700"} ${clickable ? "cursor-pointer hover:bg-amber-50" : ""} ${isSel ? "bg-amber-100" : ""}`}
                      style={{ height: BOX_H / 2 }}>
                      <span className="truncate">{entry ? entry.name : "―"}{entry && entry.affiliation ? <span className="text-stone-400"> {entry.affiliation}</span> : null}</span>
                    </div>
                  );
                })}
              </div>
            </foreignObject>
          </g>
        );
      })}
    </svg>
  );
}
function escapeXml(str) {
  return String(str || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));
}
function truncateName(name, max) {
  const s = String(name || "");
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}
// 印刷/PDF保存用: 外部CSSに依存しない、単体で完結したSVG文字列を生成する
function buildPrintSvgMarkup(category, hasPrelim) {
  const rounds = Math.max(...category.matches.map((m) => m.round)) + 1;
  const size = Math.pow(2, rounds);
  const UNIT = 44, BOX_W = 200, BOX_H = 42, GAP = 50;
  const width = rounds * (BOX_W + GAP) - GAP + 24;
  const height = size * UNIT + 30;
  function centerY(m) { const span = m.round === 0 ? 2 : Math.pow(2, m.round + 1); return 16 + (m.leafStart + span / 2) * UNIT; }
  function xOf(r) { return 12 + r * (BOX_W + GAP); }
  const byId = {}; category.matches.forEach((m) => (byId[m.id] = m));
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`;
  for (let r = 0; r < rounds; r++) svg += `<text x="${xOf(r) + BOX_W / 2}" y="12" text-anchor="middle" font-size="11" font-weight="700" fill="#047857">${escapeXml(roundLabel(r, rounds, hasPrelim))}</text>`;
  category.matches.forEach((m) => {
    if (!m.nextMatchId) return;
    const next = byId[m.nextMatchId];
    if (!next) return;
    const x1 = xOf(m.round) + BOX_W, y1 = centerY(m), midX = x1 + GAP / 2, y2 = centerY(next);
    svg += `<polyline points="${x1},${y1} ${midX},${y1} ${midX},${y2} ${xOf(next.round)},${y2}" fill="none" stroke="#a7c9b6" stroke-width="1.4"/>`;
  });
  category.matches.forEach((m) => {
    const x = xOf(m.round), y = centerY(m) - BOX_H / 2;
    svg += `<text x="${x + 2}" y="${y - 3}" font-size="9" font-weight="700" fill="#94a3b8">No.${escapeXml(matchNumber(m))}</text>`;
    ["A", "B"].forEach((slot, si) => {
      const entryId = slot === "A" ? m.entryA : m.entryB;
      const entry = findEntry(category, entryId);
      const isWinner = m.winner === slot;
      const rowY = y + si * (BOX_H / 2);
      svg += `<rect x="${x}" y="${rowY}" width="${BOX_W}" height="${BOX_H / 2}" fill="${isWinner ? "#ecfdf5" : "#ffffff"}" stroke="#d6d3d1" stroke-width="1"/>`;
      const label = entry ? truncateName(entry.name, 18) + (entry.affiliation ? "  " + truncateName(entry.affiliation, 12) : "") : "―";
      svg += `<text x="${x + 7}" y="${rowY + BOX_H / 4 + 4}" font-size="11" font-weight="${isWinner ? 700 : 400}" fill="${isWinner ? "#065f46" : "#44403c"}">${escapeXml(label)}</text>`;
    });
  });
  svg += `</svg>`;
  return svg;
}
function BracketMini({ category, def, updateState, hasPrelim, tournamentName, className = "" }) {
  const [editMode, setEditMode] = useState(false);
  const [selected, setSelected] = useState(null);
  const [printMsg, setPrintMsg] = useState(null);
  function isEditable(m) { if (m.winner) return false; if (category.kind === "team" && m.subMatches && m.subMatches.some((s) => s.winner)) return false; return true; }
  function handleClick(m, slot) {
    if (!editMode || !isEditable(m)) return;
    const entryId = slot === "A" ? m.entryA : m.entryB;
    if (!entryId) return;
    if (!selected) { setSelected({ matchId: m.id, slot }); return; }
    if (selected.matchId === m.id && selected.slot === slot) { setSelected(null); return; }
    updateState((d) => swapEntries(d, def.key, selected.matchId, selected.slot, m.id, slot));
    setSelected(null);
  }
  function buildHtmlDoc() {
    const svgMarkup = buildPrintSvgMarkup(category, hasPrelim);
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeXml(def.label)} 組み合わせ</title>
<style>
body{font-family:-apple-system,"Hiragino Sans","Yu Gothic","Noto Sans JP",sans-serif;padding:20px;color:#1c2620;}
h1{font-size:18px;margin:0 0 2px;}
h2{font-size:13px;color:#666;margin:0 0 16px;font-weight:normal;}
svg{max-width:100%;height:auto;display:block;}
p.hint{font-size:12px;color:#888;margin-top:16px;}
@media print{ p.hint{display:none;} }
</style></head><body>
<h1>${escapeXml(tournamentName || "バドミントン大会")}</h1>
<h2>${escapeXml(def.label)}　組み合わせ</h2>
${svgMarkup}
<p class="hint">この画面は自動的に印刷ダイアログが開きます。開かない場合はCtrl+P（Macは⌘+P）を押し、「PDFに保存」を選んでください。</p>
<script>window.onload=function(){setTimeout(function(){try{window.print();}catch(e){}},250);};<\/script>
</body></html>`;
  }
  function handlePrint() {
    setPrintMsg(null);
    const html = buildHtmlDoc();
    let win = null;
    try { win = window.open("", "_blank"); } catch (e) { win = null; }
    if (win && win.document) {
      win.document.write(html);
      win.document.close();
      win.focus();
    } else {
      try {
        const blob = new Blob([html], { type: "text/html" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url; a.download = `${def.label}_組み合わせ.html`;
        document.body.appendChild(a); a.click(); document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        setPrintMsg("新しいタブを開けなかったため、HTMLファイルをダウンロードしました。ダウンロードしたファイルを開き、ブラウザの印刷機能から「PDFに保存」を選んでください。");
      } catch (e2) {
        setPrintMsg("PDFの出力に失敗しました。お手数ですが、この組み合わせ表をブラウザの印刷機能（Ctrl+P / ⌘+P）で直接印刷し、PDFに保存してください。");
      }
    }
  }
  return (
    <div className={className}>
      <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
        <span className="text-[11px] text-stone-400">{editMode ? "入れ替えたい選手名を2つクリック" : ""}</span>
        <div className="flex items-center gap-3">
          <button onClick={() => { setEditMode((e) => !e); setSelected(null); }} className="text-xs font-bold text-emerald-700 hover:underline">{editMode ? "編集を終了" : "組み合わせを編集"}</button>
          <button onClick={handlePrint} className="text-xs font-bold text-emerald-700 hover:underline">PDFとして保存</button>
        </div>
      </div>
      {printMsg && <div className="text-[11px] text-amber-700 bg-amber-50 rounded-md px-2.5 py-1.5 mb-2">{printMsg}</div>}
      <div className="overflow-x-auto"><BracketSvg category={category} hasPrelim={hasPrelim} editMode={editMode} selected={selected} onSlotClick={handleClick} /></div>
    </div>
  );
}

/* ============================================================
   進行管理画面
============================================================ */
function LiveScreen({ state, updateState, now }) {
  const enabledCats = CATEGORY_DEFS.filter((def) => state.categories[def.key] && state.categories[def.key].matches.length > 0);
  if (enabledCats.length === 0) return <div className="text-center py-20 text-stone-400 text-sm">まだ組み合わせが確定した種目がありません。「大会設定」タブから登録してください。</div>;
  return (
    <div className="space-y-4">
      <OverviewBar state={state} />
      <PlayerRestPanel players={state.players} now={now} />
      {enabledCats.map((def) => (<CategoryLivePanel key={def.key} def={def} category={state.categories[def.key]} state={state} updateState={updateState} now={now} tournamentName={state.tournamentName} />))}
    </div>
  );
}
function OverviewBar({ state }) {
  const rows = CATEGORY_DEFS.filter((def) => state.categories[def.key] && state.categories[def.key].matches.length > 0).map((def) => {
    const cat = state.categories[def.key];
    return { key: def.key, label: def.label, kind: cat.kind, ...categoryProgress(cat) };
  });
  if (rows.length === 0) return null;
  const totalGameRemaining = rows.reduce((s, r) => s + (r.gameTotal - r.gameDone), 0);
  const courtsUsed = state.courts.filter((c) => isCourtOccupied(state, c.id)).length;
  return (
    <Card className="p-4">
      <div className="flex items-center justify-between mb-2 flex-wrap gap-1">
        <span className="text-xs font-bold text-stone-500">種目別 残り試合数</span>
        <span className="text-xs text-stone-400">全体 残り{totalGameRemaining}試合{state.courts.length > 0 && ` ・ コート使用中 ${courtsUsed}/${state.courts.length}`}</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {rows.map((r) => {
          const tieRemaining = r.tieTotal - r.tieDone, gameRemaining = r.gameTotal - r.gameDone;
          return (
            <Pill key={r.key} tone={gameRemaining === 0 ? "ready" : "wait"}>
              {r.kind === "team" ? `${r.label} 残り${tieRemaining}対戦（${gameRemaining}試合）` : `${r.label} 残り${gameRemaining}試合`}
            </Pill>
          );
        })}
      </div>
    </Card>
  );
}
function PlayerRestPanel({ players, now }) {
  const [open, setOpen] = useState(false);
  const list = Object.values(players).sort((a, b) => a.name.localeCompare(b.name, "ja"));
  if (list.length === 0) return null;
  return (
    <Card>
      <button onClick={() => setOpen((o) => !o)} className="w-full flex items-center justify-between px-5 py-3">
        <span className="text-sm font-bold text-stone-700 flex items-center gap-2"><Clock className="w-4 h-4 text-emerald-700" />選手の経過時間（{list.length}名）</span>
        {open ? <ChevronDown className="w-4 h-4 text-stone-400" /> : <ChevronRight className="w-4 h-4 text-stone-400" />}
      </button>
      {open && (<div className="px-5 pb-4 grid grid-cols-2 sm:grid-cols-3 gap-2">{list.map((p) => { const el = p.lastMatchEndTime ? now - p.lastMatchEndTime : null; return (<div key={p.id} className="flex items-center justify-between bg-stone-50 rounded-lg px-2.5 py-1.5 text-xs"><span className="text-stone-700 truncate mr-1">{p.name}</span>{el === null ? <Pill tone="wait">未出場</Pill> : <span className={`font-bold ${el >= REST_MS ? "text-emerald-600" : "text-amber-600"}`}>{fmtElapsed(el)}</span>}</div>); })}</div>)}
    </Card>
  );
}
function MatchGroup({ title, tone, icon, empty, children }) {
  const arr = React.Children.toArray(children);
  return (<div><div className="flex items-center gap-1.5 mb-2"><Pill tone={tone}>{icon}{title}</Pill>{arr.length > 0 && <span className="text-xs text-stone-400">{arr.length}件</span>}</div>{arr.length > 0 ? <div className="space-y-2">{children}</div> : <div className="text-xs text-stone-400 pl-1">{empty}</div>}</div>);
}

function CategoryLivePanel({ def, category, state, updateState, now, tournamentName }) {
  const [showBracket, setShowBracket] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const pending = category.matches.filter((m) => !m.winner);
  const completed = category.matches.filter((m) => m.winner);
  const rounds = Math.max(...category.matches.map((m) => m.round)) + 1;
  const hasPrelim = hasPrelimRound(category.entries.length);
  const inProgress = pending.filter((m) => m.assignedCourtId);
  const readyNotAssigned = pending.filter((m) => !m.assignedCourtId && m.entryA && m.entryB);
  const waitingOpp = pending.filter((m) => !m.entryA || !m.entryB);
  const activeTies = pending.filter((m) => m.entryA && m.entryB);
  const finalMatch = category.matches.find((m) => m.round === rounds - 1);
  const champion = finalMatch && finalMatch.winner ? fmtEntryName(category, finalMatch.winner === "A" ? finalMatch.entryA : finalMatch.entryB) : null;
  const progress = categoryProgress(category);
  const progressLabel = def.kind === "team"
    ? `${progress.tieDone}/${progress.tieTotal}対戦完了（残り${progress.tieTotal - progress.tieDone}対戦・${progress.gameTotal - progress.gameDone}試合）`
    : `${progress.gameDone}/${progress.gameTotal}試合完了（残り${progress.gameTotal - progress.gameDone}）`;

  return (
    <Card>
      <div className="px-5 py-4 flex items-center justify-between border-b border-stone-100 flex-wrap gap-2">
        <div className="flex items-center gap-2 flex-wrap"><span className="font-bold text-stone-800">{def.label}</span><span className="text-xs text-stone-400">{progressLabel}</span>{champion && <Pill tone="ready">🏆 優勝 {champion}</Pill>}</div>
        <button onClick={() => setShowBracket((s) => !s)} className="text-xs text-emerald-700 font-bold hover:underline shrink-0">{showBracket ? "組み合わせを隠す" : "組み合わせを見る"}</button>
      </div>
      {showBracket && <div className="px-5 pt-4"><BracketMini category={category} def={def} updateState={updateState} hasPrelim={hasPrelim} tournamentName={tournamentName} /></div>}
      <div className="p-5 space-y-5">
        {def.kind === "team" ? (
          <MatchGroup title="進行中の対戦" tone="ready" icon={<Users className="w-3.5 h-3.5" />} empty="現在ありません">
            {activeTies.map((m) => (<TeamTieCard key={m.id} category={category} def={def} match={m} rounds={rounds} hasPrelim={hasPrelim} state={state} updateState={updateState} now={now} />))}
          </MatchGroup>
        ) : (
          <>
            <MatchGroup title="コートで進行中" tone="live" icon={<Users className="w-3.5 h-3.5" />} empty="現在ありません">
              {inProgress.map((m) => (<IndividualMatchRow key={m.id} category={category} def={def} match={m} rounds={rounds} hasPrelim={hasPrelim} state={state} now={now} updateState={updateState} />))}
            </MatchGroup>
            <MatchGroup title="今すぐ組める試合" tone="ready" icon={<Check className="w-3.5 h-3.5" />} empty="現在ありません">
              {readyNotAssigned.map((m) => (<IndividualMatchRow key={m.id} category={category} def={def} match={m} rounds={rounds} hasPrelim={hasPrelim} state={state} now={now} updateState={updateState} />))}
            </MatchGroup>
          </>
        )}
        {waitingOpp.length > 0 && (<MatchGroup title="対戦相手待ち" tone="wait">{waitingOpp.map((m) => (<div key={m.id} className="text-sm text-stone-400 px-3 py-2 bg-stone-50 rounded-lg">No.{matchNumber(m)} {roundLabel(m.round, rounds, hasPrelim)}：<EntryLabel category={category} entryId={m.entryA} /> vs <EntryLabel category={category} entryId={m.entryB} /></div>))}</MatchGroup>)}
        {completed.length > 0 && (
          <div>
            <button onClick={() => setShowDone((s) => !s)} className="text-xs font-bold text-stone-400 hover:text-stone-600 flex items-center gap-1">{showDone ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}完了した試合（{completed.length}）</button>
            {showDone && (<div className="mt-2 space-y-1.5">{completed.sort((a, b) => b.completedAt - a.completedAt).map((m) => (def.kind === "team" ? <CompletedTeamRow key={m.id} category={category} def={def} match={m} rounds={rounds} hasPrelim={hasPrelim} updateState={updateState} /> : <CompletedRow key={m.id} category={category} def={def} match={m} rounds={rounds} hasPrelim={hasPrelim} updateState={updateState} />))}</div>)}
          </div>
        )}
      </div>
    </Card>
  );
}

function IndividualMatchRow({ category, def, match, rounds, hasPrelim, state, now, updateState }) {
  const [picked, setPicked] = useState(null);
  const [note, setNote] = useState("");
  const entryA = findEntry(category, match.entryA);
  const entryB = findEntry(category, match.entryB);
  const groupIds = entryA && entryB ? [...entryA.playerIds, ...entryB.playerIds] : [];
  const elapsed = groupElapsed(state.players, groupIds, now);
  const assignedCourt = match.assignedCourtId ? state.courts.find((c) => c.id === match.assignedCourtId) : null;
  const busyNames = busyNamesAmong(state, groupIds);
  function doResult(slot) { updateState((d) => recordIndividualResult(d, def.key, match.id, slot, note)); setPicked(null); setNote(""); }
  return (
    <div className="border border-stone-200 rounded-xl px-3 py-2.5">
      <div className="flex items-center justify-between mb-1.5 flex-wrap gap-1">
        <span className="text-[11px] font-bold text-emerald-700">No.{matchNumber(match)} <span className="text-stone-400 font-normal">{roundLabel(match.round, rounds, hasPrelim)}</span></span>
        <div className="flex items-center gap-1.5">{assignedCourt && <Pill tone="live">{assignedCourt.name}</Pill>}{elapsed !== null && <span className={`text-[11px] font-bold flex items-center gap-1 ${elapsed >= REST_MS ? "text-emerald-600" : "text-amber-600"}`}><Clock className="w-3 h-3" />{fmtElapsed(elapsed)}</span>}</div>
      </div>
      {picked === null ? (
        <>
          <div className="flex gap-2 mb-2">
            <button onClick={() => setPicked("A")} className="flex-1 text-left px-3 py-2 rounded-lg border border-stone-200 hover:border-emerald-400 hover:bg-emerald-50 text-sm font-semibold text-stone-700"><EntryLabel category={category} entryId={match.entryA} /></button>
            <span className="text-stone-300 self-center text-xs">vs</span>
            <button onClick={() => setPicked("B")} className="flex-1 text-left px-3 py-2 rounded-lg border border-stone-200 hover:border-emerald-400 hover:bg-emerald-50 text-sm font-semibold text-stone-700"><EntryLabel category={category} entryId={match.entryB} /></button>
          </div>
          {!assignedCourt ? <CourtPicker state={state} onAssign={(courtId) => updateState((d) => assignMatchToCourt(d, def.key, match.id, courtId))} blocked={busyNames.length > 0} blockedReason={busyNames.length > 0 ? `${busyNames.join("・")}が他の試合中` : null} /> : <Btn size="sm" variant="subtle" onClick={() => updateState((d) => releaseCourt(d, def.key, match.id))}><X className="w-3.5 h-3.5" />コートを解除</Btn>}
        </>
      ) : (
        <div className="bg-emerald-50 rounded-lg px-3 py-2 space-y-2">
          <div className="flex items-center justify-between flex-wrap gap-2"><span className="text-sm font-bold text-emerald-800">{fmtEntryName(category, picked === "A" ? match.entryA : match.entryB)} の勝ち</span><div className="flex gap-2"><Btn size="sm" onClick={() => doResult(picked)}>確定</Btn><Btn size="sm" variant="subtle" onClick={() => setPicked(null)}>取消</Btn></div></div>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="スコアメモ(任意) 例: 21-15, 21-18" className="w-full text-xs border border-emerald-200 rounded-md px-2 py-1.5 bg-white" />
        </div>
      )}
    </div>
  );
}
function CompletedRow({ category, def, match, rounds, hasPrelim, updateState }) {
  const [confirming, setConfirming] = useState(false);
  const [msg, setMsg] = useState(null);
  function undo() { updateState((d) => { const r = undoIndividualMatch(d, def.key, match.id); if (!r.ok) setMsg(r.reason); }); setConfirming(false); }
  return (
    <div className="text-xs bg-stone-50 rounded-lg px-3 py-2">
      <div className="flex items-center justify-between flex-wrap gap-1">
        <span className="text-stone-500">No.{matchNumber(match)} {roundLabel(match.round, rounds, hasPrelim)}：<span className={match.winner === "A" ? "font-bold text-stone-800" : ""}><EntryLabel category={category} entryId={match.entryA} /></span> vs <span className={match.winner === "B" ? "font-bold text-stone-800" : ""}><EntryLabel category={category} entryId={match.entryB} /></span>{match.completedAt && <span className="text-stone-300 ml-2">{fmtClock(match.completedAt)}</span>}{match.note && <span className="text-stone-400 ml-2">{match.note}</span>}</span>
        {!confirming ? <button onClick={() => setConfirming(true)} className="text-stone-400 hover:text-rose-600 flex items-center gap-1"><RotateCcw className="w-3 h-3" />取消</button> : <div className="flex items-center gap-1.5"><button onClick={undo} className="text-rose-600 font-bold">取消実行</button><button onClick={() => setConfirming(false)} className="text-stone-400">戻る</button></div>}
      </div>
      {msg && <div className="text-rose-500 mt-1">{msg}</div>}
    </div>
  );
}
function CompletedTeamRow({ category, def, match, rounds, hasPrelim, updateState }) {
  const [confirming, setConfirming] = useState(false);
  const [msg, setMsg] = useState(null);
  const done = (match.subMatches || []).filter((s) => s.winner);
  const winsA = done.filter((s) => s.winner === "A").length, winsB = done.filter((s) => s.winner === "B").length;
  function undo() { updateState((d) => { const r = undoLastSubMatch(d, def.key, match.id); if (!r.ok) setMsg(r.reason); }); setConfirming(false); }
  return (
    <div className="text-xs bg-stone-50 rounded-lg px-3 py-2">
      <div className="flex items-center justify-between flex-wrap gap-1">
        <span className="text-stone-500">No.{matchNumber(match)} {roundLabel(match.round, rounds, hasPrelim)}：<span className={match.winner === "A" ? "font-bold text-stone-800" : ""}>{fmtEntryName(category, match.entryA)}</span> {winsA}-{winsB} <span className={match.winner === "B" ? "font-bold text-stone-800" : ""}>{fmtEntryName(category, match.entryB)}</span></span>
        {!confirming ? <button onClick={() => setConfirming(true)} className="text-stone-400 hover:text-rose-600 flex items-center gap-1"><RotateCcw className="w-3 h-3" />直前の試合を取消</button> : <div className="flex items-center gap-1.5"><button onClick={undo} className="text-rose-600 font-bold">取消実行</button><button onClick={() => setConfirming(false)} className="text-stone-400">戻る</button></div>}
      </div>
      {msg && <div className="text-rose-500 mt-1">{msg}</div>}
    </div>
  );
}

function TeamTieCard({ category, def, match, rounds, hasPrelim, state, updateState, now }) {
  const entryA = findEntry(category, match.entryA);
  const entryB = findEntry(category, match.entryB);
  const sub = match.subMatches || [];
  const done = sub.filter((s) => s.winner);
  const winsA = done.filter((s) => s.winner === "A").length, winsB = done.filter((s) => s.winner === "B").length;
  return (
    <div className="border border-stone-200 rounded-xl overflow-hidden">
      <div className="px-3 py-2.5 flex items-center justify-between bg-stone-50"><span className="text-[11px] font-bold text-emerald-700">No.{matchNumber(match)} <span className="text-stone-400 font-normal">{roundLabel(match.round, rounds, hasPrelim)}</span></span><span className="text-xs text-stone-500">{done.length}/{sub.length}試合終了</span></div>
      <div className="px-3 py-2.5 flex items-center justify-between gap-2"><div className="text-sm font-bold text-stone-800 flex-1">{entryA ? entryA.name : "―"}</div><div className="text-lg font-black tabular-nums text-emerald-800 shrink-0">{winsA} - {winsB}</div><div className="text-sm font-bold text-stone-800 flex-1 text-right">{entryB ? entryB.name : "―"}</div></div>
      <div className="px-3 pb-3 space-y-1.5">{sub.map((s) => (<SubMatchRow key={s.id} def={def} match={match} sub={s} state={state} now={now} updateState={updateState} />))}</div>
    </div>
  );
}
function SubMatchRow({ def, match, sub, state, now, updateState }) {
  const [picked, setPicked] = useState(null);
  const [note, setNote] = useState("");
  const nameA = sub.playersA.map((pid) => state.players[pid]?.name).join("・") || "(未登録)";
  const nameB = sub.playersB.map((pid) => state.players[pid]?.name).join("・") || "(未登録)";
  const elapsed = groupElapsed(state.players, [...sub.playersA, ...sub.playersB], now);
  const assignedCourt = sub.assignedCourtId ? state.courts.find((c) => c.id === sub.assignedCourtId) : null;
  const busyNames = busyNamesAmong(state, [...sub.playersA, ...sub.playersB]);
  if (sub.winner) {
    return (<div className="text-xs px-2.5 py-1.5 rounded-md bg-stone-50 flex items-center justify-between flex-wrap gap-1"><span className="text-stone-500">{sub.label}: <span className={sub.winner === "A" ? "font-bold text-emerald-700" : ""}>{nameA}</span> vs <span className={sub.winner === "B" ? "font-bold text-emerald-700" : ""}>{nameB}</span></span>{sub.note && <span className="text-stone-400">{sub.note}</span>}</div>);
  }
  return (
    <div className="border border-stone-200 rounded-lg px-2.5 py-2">
      <div className="flex items-center justify-between mb-1 flex-wrap gap-1">
        <span className="text-[11px] font-bold text-stone-500">{sub.label}（{sub.type === "doubles" ? "ダブルス" : "シングルス"}）</span>
        <div className="flex items-center gap-1.5">{assignedCourt && <Pill tone="live">{assignedCourt.name}</Pill>}{elapsed !== null && <span className={`text-[11px] font-bold ${elapsed >= REST_MS ? "text-emerald-600" : "text-amber-600"}`}>{fmtElapsed(elapsed)}</span>}</div>
      </div>
      {picked === null ? (
        <>
          <div className="flex gap-1.5 mb-1.5">
            <button onClick={() => setPicked("A")} className="flex-1 text-left px-2 py-1.5 rounded-md border border-stone-200 hover:border-emerald-400 hover:bg-emerald-50 text-xs font-semibold text-stone-700">{nameA}</button>
            <span className="text-stone-300 self-center text-[10px]">vs</span>
            <button onClick={() => setPicked("B")} className="flex-1 text-left px-2 py-1.5 rounded-md border border-stone-200 hover:border-emerald-400 hover:bg-emerald-50 text-xs font-semibold text-stone-700">{nameB}</button>
          </div>
          {!assignedCourt ? <CourtPicker state={state} onAssign={(courtId) => updateState((d) => assignSubMatchToCourt(d, def.key, match.id, sub.id, courtId))} blocked={busyNames.length > 0} blockedReason={busyNames.length > 0 ? `${busyNames.join("・")}が他の試合中` : null} /> : <Btn size="sm" variant="subtle" onClick={() => updateState((d) => releaseSubMatchCourt(d, def.key, match.id, sub.id))}><X className="w-3 h-3" />コートを解除</Btn>}
        </>
      ) : (
        <div className="bg-emerald-50 rounded-md px-2 py-1.5 space-y-1.5">
          <div className="flex items-center justify-between flex-wrap gap-1.5"><span className="text-xs font-bold text-emerald-800">{picked === "A" ? nameA : nameB} の勝ち</span><div className="flex gap-1.5"><Btn size="sm" onClick={() => { updateState((d) => recordSubMatchResult(d, def.key, match.id, sub.id, picked, note)); setPicked(null); setNote(""); }}>確定</Btn><Btn size="sm" variant="subtle" onClick={() => setPicked(null)}>取消</Btn></div></div>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="スコアメモ(任意)" className="w-full text-xs border border-emerald-200 rounded-md px-2 py-1 bg-white" />
        </div>
      )}
    </div>
  );
}

/* ============================================================
   コート状況画面
============================================================ */
function CourtBoard({ state, updateState, now }) {
  if (state.courts.length === 0) return <div className="text-center py-20 text-stone-400 text-sm">「大会設定」タブでコートを登録してください。</div>;
  const occByCourtId = {};
  const readyList = [];
  const busy = playersCurrentlyPlaying(state);
  CATEGORY_DEFS.forEach((def) => {
    const cat = state.categories[def.key];
    if (!cat) return;
    cat.matches.forEach((m) => {
      if (m.winner) return;
      if (def.kind === "team") {
        (m.subMatches || []).forEach((sm) => {
          if (sm.winner) return;
          if (sm.assignedCourtId) occByCourtId[sm.assignedCourtId] = { def, cat, m, sm };
          else if (![...sm.playersA, ...sm.playersB].some((pid) => busy.has(pid))) readyList.push({ def, cat, m, sm });
        });
      } else {
        if (!m.entryA || !m.entryB) return;
        if (m.assignedCourtId) occByCourtId[m.assignedCourtId] = { def, cat, m };
        else {
          const entryA = findEntry(cat, m.entryA), entryB = findEntry(cat, m.entryB);
          const ids = [...(entryA ? entryA.playerIds : []), ...(entryB ? entryB.playerIds : [])];
          if (!ids.some((pid) => busy.has(pid))) readyList.push({ def, cat, m });
        }
      }
    });
  });
  return (
    <div className="grid sm:grid-cols-2 gap-3">
      {state.courts.map((court) => (<CourtCard key={court.id} court={court} occ={occByCourtId[court.id]} readyList={readyList} players={state.players} updateState={updateState} now={now} />))}
    </div>
  );
}
function CourtCard({ court, occ, readyList, players, updateState, now }) {
  const [picking, setPicking] = useState(false);
  if (occ) {
    const { def, cat, m, sm } = occ;
    const isSub = !!sm;
    const nameA = isSub ? (sm.playersA.map((pid) => players[pid]?.name || "?").join("・") || "(未登録)") : null;
    const nameB = isSub ? (sm.playersB.map((pid) => players[pid]?.name || "?").join("・") || "(未登録)") : null;
    const assignedAt = isSub ? sm.assignedAt : m.assignedAt;
    const elapsed = assignedAt ? now - assignedAt : null;
    function release() { updateState((d) => (isSub ? releaseSubMatchCourt(d, def.key, m.id, sm.id) : releaseCourt(d, def.key, m.id))); }
    return (
      <Card className="p-4">
        <div className="flex items-center justify-between mb-2"><span className="font-bold text-stone-800 flex items-center gap-1.5"><CourtMark className="w-4 h-4 text-emerald-700" />{court.name}</span><Pill tone="live">使用中</Pill></div>
        <div className="text-xs text-emerald-700 font-bold mb-1">No.{matchNumber(m)} {def.label}{isSub && ` ・ ${fmtEntryName(cat, m.entryA)} vs ${fmtEntryName(cat, m.entryB)} ・ ${sm.label}`}</div>
        <div className="text-sm font-bold text-stone-800 mb-1">
          {isSub ? (<>{nameA} <span className="text-stone-300 font-normal">vs</span> {nameB}</>) : (<><EntryLabel category={cat} entryId={m.entryA} /> <span className="text-stone-300 font-normal">vs</span> <EntryLabel category={cat} entryId={m.entryB} /></>)}
        </div>
        {!isSub && def.kind === "team" && <div className="text-xs text-stone-500 mb-2">{(m.subMatches || []).filter((s) => s.winner).length}/{(m.subMatches || []).length}試合終了</div>}
        {elapsed !== null && <div className="text-xs text-stone-400 mb-2 flex items-center gap-1"><Clock className="w-3 h-3" />開始から{fmtElapsed(elapsed)}</div>}
        <Btn size="sm" variant="subtle" onClick={release}><X className="w-3.5 h-3.5" />コートを解除</Btn>
      </Card>
    );
  }
  return (
    <Card className="p-4">
      <div className="flex items-center justify-between mb-2"><span className="font-bold text-stone-800 flex items-center gap-1.5"><CourtMark className="w-4 h-4 text-stone-300" />{court.name}</span><Pill tone="wait">空き</Pill></div>
      {!picking ? (<Btn size="sm" variant="ghost" onClick={() => setPicking(true)} disabled={readyList.length === 0}>{readyList.length === 0 ? "組める試合なし" : "試合を入れる"}</Btn>) : (
        <div className="space-y-1.5 max-h-56 overflow-y-auto">
          {readyList.map((item, i) => {
            const { def, cat, m, sm } = item;
            const label = sm ? `${fmtEntryName(cat, m.entryA)} vs ${fmtEntryName(cat, m.entryB)} - ${sm.label}` : `${fmtEntryName(cat, m.entryA)} vs ${fmtEntryName(cat, m.entryB)}`;
            return (<button key={i} onClick={() => { updateState((d) => (sm ? assignSubMatchToCourt(d, def.key, m.id, sm.id, court.id) : assignMatchToCourt(d, def.key, m.id, court.id))); setPicking(false); }} className="w-full text-left text-xs px-2.5 py-1.5 rounded-md bg-stone-50 hover:bg-emerald-50 border border-stone-200"><span className="font-bold text-emerald-700">No.{matchNumber(m)} {def.label}</span> {label}</button>);
          })}
          <button onClick={() => setPicking(false)} className="text-xs text-stone-400">キャンセル</button>
        </div>
      )}
    </Card>
  );
}
