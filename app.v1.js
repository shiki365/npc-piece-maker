/*!
 * app.v1.js - NPC駒メーカー (UI)
 *
 * state = { mode, memo, table, columns, labels, kept, pasted, opts, edited, copied }
 *   mode:    "memo" (NPC notes and scenario text) or "table". memo / table: the text of each.
 *   columns: { <header>: kind } where the user changed what a column of the table is.
 *   labels:  { <key(label)>: "skill" | "status" | "param" | "ignore" } where the user changed what a
 *            label of the memo is (警戒値 -> param). Kept by "最初に戻す": it is how this person's
 *            scenarios write things.
 *   kept:    characters the user confirmed ("確定"): the list as it was then, hand edits included.
 *            They come first and no longer follow the input, which is emptied for the next NPC.
 *   pasted:  characters taken from what character sheet sites copy for CCFOLIA; they follow the
 *            ones read from the text until confirmed.
 *   opts:    { size, commonCommands, secret, hideStatus } what every piece follows (see piece.v1.js), and
 *            { roll, secretRoll, suffix, proseToMemo } how the memo is read (see parse.v1.js)
 *   edited:  null while the list simply follows the input. The first hand edit freezes a copy of
 *            the list here; from then on the input no longer rebuilds it (the boxes are read-only)
 *            until the user confirms (edits are kept) or chooses "入力から作り直す" (they are not).
 *   copied:  fingerprints of the pieces copied so far, as they were when copied. A piece that has been
 *            changed since is not among them any more, so it counts as not copied. Not part of undo, and
 *            not in project files (they belong to one evening of pasting into one room).
 * A character: { line, name, memo, initiative, externalUrl, commands, color, size, secret, invisible,
 *                hideStatus, status, params, faces: [<label>] }
 *   size / secret / hideStatus are null to follow opts. line: the line of the input, or KEPT / PASTED / "".
 * The chosen piece is the one the copy button copies; copying moves the choice to the next piece that
 * has not been copied, so the button can be pressed again each time the user comes back from CCFOLIA.
 */
(function () {
  "use strict";

  // Texts are written in Japanese and go through t() (i18n.v1.js); the Japanese text is the key.
  const t = (text, vars) => (window.I18n ? window.I18n.t(text, vars)
    : vars ? text.replace(/\{(\w+)\}/g, (all, name) => (name in vars ? String(vars[name]) : all)) : text);
  const LANG = window.I18n ? window.I18n.lang : "ja";

  const P = window.NpcParse, N = window.NpcPiece;
  const $ = sel => document.querySelector(sel);
  const $$ = sel => [...document.querySelectorAll(sel)];

  const APP = "ccf-npc-piece-maker";
  const OLD_APP = "ccf-character-batch-maker"; // the ZIP tool this one follows: its project files open too, without images
  const SAVE_KEY = APP + ".state", TAB_KEY = APP + ".tab", HELP_KEY = APP + ".help", EDITOR_KEY = APP + ".editor";
  const MAX_UNDO = 150;
  const MAX_MARKS = 500;
  const BOARD_STATUSES = 8; // the character list on CCFOLIA's board shows this many statuses of a piece
  const KEPT = "✓", PASTED = "⧉";
  const PASTE_KEY = /Mac|iPhone|iPad/.test(navigator.platform || "") ? "⌘+V" : "Ctrl+V";
  // "例を入れる": examples written for the page's language (samples.v1.js)
  const SAMPLES = window.NpcSamples[LANG] || window.NpcSamples.ja;

  const LABEL_KINDS = [["skill", t("技能（判定にする）")], ["status", t("ステータス")], ["param", t("パラメータ")], ["ignore", t("使わない")]];
  const SOURCE_STATE = { name: t("名前"), section: t("見出し"), skip: t("使わない"), read: "", partial: "", unread: "" };

  const defaultOpts = () => ({ size: null, commonCommands: "", secret: false, hideStatus: false, roll: "auto", secretRoll: false, suffix: "alpha", proseToMemo: false });
  const defaultState = () => ({ mode: "memo", memo: "", table: "", columns: {}, labels: {}, kept: [], pasted: [], opts: defaultOpts(), edited: null, copied: [] });

  let state = defaultState();
  let parsed = { columns: [], chars: [], warnings: [] };
  let chars = [];
  let selected = -1;

  function status(message, isError) {
    const el = $("#status");
    el.textContent = message;
    el.classList.toggle("error", !!isError);
  }

  const sayHowToPaste = () => status(t("コピーしたら、ココフォリアの盤面をクリックして {key} で貼ります。", { key: PASTE_KEY }));

  // ---------------------------------------------------------------- state

  const str = v => String(v == null ? "" : v);
  const numOr = (v, d) => typeof v === "number" && Number.isFinite(v) ? v : d;
  const boolOrNull = v => typeof v === "boolean" ? v : null;
  const sizeOrNull = v => typeof v === "number" && Number.isFinite(v) ? Math.min(Math.max(Math.round(v), 1), 100) : null;
  const sizeFrom = text => str(text).trim() === "" ? null : sizeOrNull(P.number(text));
  const nameOf = c => c.name || t("名前なし");

  const cleanChar = c => ({
    line: c.line || "", name: str(c.name), memo: str(c.memo), initiative: numOr(c.initiative, 0),
    externalUrl: str(c.externalUrl), commands: str(c.commands),
    color: /^#[0-9a-f]{6}$/i.test(c.color || "") ? c.color : N.COLOR, size: sizeOrNull(c.size),
    secret: boolOrNull(c.secret), invisible: !!c.invisible, hideStatus: boolOrNull(c.hideStatus),
    status: (Array.isArray(c.status) ? c.status : []).filter(s => s && typeof s === "object")
      .map(s => ({ label: str(s.label), value: numOr(s.value, 0), max: numOr(s.max, 0) })),
    params: (Array.isArray(c.params) ? c.params : []).filter(p => p && typeof p === "object")
      .map(p => ({ label: str(p.label), value: str(p.value) })),
    // the old tool kept { label, image } here
    faces: (Array.isArray(c.faces) ? c.faces : []).map(f => str(f && typeof f === "object" ? f.label : f)).filter(f => f.trim()),
  });
  const cleanChars = list => (Array.isArray(list) ? list : []).filter(c => c && typeof c === "object").map(cleanChar);

  function normalize(s) {
    const d = defaultState();
    if (!s || typeof s !== "object") return d;
    const opts = Object.assign(defaultOpts(), s.opts && typeof s.opts === "object" ? s.opts : {});
    const columns = {}, labels = {};
    const kinds = P.KINDS.map(k => k.id);
    if (s.columns && typeof s.columns === "object") for (const h of Object.keys(s.columns)) if (kinds.includes(s.columns[h])) columns[h] = s.columns[h];
    if (s.labels && typeof s.labels === "object") for (const k of Object.keys(s.labels)) if (LABEL_KINDS.some(([id]) => id === s.labels[k])) labels[k] = s.labels[k];
    return {
      mode: s.mode === "table" ? "table" : "memo", memo: str(s.memo), table: str(s.table), columns, labels,
      kept: cleanChars(s.kept), pasted: cleanChars(s.pasted),
      opts: {
        size: sizeOrNull(opts.size), commonCommands: str(opts.commonCommands), secret: !!opts.secret, hideStatus: !!opts.hideStatus,
        roll: Object.prototype.hasOwnProperty.call(P.ROLLS, opts.roll) ? opts.roll : "auto", secretRoll: !!opts.secretRoll,
        suffix: opts.suffix === "number" ? "number" : "alpha", proseToMemo: !!opts.proseToMemo,
      },
      edited: Array.isArray(s.edited) ? cleanChars(s.edited) : null,
      copied: (Array.isArray(s.copied) ? s.copied : []).filter(m => typeof m === "string").slice(-MAX_MARKS),
    };
  }

  let saveTimer = 0; // 0 while there is nothing to save
  function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(state));
    } catch (err) {
      status(t("ブラウザに自動保存できませんでした。「プロジェクトを保存」でファイルに残してください。"), true);
    }
  }
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 400);
  }
  // Closed or reloaded before those 400 ms were over.
  window.addEventListener("pagehide", () => { if (saveTimer) saveNow(); });

  function loadSaved() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (raw) state = normalize(JSON.parse(raw));
    } catch (err) { /* private mode or broken data: start fresh */ }
  }

  // What was entered in the ZIP tool stays in the browser although its page is gone (it was on the same site).
  // Offered while there is nothing here yet.
  const isEmpty = s => !(s.memo.trim() || s.table.trim() || s.kept.length || s.pasted.length || (s.edited && s.edited.length));
  let oldWork = null;
  function findOldWork() {
    try {
      const old = normalize(JSON.parse(recall(OLD_APP + ".state")));
      if (!isEmpty(old)) oldWork = old;
    } catch (err) { /* nothing there, or not readable */ }
  }

  // Small choices of this browser that are not part of the work (which tab, is the help open).
  function remember(key, value) { try { localStorage.setItem(key, value); } catch (err) { /* storage may be blocked */ } }
  function recall(key) { try { return localStorage.getItem(key); } catch (err) { return null; } }

  // ---------------------------------------------------------------- undo

  const snapshot = () => JSON.stringify(Object.assign({}, state, { copied: undefined }));
  let history = [], historyAt = -1, commitTimer = 0;

  function commit() {
    clearTimeout(commitTimer);
    const snap = snapshot();
    if (history[historyAt] === snap) return;
    history = history.slice(0, historyAt + 1);
    history.push(snap);
    if (history.length > MAX_UNDO + 1) history.shift();
    historyAt = history.length - 1;
    syncUndo();
  }
  // Typing becomes one step once it pauses (or on change, when the field is left).
  function scheduleCommit() {
    clearTimeout(commitTimer);
    commitTimer = setTimeout(commit, 700);
  }
  function syncUndo() {
    $("#undo").disabled = historyAt <= 0;
    $("#redo").disabled = historyAt >= history.length - 1;
  }
  function travel(d) {
    commit();
    const at = historyAt + d;
    if (at < 0 || at >= history.length) return;
    historyAt = at;
    state = normalize(Object.assign(JSON.parse(history[at]), { copied: state.copied }));
    syncInputs();
    update({ noCommit: true });
    syncUndo();
    status(d < 0 ? t("元に戻しました。") : t("やり直しました。"));
  }

  // ---------------------------------------------------------------- small parts

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // The user's own words (names, labels, their text): not for the dictionaries, even where one of them happens to
  // be a word of this page (i18n.v1.js leaves translate="no" alone), nor for the browser's translation.
  function own(e) {
    e.translate = false;
    return e;
  }

  function button(label, extra) {
    const b = el("button", "small" + (extra && extra.danger ? " danger" : ""), label);
    b.type = "button";
    if (extra && extra.disabled) b.disabled = true;
    if (extra && extra.aria) b.setAttribute("aria-label", extra.aria);
    return b;
  }

  const listText = (names, max) => names.slice(0, max).join(t("、")) + (names.length > max ? t(" ほか {n} 件", { n: names.length - max }) : "");
  const secretOf = c => c.secret == null ? state.opts.secret : c.secret;
  const hideOf = c => c.hideStatus == null ? state.opts.hideStatus : c.hideStatus;

  // ---------------------------------------------------------------- copying

  const textOf = c => N.text(c, state.opts);
  const isCopied = c => state.copied.includes(N.mark(textOf(c)));

  // The next piece after this one that has not been copied, going round to the top. -1 when none is left.
  function nextAfter(i) {
    for (let d = 1; d < chars.length; d++) {
      const j = (i + d) % chars.length;
      if (!isCopied(chars[j])) return j;
    }
    return -1;
  }

  // navigator.clipboard is refused on some pages (file://, embedded browsers): then select and copy the old way.
  async function writeClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (err) { /* try the other way */ }
    const before = document.activeElement;
    const box = el("textarea");
    box.value = text;
    box.readOnly = true;
    box.style.cssText = "position: fixed; top: 0; left: -9999px;";
    document.body.append(box);
    box.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (err) { /* not allowed either */ }
    box.remove();
    if (before && before.focus) before.focus({ preventScroll: true });
    return ok;
  }

  async function copyPiece(i) {
    const c = chars[i];
    if (!c) return;
    const text = textOf(c), name = nameOf(c);
    if (!(await writeClipboard(text))) {
      selected = i;
      renderPieces();
      $("#jsonRow").open = true;
      $("#jsonText").focus();
      $("#jsonText").select();
      status(t("コピーできませんでした。「コピーされるデータ」の欄を選んであるので、{copy} でコピーしてください。", { copy: PASTE_KEY.replace("V", "C") }), true);
      return;
    }
    const mark = N.mark(text);
    state.copied = state.copied.filter(m => m !== mark).concat(mark).slice(-MAX_MARKS);
    const next = nextAfter(i);
    selected = next < 0 ? i : next;
    renderPieces();
    scheduleSave();
    status(next < 0
      ? t("「{name}」をコピーしました。ココフォリアの盤面をクリックして {key} で貼ってください。これで全部です。", { name, key: PASTE_KEY })
      : t("「{name}」をコピーしました。ココフォリアの盤面をクリックして {key} で貼ってください。戻ってきたら、次は「{next}」です。", { name, key: PASTE_KEY, next: nameOf(chars[next]) }));
  }

  function renderCopyBar() {
    const btn = $("#copyPiece"), c = chars[selected];
    btn.disabled = !c;
    btn.textContent = !c ? t("駒をコピー") : isCopied(c) ? t("「{name}」をもう一度コピー", { name: nameOf(c) }) : t("「{name}」をコピー", { name: nameOf(c) });
    btn.title = c ? nameOf(c) : "";
    const done = chars.filter(isCopied).length;
    $("#copyCount").innerHTML = chars.length ? t("<b>{done}</b> / {all} 体コピーしました", { done, all: chars.length }) : "";
    $("#copyReset").hidden = !done;
  }

  // ---------------------------------------------------------------- what was read: columns, labels, warnings

  function renderColumns() {
    const box = $("#columns");
    box.textContent = "";
    $("#columnsRow").hidden = !parsed.columns.length || !!state.edited;
    for (const col of parsed.columns) {
      if (!col.header) continue;
      const item = el("label", "col" + (col.kind === "ignore" ? " off" : ""));
      item.append(own(el("span", "", col.header)));
      const sel = el("select");
      for (const k of P.KINDS) sel.append(new Option(t(k.label), k.id));
      sel.value = col.kind;
      sel.setAttribute("aria-label", t("列「{name}」の使い方", { name: col.header }));
      sel.addEventListener("change", () => {
        if (sel.value === col.auto) delete state.columns[col.header]; else state.columns[col.header] = sel.value;
        update();
      });
      item.append(sel);
      box.append(item);
    }
  }

  const choosable = () => state.mode === "memo" && !state.edited ? (parsed.labels || []).filter(l => l.auto !== "initiative") : [];

  function kindSelect(l) {
    const sel = el("select");
    for (const [id, text] of LABEL_KINDS) sel.append(new Option(text, id));
    sel.value = l.kind;
    sel.setAttribute("aria-label", t("「{name}」の使い方", { name: l.label }));
    sel.addEventListener("change", () => {
      if (sel.value === l.auto) delete state.labels[l.key]; else state.labels[l.key] = sel.value;
      update();
    });
    return sel;
  }

  // What each label of the memo was read as. Changed ones and unknown ones (警戒値, IDA) first.
  function renderLabels() {
    const list = choosable();
    $("#labelsRow").hidden = !list.length;
    $("#labelsCount").textContent = list.length;
    const box = $("#labels");
    box.textContent = "";
    const rank = l => (l.kind !== l.auto ? 0 : l.known ? 2 : 1);
    for (const l of list.slice().sort((a, b) => rank(a) - rank(b))) {
      const item = el("label", "col" + (l.kind === "ignore" ? " off" : "") + (l.known ? "" : " unknown"));
      const name = own(el("span", "", P.key(l.written) === P.key(l.label) ? l.label : t("{written}（{label}）", { written: l.written, label: l.label })));
      if (!l.known) name.title = t("よく使う技能・能力値の一覧にない名前です。合っているか確かめてください");
      item.append(name, kindSelect(l));
      box.append(item);
    }
  }

  function fillNotice(box, list) {
    box.hidden = !list.length;
    box.textContent = "";
    for (const w of list) box.append(el("div", "", w));
  }

  function renderWarnings() {
    const list = state.edited ? [] : parsed.warnings.slice(0, 8);
    if (!state.edited && parsed.warnings.length > 8) list.push(t("ほかに {n} 件あります。", { n: parsed.warnings.length - 8 }));
    fillNotice($("#warnings"), list);
  }

  // About the pieces themselves, whatever they were made from.
  function renderNotices() {
    const list = [];
    const names = new Map();
    for (const c of chars) if (c.name) names.set(c.name, (names.get(c.name) || 0) + 1);
    const same = [...names].filter(([, n]) => n > 1).map(([name]) => name);
    if (same.length) list.push(t("同じ名前の駒があります。発言するキャラクターを選ぶときや、チャットに出る名前だけでは、見分けがつきません: {list}", { list: listText(same, 6) }));
    const many = chars.filter(c => c.status.length > BOARD_STATUSES).map(nameOf);
    if (many.length) list.push(t("ステータスが {max} 個より多い駒があります。ココフォリアの盤面の一覧に出るのは {max} 個までです: {list}", { max: BOARD_STATUSES, list: listText(many, 6) }));
    fillNotice($("#notices"), list);
  }

  // ---------------------------------------------------------------- the list of pieces

  function originOf(c) {
    if (c.line === KEPT) return t("確定");
    if (c.line === PASTED) return t("取り込み");
    return c.line ? t("{n} 行目", { n: c.line }) : t("手で追加");
  }

  function choose(i) {
    if (i < 0 || i >= chars.length) return;
    selected = i;
    renderPieces();
  }

  function renderList() {
    const body = $("#chars"), box = $("#listBox");
    // The rows are built again, so keep the place in the list and give the focus back afterwards.
    const top = box.scrollTop;
    const focused = body.contains(document.activeElement) ? (document.activeElement.tagName === "BUTTON" ? "button" : "row") : "";
    body.textContent = "";
    if (!chars.length) {
      const tr = el("tr"), td = el("td", "empty-list", state.mode === "table" ? t("表を貼ると、ここに 1 体ずつ並びます") : t("NPC のデータを貼ると、ここに 1 体ずつ並びます"));
      td.colSpan = 5;
      tr.append(td);
      body.append(tr);
    }
    let current = null;
    chars.forEach((c, i) => {
      const tr = el("tr"), here = i === selected, done = isCopied(c);
      tr.setAttribute("aria-selected", String(here));
      tr.tabIndex = here ? 0 : -1; // one stop for Tab; the arrow keys move between the rows
      const copy = el("td", "copy");
      const btn = button(done ? t("✓ コピー済み") : t("コピー"), { aria: done ? t("「{name}」をもう一度コピー", { name: nameOf(c) }) : t("「{name}」をコピー", { name: nameOf(c) }) });
      btn.classList.toggle("done", done);
      btn.tabIndex = here ? 0 : -1;
      btn.addEventListener("click", ev => { ev.stopPropagation(); copyPiece(i); });
      copy.append(btn);
      const title = own(el("td", "title", c.name || t("（名前なし）")));
      if (!c.name) title.append(el("span", "badge", t("名前なし")));
      const stat = own(el("td", "stat", c.status.map(s => `${s.label} ${s.value}${s.max && s.max !== s.value ? "/" + s.max : ""}`).join("　")));
      const lines = [c.commands, state.opts.commonCommands].join("\n").split("\n").filter(s => s.trim()).length;
      tr.append(copy, title, stat, el("td", "num", lines ? t("{n} 行", { n: lines }) : "—"), el("td", "from", originOf(c)));
      tr.addEventListener("click", () => choose(i));
      tr.addEventListener("keydown", ev => {
        const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: chars.length - 1 }[ev.key];
        if (to === undefined || ev.target !== tr) return;
        ev.preventDefault();
        choose(to);
      });
      body.append(tr);
      if (here) current = tr;
    });
    box.scrollTop = top;
    if (current) {
      const head = box.querySelector("thead").offsetHeight;
      if (current.offsetTop - head < box.scrollTop) box.scrollTop = current.offsetTop - head;
      else if (current.offsetTop + current.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = current.offsetTop + current.offsetHeight - box.clientHeight;
      if (focused) (focused === "button" ? current.querySelector("button") : current).focus({ preventScroll: true });
    }
    $("#count").textContent = chars.length;
    $("#editedNote").hidden = !state.edited;
    // While the list is frozen by a hand edit, typing in the box would change nothing on the list.
    for (const field of [$("#memo"), $("#table")]) field.readOnly = !!state.edited;
    $("#inputLocked").hidden = !state.edited;
    $("#oldWork").hidden = !oldWork || !isEmpty(state);
    $("#confirmChars").disabled = !(state.edited || parsed.chars.length || state.pasted.length);
    $("#pasteInfo").textContent = state.pasted.length ? t("取り込んだ駒 {n} 体", { n: state.pasted.length }) : "";
    // While the list is frozen, pasted characters are removed one by one.
    $("#pasteClear").hidden = !state.pasted.length || !!state.edited;
  }

  // ---------------------------------------------------------------- the chosen piece

  // Drawn from the very data that is copied, so nothing is pasted that is not on the sheet.
  function renderSheet() {
    const c = chars[selected], box = $("#sheet");
    box.textContent = "";
    if (!c) return;
    const d = N.data(c, state.opts);
    const who = el("div", "who");
    who.append(own(el("b", "name", d.name || t("（名前なし）"))));
    const init = el("span", "", t("イニシアチブ") + " ");
    init.append(el("b", "", String(d.initiative)));
    who.append(init);
    if (d.width) { const size = el("span", "", t("駒サイズ") + " "); size.append(el("b", "", String(d.width))); who.append(size); }
    box.append(who);
    const row = (label, value, cls) => {
      const v = own(el("div", "v" + (cls ? " " + cls : "")));
      v.append(...[].concat(value));
      box.append(el("div", "k", label), v);
    };
    const pill = (label, value, rest) => {
      const p = el("span", "pill", label ? label + " " : "");
      p.append(el("b", "", value), rest || "");
      return p;
    };
    if (d.status) row(t("ステータス"), d.status.map(s => pill(s.label, String(s.value), s.max ? "/" + s.max : "")), "pills");
    if (d.params) row(t("パラメータ"), d.params.map(p => pill(p.label, p.value)), "pills");
    if (d.commands) row(t("チャットパレット"), el("pre", "palette", d.commands));
    if (d.memo) row(t("メモ"), [d.memo, el("div", "hint", t("駒にマウスを合わせると、PL にも見えます"))], "lines");
    if (d.faces) row(t("差分"), [...d.faces.map(f => pill("", f.label)), el("div", "hint", t("画像は、貼ったあとにココフォリアで選びます"))], "pills");
    if (d.externalUrl) row(t("参照 URL"), d.externalUrl);
    if (d.color) { const s = el("span", "swatch"); s.style.background = d.color; row(t("発言の色"), [s, d.color]); }
    const flags = [];
    if (d.secret) flags.push(t("ステータスを非公開にする"));
    if (d.hideStatus) flags.push(t("盤面キャラクター一覧に表示しない"));
    if (d.invisible) flags.push(t("発言時キャラクターを表示しない"));
    if (flags.length) row(t("表示の設定"), flags.join("\n"), "lines");
    $("#jsonText").value = textOf(c);
  }

  // The chosen piece's lines in the memo and what was read from each.
  function renderSource() {
    const c = state.mode === "memo" && !state.edited ? parsed.chars[selected - state.kept.length] : null;
    $("#sourceRow").hidden = !c;
    const box = $("#sourceRows");
    box.textContent = "";
    if (!c) return;
    const labels = new Map(choosable().map(l => [l.key, l]));
    for (const src of c.source) {
      const line = own(el("div", "src " + src.state));
      line.append(el("span", "ln", String(src.line)), el("span", "tx", src.text));
      const read = el("span", "rd");
      src.read.forEach((r, i) => {
        const l = labels.get(src.keys[i]);
        if (r.startsWith("⚠")) read.append(el("span", "chip miss", r.replace(/^⚠/, t("読めず: "))));
        else if (!l) read.append(el("span", "chip", r));
        else {
          // Press what was read to choose again what it is: the pull-down takes the chip's place.
          const chip = el("button", "chip", r);
          chip.type = "button";
          chip.title = t("押すと、技能・ステータス・パラメータ・使わない から選び直せます");
          chip.addEventListener("click", () => {
            const sel = kindSelect(l);
            chip.replaceWith(sel);
            sel.focus();
            try { sel.showPicker(); } catch (err) { /* the user opens it */ }
            sel.addEventListener("blur", () => { if (sel.isConnected) sel.replaceWith(chip); });
          });
          read.append(chip);
        }
      });
      if (!src.read.length) read.append(el("span", "chip none", SOURCE_STATE[src.state] || t("使わない")));
      line.append(read);
      box.append(line);
    }
  }

  // ---------------------------------------------------------------- hand edits

  // Freeze the list the first time something is edited by hand.
  function ensureEdited() {
    if (!state.edited) state.edited = chars.map(cleanChar);
    chars = state.edited;
  }

  // typing: keep the editor as it is, so the caret stays where the user is typing.
  function editChar(fn, typing) {
    ensureEdited();
    fn(state.edited[selected], state.edited);
    update({ keepEditor: !!typing, typing: !!typing });
  }

  function field(labelText, input) {
    const l = el("label", "", labelText);
    l.append(input);
    return l;
  }

  function textInput(value, onInput, opts) {
    const o = opts || {};
    const i = el(o.area ? "textarea" : "input");
    if (!o.area) i.type = o.type || "text";
    i.value = value;
    if (o.placeholder) i.placeholder = o.placeholder;
    if (o.aria) i.setAttribute("aria-label", o.aria);
    if (o.step) i.step = o.step;
    // Number fields change on commit, so a half-typed "1" of "12" does not move things around.
    i.addEventListener(o.type === "number" ? "change" : "input", () => onInput(i.value));
    return i;
  }

  function renderEditor() {
    const body = $("#editorBody"), c = chars[selected];
    body.textContent = "";
    if (!c) return;
    const num = v => { const n = P.number(v); return n == null ? 0 : n; };

    const grid = el("div", "grid");
    grid.append(
      field(t("名前"), textInput(c.name, v => editChar(x => { x.name = v; }, true))),
      field(t("イニシアチブ"), textInput(c.initiative, v => editChar(x => { x.initiative = num(v); }), { type: "number", step: "any" })),
      field(t("駒サイズ（空なら全体の設定）"), textInput(c.size == null ? "" : c.size, v => editChar(x => { x.size = sizeFrom(v); }), { type: "number", placeholder: str(state.opts.size) })),
      field(t("参照 URL"), textInput(c.externalUrl, v => editChar(x => { x.externalUrl = v; }, true), { placeholder: t("キャラクターシートなど") })),
      field(t("発言の色"), textInput(c.color, v => editChar(x => { x.color = v; }, true), { type: "color" })),
    );
    body.append(grid);

    // The handlers reach the rows through the frozen copy (x), which the first edit creates.
    const rows = (title, key, cols, make, addLabel, blank) => {
      const block = el("div", "ed-block");
      block.append(el("h3", "", title));
      c[key].forEach((item, i) => {
        const row = el("div", "kv " + cols);
        row.append(...make(item, i));
        const up = button("↑", { disabled: i === 0, aria: t("{title}の {n} 行目を上へ", { title, n: i + 1 }) });
        up.addEventListener("click", () => editChar(x => { [x[key][i - 1], x[key][i]] = [x[key][i], x[key][i - 1]]; }));
        const rm = button(t("削除"), { danger: true, aria: t("{title}の {n} 行目を削除", { title, n: i + 1 }) });
        rm.addEventListener("click", () => editChar(x => { x[key].splice(i, 1); }));
        row.append(up, rm);
        block.append(row);
      });
      const add = button(addLabel);
      add.addEventListener("click", () => editChar(x => { x[key].push(blank()); }));
      block.append(add);
      return block;
    };
    const two = el("div", "two-col");
    two.append(
      rows(t("ステータス"), "status", "three", (s, i) => [
        textInput(s.label, v => editChar(x => { x.status[i].label = v; }, true), { placeholder: t("ラベル（HP）"), aria: t("ステータスのラベル") }),
        textInput(s.value, v => editChar(x => { x.status[i].value = num(v); }), { type: "number", step: "any", aria: t("{label}の値", { label: s.label }) }),
        textInput(s.max, v => editChar(x => { x.status[i].max = num(v); }), { type: "number", step: "any", aria: t("{label}の最大値", { label: s.label }) }),
      ], t("＋ ステータスを追加"), () => ({ label: "", value: 0, max: 0 })),
      rows(t("パラメータ"), "params", "two", (q, i) => [
        textInput(q.label, v => editChar(x => { x.params[i].label = v; }, true), { placeholder: t("ラベル（DEX）"), aria: t("パラメータのラベル") }),
        textInput(q.value, v => editChar(x => { x.params[i].value = v; }, true), { placeholder: t("値"), aria: t("{label}の値", { label: q.label }) }),
      ], t("＋ パラメータを追加"), () => ({ label: "", value: "" })));
    body.append(two);

    const texts = el("div", "two-col");
    texts.append(
      field(t("チャットパレット（1 行に 1 つ）"), textInput(c.commands, v => editChar(x => { x.commands = v; }, true), { area: true })),
      field(t("キャラクターメモ"), textInput(c.memo, v => editChar(x => { x.memo = v; }, true), { area: true })),
      field(t("差分の名前（1 行に 1 つ）"), textInput(c.faces.join("\n"), v => editChar(x => { x.faces = v.split("\n"); }, true), { area: true, placeholder: t("通常\n怒り") })),
    );
    const flags = el("div", "ed-block");
    flags.append(el("h3", "", t("表示の設定")));
    for (const [k, text] of [["secret", t("ステータスを非公開にする")], ["hideStatus", t("盤面キャラクター一覧に表示しない")], ["invisible", t("発言時キャラクターを表示しない")]]) {
      const l = el("label", "check"), b = el("input");
      b.type = "checkbox";
      b.checked = k === "secret" ? secretOf(c) : k === "hideStatus" ? hideOf(c) : c[k];
      b.addEventListener("change", () => editChar(x => { x[k] = b.checked; }));
      l.append(b, " " + text);
      flags.append(l);
    }
    texts.append(flags);
    body.append(texts);
  }

  // The name for one more of the same: 黒い影A -> 黒い影B, ゾンビ2 -> ゾンビ3, アリス -> アリス2 (the first one not in use).
  function nextName(name) {
    const used = new Set(chars.map(c => c.name));
    const m = /^(.*[^A-Za-z])([A-Y])$/.exec(name) || /^(.*?)(\d+)$/.exec(name);
    const letter = m && /[A-Y]/.test(m[2]);
    if (letter) {
      for (let code = m[2].charCodeAt(0) + 1; code <= 90; code++) if (!used.has(m[1] + String.fromCharCode(code))) return m[1] + String.fromCharCode(code);
    }
    const digits = m && !letter;
    for (let n = digits ? parseInt(m[2], 10) + 1 : 2; ; n++) {
      const next = digits ? m[1] + n : P.numbered(name, String(n));
      if (!used.has(next)) return next;
    }
  }

  function wirePieces() {
    const move = d => editChar((x, list) => {
      const j = selected + d;
      if (j < 0 || j >= list.length) return;
      [list[selected], list[j]] = [list[j], list[selected]];
      selected = j;
    });
    $("#edUp").addEventListener("click", () => move(-1));
    $("#edDown").addEventListener("click", () => move(1));
    $("#edCopy").addEventListener("click", () => editChar((x, list) => {
      list.splice(selected + 1, 0, cleanChar(Object.assign(JSON.parse(JSON.stringify(x)), { line: "", name: x.name && nextName(x.name) })));
      selected += 1;
    }));
    $("#edDelete").addEventListener("click", () => {
      const name = nameOf(chars[selected]);
      editChar((x, list) => {
        list.splice(selected, 1);
        if (selected >= list.length) selected = list.length - 1;
      });
      status(t("「{name}」を一覧から削除しました。「戻す」で元に戻せます。", { name }));
    });
    $("#addChar").addEventListener("click", () => {
      ensureEdited();
      state.edited.push(cleanChar({ name: t("新しい駒"), status: [{ label: "HP", value: 0, max: 0 }] }));
      selected = state.edited.length - 1;
      $("#editor").open = true;
      update();
      $("#editor").scrollIntoView({ block: "nearest", behavior: "smooth" });
      $("#editorBody input").select();
    });
    $("#rebuild").addEventListener("click", () => {
      if (!confirm(state.kept.length
        ? t("最後に確定したあとの手直しを捨てて、入力から一覧を作り直しますか？（確定した駒はそのままです）")
        : t("手直しした内容を捨てて、入力から一覧を作り直しますか？"))) return;
      state.edited = null;
      update();
      status(t("入力から作り直しました。"));
    });
    $("#editor").open = recall(EDITOR_KEY) === "open";
    $("#editor").addEventListener("toggle", () => remember(EDITOR_KEY, $("#editor").open ? "open" : "closed"));
  }

  // 確定: what the list shows now (hand edits too) is kept, and the input box is emptied for the
  // next NPC. Undo brings the text back.
  function confirmCurrent() {
    if (!chars.length) return;
    const before = state.kept.length;
    state.kept = chars.map(c => cleanChar(Object.assign({}, c, { line: KEPT })));
    state.edited = null;
    state.pasted = [];
    if (state.mode === "table") state.table = ""; else state.memo = "";
    syncInputs();
    update();
    const added = state.kept.length - before;
    status(added > 0 ? t("確定しました（{n} 体を足して、確定 {total} 体）。入力欄を空にしたので、次の NPC を入れられます。", { n: added, total: state.kept.length })
      : t("確定しました（確定 {total} 体）。入力欄を空にしたので、次の NPC を入れられます。", { total: state.kept.length }));
    $(state.mode === "table" ? "#table" : "#memo").focus();
  }

  // ---------------------------------------------------------------- update loop

  function syncInputs() {
    $("#table").value = state.table;
    $("#memo").value = state.memo;
    for (const r of $$('input[name="mode"]')) r.checked = r.value === state.mode;
    for (const e of $$("[data-mode]")) e.hidden = e.dataset.mode !== state.mode;
    $("#optRoll").value = state.opts.roll;
    $("#optSuffix").value = state.opts.suffix;
    $("#optSecretRoll").checked = state.opts.secretRoll;
    $("#optProse").checked = state.opts.proseToMemo;
    $("#optSecret").checked = state.opts.secret;
    $("#optHide").checked = state.opts.hideStatus;
    $("#optSize").value = str(state.opts.size);
    $("#optCommon").value = state.opts.commonCommands;
  }

  // Everything that depends on which piece is chosen or copied.
  function renderPieces(o) {
    renderList();
    renderCopyBar();
    $("#pieceCard").hidden = !chars[selected];
    $("#edUp").disabled = selected <= 0;
    $("#edDown").disabled = selected >= chars.length - 1;
    renderSheet();
    renderSource();
    if (!(o && o.keepEditor)) renderEditor();
  }

  // at: where the caret is in the memo. The piece being written is the one shown.
  function chooseAt(at) {
    if (state.mode !== "memo" || state.edited) return;
    const line = state.memo.slice(0, at).split("\n").length;
    let found = null;
    for (const c of parsed.chars) if (c.line <= line && (!found || c.line > found.line)) found = c;
    const now = parsed.chars[selected - state.kept.length];
    if (!found || (now && now.line === found.line)) return; // already one of the copies made from that line
    selected = state.kept.length + parsed.chars.indexOf(found);
  }

  function update(o) {
    parsed = state.mode === "table" ? P.parse(state.table, state.columns) : P.parseMemo(state.memo, Object.assign({}, state.opts, { labels: state.labels }));
    chars = state.edited || state.kept.concat(parsed.chars, state.pasted).map(cleanChar);
    if (o && o.at != null) chooseAt(o.at);
    selected = Math.min(Math.max(selected, 0), chars.length - 1); // -1 only while there is no piece
    renderColumns();
    renderLabels();
    renderWarnings();
    renderNotices();
    renderPieces(o);
    scheduleSave();
    if (o && o.noCommit) return;
    if (o && o.typing) scheduleCommit(); else commit();
  }

  // ---------------------------------------------------------------- pasted pieces

  function pasteStatus(message, isError) {
    const box = $("#pasteStatus");
    box.textContent = message;
    box.classList.toggle("error", !!isError);
  }

  function addPasted() {
    const box = $("#pasteJson");
    const list = P.parsePieces(box.value);
    if (!list.length) {
      pasteStatus(box.value.trim() ? t("駒のデータが見つかりませんでした。キャラクター作成サイトの「ココフォリア出力（コマ出力）」でコピーしたものを、そのまま貼ってください。") : t("コピーしたものを上の欄に貼ってください。"), true);
      return;
    }
    const add = list.map(cleanChar);
    state.pasted.push(...add);
    if (state.edited) state.edited.push(...add.map(cleanChar));
    box.value = "";
    selected = state.edited ? state.edited.length - add.length : state.kept.length + parsed.chars.length + state.pasted.length - add.length;
    update();
    pasteStatus(t("{n} 体を取り込みました。", { n: list.length }));
  }

  // ---------------------------------------------------------------- project files

  function download(blob, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
  function stamp() {
    const d = new Date(), p = n => String(n).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  }

  function saveProject() {
    const data = { app: APP, version: 1, state: Object.assign({}, state, { copied: undefined }) };
    download(new Blob([JSON.stringify(data, null, 1)], { type: "application/json" }), `npc-${stamp()}.npc-piece.json`);
    status(t("プロジェクトを保存しました。"));
  }

  function openProject(text) {
    let data = null;
    try { data = JSON.parse(text); } catch (err) { status(t("プロジェクトファイルを読めませんでした。"), true); return; }
    if (!data || (data.app !== APP && data.app !== OLD_APP)) { status(t("このツールのプロジェクトファイルではありません。"), true); return; }
    state = normalize(Object.assign({}, data.state, { copied: [] }));
    selected = 0;
    syncInputs();
    update();
    saveNow();
    status(data.app === OLD_APP ? t("キャラクター一括メーカーのプロジェクトを開きました（画像は入りません）。") : t("プロジェクトを開きました。"));
  }

  // ---------------------------------------------------------------- wiring

  function switchTab(name) {
    for (const btn of $$("[data-tab]")) {
      const here = btn.dataset.tab === name;
      btn.setAttribute("aria-selected", String(here));
      btn.tabIndex = here ? 0 : -1;
    }
    for (const panel of $$("[data-tab-panel]")) panel.hidden = panel.dataset.tabPanel !== name;
    remember(TAB_KEY, name);
  }

  function wireTabs() {
    for (const btn of $$("[data-tab]")) btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    // Arrow keys / Home / End move between the tabs, as in the WAI-ARIA tabs pattern.
    $(".tabbar").addEventListener("keydown", ev => {
      const tabs = $$("[data-tab]"), i = tabs.indexOf(document.activeElement);
      const next = i < 0 ? undefined : { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[ev.key];
      if (next === undefined) return;
      ev.preventDefault();
      const tab = tabs[(next + tabs.length) % tabs.length];
      switchTab(tab.dataset.tab);
      tab.focus();
    });
    const saved = recall(TAB_KEY);
    switchTab(saved && $(`[data-tab="${saved}"]`) ? saved : "npc");
  }

  function wireMemo() {
    const memo = $("#memo");
    let pastedAt = null, spacing = false;
    memo.addEventListener("paste", ev => {
      pastedAt = memo.selectionStart;
      if (memo.readOnly || !ev.clipboardData) return;
      const before = memo.value.slice(0, pastedAt), after = memo.value.slice(memo.selectionEnd);
      const { front, back } = P.gaps(before, ev.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n"), after);
      if (!front && !back) { sayHowToPaste(); return; }
      // Right next to another NPC: a blank line comes between them. Only the line breaks are put in here, and the browser
      // pastes at the caret as always. They go in as if typed, or its own undo (Ctrl+Z in the box) would end here.
      const spaced = before + front + back + after;
      spacing = true;
      try { document.execCommand("insertText", false, front + back); } catch (err) { /* not allowed */ }
      if (memo.value !== spaced) memo.value = spaced;
      spacing = false;
      pastedAt += front.length;
      memo.setSelectionRange(pastedAt, pastedAt);
      status(t("別の NPC として読めるように、間に空行を入れました。同じ NPC の続きだったときは、その空行を消してください。"));
    });
    memo.addEventListener("input", ev => {
      if (spacing) return;
      state.memo = memo.value;
      let at = memo.selectionStart;
      if (ev.inputType === "insertFromPaste" && pastedAt != null) {
        // Several NPCs pasted at once: show the first of them, where copying starts.
        const rest = memo.value.slice(pastedAt);
        at = pastedAt + rest.length - rest.trimStart().length;
      }
      pastedAt = null;
      update({ typing: true, at });
    });
    // Moving the caret to another NPC shows that one.
    const follow = () => {
      const before = selected;
      chooseAt(memo.selectionStart);
      if (selected !== before) renderPieces();
    };
    memo.addEventListener("click", follow);
    memo.addEventListener("keyup", ev => { if (/^(?:Arrow|Page|Home|End)/.test(ev.key)) follow(); });
  }

  function init() {
    loadSaved();
    findOldWork();
    // Examples in the boxes: they have line breaks and tabs, which an attribute cannot carry to i18n.v1.js. Filled in after
    // it has gone over the page, or it would look up the translated examples again.
    document.addEventListener("DOMContentLoaded", () => {
      $("#memo").placeholder = t("シナリオの NPC のデータを、ここに貼ってください。\n自分で打つときは、こう書きます。\n\n黒い影 ×3\nHP 20  DEX 16  装甲 2\nかぎ爪 70 1d6+1d4 / 回避 40\nメモ: 路地裏に出る\n\n（空行で区切って、次の NPC）");
      $("#table").placeholder = t("名前\tHP\tMP\tDEX\tチャットパレット\n古書店の店主\t12\t13\t8\tCCB<=60 【目星】\n館の番犬\t9\t7\t14\tCCB<=55 【噛みつく】");
      $("#optCommon").placeholder = t("1d100 【ダイス】\n:HP-1");
    });
    sayHowToPaste();
    syncInputs();
    wireTabs();
    wireMemo();
    wirePieces();

    $("#copyPiece").addEventListener("click", () => copyPiece(selected));
    $("#copyReset").addEventListener("click", () => {
      state.copied = [];
      selected = 0;
      renderPieces();
      scheduleSave();
      status(t("✓ を消しました。最初の駒から、もう一度コピーできます。"));
    });

    $("#table").addEventListener("input", ev => { state.table = ev.target.value; update({ typing: true }); });
    // A tab typed in the box moves to the next cell instead of leaving the box.
    $("#table").addEventListener("keydown", ev => {
      if (ev.key !== "Tab" || ev.shiftKey || ev.ctrlKey || ev.altKey || ev.metaKey || ev.isComposing || ev.target.readOnly) return;
      ev.preventDefault();
      const box = ev.target;
      box.setRangeText("\t", box.selectionStart, box.selectionEnd, "end");
      state.table = box.value;
      update({ typing: true });
    });
    for (const r of $$('input[name="mode"]')) {
      r.addEventListener("change", () => {
        if (!r.checked) return;
        if (state.edited && !confirm(t("手直しした内容を捨てて、入力から一覧を作り直します。よろしいですか？"))) { syncInputs(); return; }
        state.mode = r.value;
        state.edited = null;
        selected = state.kept.length;
        syncInputs();
        update();
      });
    }

    $("#optSize").addEventListener("change", ev => {
      state.opts.size = sizeFrom(ev.target.value);
      ev.target.value = str(state.opts.size);
      update();
    });
    $("#optCommon").addEventListener("input", ev => { state.opts.commonCommands = ev.target.value; update({ typing: true, keepEditor: true }); });
    $("#commonAdd").addEventListener("click", () => {
      const line = $("#commonLine").value, now = state.opts.commonCommands;
      if (now.split("\n").some(s => s.trim() === line)) { status(t("「{line}」は、もう共通のチャットパレットに入っています。", { line })); return; }
      state.opts.commonCommands = now.trim() ? now.replace(/\n*$/, "\n") + line : line;
      $("#optCommon").value = state.opts.commonCommands;
      update();
      status(t("共通のチャットパレットに「{line}」を足しました。", { line }));
    });
    for (const [id, key] of [["#optRoll", "roll"], ["#optSuffix", "suffix"]]) $(id).addEventListener("change", ev => { state.opts[key] = ev.target.value; update(); });
    for (const [id, key] of [["#optSecret", "secret"], ["#optHide", "hideStatus"], ["#optSecretRoll", "secretRoll"], ["#optProse", "proseToMemo"]]) {
      $(id).addEventListener("change", ev => { state.opts[key] = ev.target.checked; update(); });
    }

    $("#pasteAdd").addEventListener("click", addPasted);
    $("#pasteClear").addEventListener("click", () => {
      if (!confirm(t("取り込んだ駒 {n} 体を一覧から消しますか？", { n: state.pasted.length }))) return;
      state.pasted = [];
      update();
      pasteStatus(t("取り込んだ駒を消しました。"));
    });
    $("#confirmChars").addEventListener("click", confirmCurrent);
    // The help can be closed; remembered per browser, for both ways to enter. On a narrow screen the pieces
    // come after it, so there it starts closed.
    let helpOpen = (recall(HELP_KEY) || (matchMedia("(max-width: 860px)").matches ? "closed" : "open")) === "open";
    for (const d of $$("details.help")) {
      d.open = helpOpen;
      d.addEventListener("toggle", () => {
        if (d.open === helpOpen) return; // opened or closed by the page, not by the user
        helpOpen = d.open;
        for (const other of $$("details.help")) other.open = helpOpen;
        remember(HELP_KEY, helpOpen ? "open" : "closed");
      });
    }
    $("#fillSample").addEventListener("click", () => {
      const table = state.mode === "table";
      if ((table ? state.table : state.memo).trim() && !confirm(t("今の入力を例で置き換えますか？"))) return;
      if (state.edited && !confirm(t("手直しした内容も捨てて、例から作り直します。よろしいですか？"))) return;
      if (table) { state.table = SAMPLES.table; state.columns = {}; } else state.memo = SAMPLES.memo;
      state.edited = null;
      selected = state.kept.length;
      syncInputs();
      update();
    });

    $("#takeOldWork").addEventListener("click", () => {
      state = normalize(oldWork);
      selected = 0;
      syncInputs();
      update();
      status(t("キャラクター一括メーカーの内容を引き継ぎました（画像は入りません）。"));
    });

    $("#undo").addEventListener("click", () => travel(-1));
    $("#redo").addEventListener("click", () => travel(1));
    // Leaving a field makes what was typed one step.
    document.addEventListener("change", () => commit());
    document.addEventListener("keydown", ev => {
      if (!(ev.ctrlKey || ev.metaKey) || ev.altKey) return;
      const k = ev.key.toLowerCase();
      if (k !== "z" && k !== "y") return;
      // Text and number fields keep the browser's own undo.
      const box = ev.target;
      if (box && (box.tagName === "TEXTAREA" || (box.tagName === "INPUT" && !/^(checkbox|radio|color|button|file)$/.test(box.type)))) return;
      ev.preventDefault();
      travel(k === "y" || ev.shiftKey ? 1 : -1);
    });

    $("#saveProject").addEventListener("click", saveProject);
    $("#loadProject").addEventListener("click", () => $("#projectFile").click());
    $("#projectFile").addEventListener("change", ev => {
      const file = ev.target.files[0];
      ev.target.value = "";
      if (file) file.text().then(openProject);
    });
    $("#resetAll").addEventListener("click", () => {
      if (!confirm(t("いまの作業内容を消して、最初の状態に戻します。よろしいですか？"))) return;
      state = Object.assign(defaultState(), { labels: state.labels });
      syncInputs();
      update();
      status(t("最初の状態に戻しました。"));
    });

    update({ noCommit: true });
    commit();
    // Coming back to a list copied halfway: go on with the next piece.
    const next = chars.findIndex(c => !isCopied(c));
    if (next > 0) { selected = next; renderPieces(); }
  }

  init();
})();
