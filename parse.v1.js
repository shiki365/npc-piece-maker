/*!
 * parse.v1.js - NPC notes, a pasted table or pasted pieces -> characters (no UI)
 *
 *   NpcParse.parseMemo(text, opts)   NPC notes and NPC data copied from scenarios (further down)
 *   NpcParse.gaps(before, pasted, after)  the blank lines that keep a pasted NPC apart from its neighbours
 *   NpcParse.parse(text, overrides)  a table (TSV / CSV)
 *   NpcParse.parsePieces(text)       what character sheet sites copy for CCFOLIA (at the end)
 *
 * All give characters of one shape (null when the text does not say):
 *   { line, name, memo, initiative, externalUrl, commands, color, size, secret, invisible, hideStatus,
 *     status: [{ label, value, max }], params: [{ label, value }], faces: [<label>] }
 * faces are only the labels of the expressions: images cannot be pasted into CCFOLIA (see piece.v1.js).
 *
 * The table: the first row is the header. Each column gets a kind from its header (KINDS), a prefix
 * ("ステータス:HP", "パラメータ:DEX", "差分:笑顔"), or, for headers we do not know, from its cells:
 * a column with "10/12" cells or a usual status name (HP, MP, SAN) is a status, the rest are
 * parameters. The caller can override the kind per header.
 *   -> { columns: [{ index, header, label, kind, auto }], chars, warnings }   (label: without the prefix)
 */
(function (root) {
  "use strict";

  // Words looked for in pasted text (stay Japanese in every language): words.v1.js.
  const W = root.NpcWords;
  // Texts for the page are written in Japanese and go through I18n.t() when the page has it.
  const tr = (text, vars) => root.I18n ? root.I18n.t(text, vars)
    : text.replace(/\{(\w+)\}/g, (all, name) => (vars && name in vars ? String(vars[name]) : all));

  // Compare names loosely: full-width and half-width, upper and lower case, spaces.
  const key = s => String(s == null ? "" : s).normalize("NFKC").toLowerCase().replace(/\s+/g, "");

  const KINDS = [
    { id: "name", label: "名前", heads: W.heads.name || [] },
    { id: "memo", label: "メモ", heads: W.heads.memo || [] },
    { id: "initiative", label: "イニシアチブ", heads: W.heads.initiative || [] },
    { id: "status", label: "ステータス", heads: W.heads.status || [] },
    { id: "param", label: "パラメータ", heads: W.heads.param || [] },
    { id: "commands", label: "チャットパレット", heads: W.heads.commands || [] },
    { id: "face", label: "差分の名前", heads: W.heads.face || [] },
    { id: "externalUrl", label: "参照 URL", heads: W.heads.externalUrl || [] },
    { id: "color", label: "色", heads: W.heads.color || [] },
    { id: "size", label: "駒サイズ", heads: W.heads.size || [] },
    { id: "secret", label: "ステータスを非公開", heads: W.heads.secret || [] },
    { id: "invisible", label: "発言時に立ち絵を出さない", heads: W.heads.invisible || [] },
    { id: "hideStatus", label: "盤面の一覧に出さない", heads: W.heads.hideStatus || [] },
    { id: "ignore", label: "使わない", heads: W.heads.ignore || [] },
  ];
  const KIND_IDS = KINDS.map(k => k.id);
  const BY_HEAD = new Map();
  for (const k of KINDS) for (const h of k.heads) BY_HEAD.set(key(h), k.id);

  const PREFIX = [
    [/^(?:ステータス|status)\s*[:：]\s*/i, "status"],
    [/^(?:パラメータ|パラメーター|param|params)\s*[:：]\s*/i, "param"],
    [/^(?:差分|face)\s*[:：]\s*/i, "face"],
  ];
  const STATUS_HEADS = new Set(W.statusHeads.map(key));
  const FRACTION = /^\s*-?\d+(?:\.\d+)?\s*[\/／]\s*-?\d+(?:\.\d+)?\s*$/;
  const YES = new Set(W.yes.map(key));
  const NO = new Set(W.no.map(key));
  // "笑顔 怒り、泣き" -> the labels of the expressions
  const splitFaces = v => String(v).split(/[\s、,，・/／]+/).filter(Boolean);

  // Split delimited text into rows of cells. Cells may be quoted ("a ""b"" c", line breaks inside).
  function split(text, delimiter) {
    const s = String(text || "").replace(/\r\n?/g, "\n");
    const rows = [];
    let row = [], cell = "", i = 0, quoted = false, line = 0;
    // line: the row number as a spreadsheet counts it (a cell with line breaks is still one row)
    const endRow = () => { row.push(cell); rows.push({ line: ++line, cells: row }); row = []; cell = ""; };
    while (i < s.length) {
      const ch = s[i];
      if (quoted) {
        if (ch === '"') {
          if (s[i + 1] === '"') { cell += '"'; i += 2; continue; }
          quoted = false; i++; continue;
        }
        cell += ch; i++; continue;
      }
      if (ch === '"' && cell === "") { quoted = true; i++; continue; }
      if (ch === delimiter) { row.push(cell); cell = ""; i++; continue; }
      if (ch === "\n") { endRow(); i++; continue; }
      cell += ch; i++;
    }
    if (cell !== "" || row.length) endRow();
    return rows.filter(r => r.cells.some(c => c.trim() !== ""));
  }

  // Tabs when the header has one (pasted from a spreadsheet), commas otherwise.
  const delimiterOf = text => /\t/.test(String(text || "").split(/\r?\n/, 1)[0]) ? "\t" : ",";

  function number(v) {
    const n = parseFloat(String(v).normalize("NFKC").replace(/[,\s]/g, ""));
    return Number.isFinite(n) ? n : null;
  }

  function flag(v) {
    const k = key(v);
    if (YES.has(k)) return true;
    if (NO.has(k)) return false;
    return null;
  }

  // Without an initiative of its own, a character acts in the order of DEX.
  function dexAsInitiative(c) {
    if (c.initiative != null) return;
    const dex = c.params.find(p => p.label.toUpperCase() === "DEX");
    if (dex && number(dex.value) != null) c.initiative = number(dex.value);
  }

  // "番犬、黒い影 ほか 3 件"
  const listText = (names, max) => names.slice(0, max).join(tr("、")) + (names.length > max ? tr(" ほか {n} 件", { n: names.length - max }) : "");

  // ---- DB, the damage bonus
  //
  // 1D3+DB is not rolled: letters are no dice. CCFOLIA puts the values of a piece into {label} before it rolls, so the
  // damage refers to the DB of the piece: 1D3{DB}. The value brings its sign. A piece without a DB gets +0.

  // Half of it, however it is written: 1/2DB , 半DB , DB/2 , DBの半分 , DB(半分) -> DB/2
  const DB_NAME = /(?:DB|ダメージ・?ボーナス|ダメボ)/.source, HALF = /(?:1\s*[\/⁄]\s*2|0\.5|半分?|ハーフ)(?!\d)/.source;
  const HALF_DB = `(?:${HALF}\\s*${/(?:の|[*×x])?/.source}\\s*${DB_NAME}|${DB_NAME}(?:\\s*${/(?:の|[*×x])/.source}\\s*)?${HALF}|${DB_NAME}\\s*\\(\\s*${HALF}\\s*\\)|${DB_NAME}\\s*[/÷]\\s*2(?![\\dd]))`;
  const HALVED = new RegExp(`([\\d)])\\s*\\+\\s*(?:\\(\\s*${HALF_DB}\\s*\\)|${HALF_DB})`, "gi");

  // What differs between writers in one shape (NFKC is done).
  // In what is rolled: 1D3 + ダメージボーナス -> 1D3+DB , {ダメボ} -> {DB}
  const joinDb = s => s
    .replace(/DB値|\bD\.\s?B(?:\.|(?!\w))/gi, "DB")
    .replace(HALVED, "$1+DB/2")
    .replace(/\+\s*([2-9])(?:\s*[*×x]\s*)?(?:DB(?!\w)|ダメージ・?ボーナス|ダメボ)/gi, "+DB*$1")      // 1D6+2DB
    .replace(/(d\d+(?:\s*[+\-]\s*\d+)*)\s*\(\s*\+\s*(?:DB|ダメージ・?ボーナス|ダメボ)\s*\)/gi, "$1+DB") // 1D6(+DB)
    .replace(/((?:\d*d\d+|\d+)(?:\s*[+\-*]\s*(?:\d*d\d+|\d+))*)\s*\+\s*(?:DB(?!\w)|ダメージ・?ボーナス|ダメボ)/gi,
      (all, roll) => /d/i.test(roll) ? roll.replace(/\s+/g, "") + "+DB" : all)
    .replace(/\{\s*(?:DB|ダメージ・?ボーナス|ダメボ)\s*\}/gi, "{DB}");
  // Everywhere else too: 1D3{DB} -> 1D3+DB , ダメージ DB+1D3 -> ダメージ 1D3+DB , DB(ダメージボーナス) -> DB , DB(+1D4) -> DB +1D4 ,
  // DB:−1D4 and DB ± 0 -> DB:-1D4 and DB +0 , DB:- -> DB なし
  const tidyDb = s => joinDb(s)
    .replace(/([\d)])\s*\+?\s*\{DB\}/g, "$1+DB")
    .replace(/((?:ダメージ|威力|dmg|damage|ダメ)\s*[:=]?\s*)DB\s*\+\s*(\d*d\d+(?:\s*\+\s*\d+(?!\d*d))*)/gi, "$1$2+DB")
    .replace(/(DB|ダメージ・?ボーナス|ダメボ)\s*\(\s*(?:DB|ダメージ・?ボーナス|ダメボ)\s*\)/gi, "$1")
    .replace(/(^|[^+])(DB|ダメージ・?ボーナス|ダメボ)\s*\(\s*([^()\s]*\d)\s*\)/gi, "$1$2 $3")
    .replace(/(^|[^+])(DB|ダメージ・?ボーナス|ダメボ)(\s*[:=]?\s*)([+±]\s*|[-‐-–−])(?=\d)/gi,
      (all, before, name, between, sign) => before + name + between + (/[+±]/.test(sign) ? "+" : "-"))
    .replace(/(^|[^+])(DB|ダメージ・?ボーナス|ダメボ)\s*[:=]?\s*(?:無し?|none|[-‐-―−─ー]+)(?=$|[\s、,/|;)])(?!\s*[+-]?\d)/gi, `$1$2 ${W.none}`);

  // A damage that is the DB alone is read as 0D0+DB, like any other, and the 0D0 is taken off in the end: 触手 80% ダメージ DB ,
  // 触手 80%(DB) , ダメージ 半DB. Not 80% DB +1D4, which gives the value of DB, and not DB無効
  const ALONE = "0D0", noAlone = s => s.split(ALONE + "+").join("");
  const DB_ALONE = new RegExp(`(${/(?:ダメージ|威力|dmg|damage|ダメ)[はが]?\s*[:=]?\s*[(\[]?\s*|%\s*(?:\([\d\s\/]*\)\s*)?[\s、,:(]*/.source})(?:(${HALF_DB})|${DB_NAME}${/\s*(?:のみ|だけ)?/.source})`
    + /(?=\s*(?:$|[、,。|;)]|\+\s*[^\d\s]|の?\s*ダメージ|[*×x]\s*\d|\(\s*[+\-]?\d[^()\s]*\s*\))|\s+(?!なし|無)[^\s\d+\-±:=(、,。]+\s*:?\s*\d)/.source, "gi");
  const TABLE_HEAD = /^(?=.*(?:成功率|命中率|技能値|射程|攻撃回数|装弾|耐久))[^\d]*$/; // 武器 成功率 ダメージ DB
  const fewSpaces = s => s.replace(/\s{3,}/g, "  "); // thousands of them would be slow. 7 5 is one number (a PDF), 7  5 is not
  // A line of the scenario. 平均ダメージ・ボーナス:+1D4 -> ダメージ・ボーナス:+1D4 , 1D6 DB -> 1D6+DB
  const tidyLine = s => tidyDb(fewSpaces(s)
    .replace(SPEC_IN_BRACKETS, " $1 ")                                                     // 【射程】15m
    .replace(/平均\s*([^\s\d:+\-(]+)/g, (all, label) => CANON.has(key(label)) ? label : all)
    .replace(DB_ALONE, (all, before, half) => TABLE_HEAD.test(s) ? all : `${before}${ALONE}+DB${half ? "/2" : ""}`)
    .replace(/(d\d+(?:\s*[+\-]\s*\d+)*)\s+(?:DB|ダメージ・?ボーナス|ダメボ)(?=\s*(?:$|[、,。)]))/gi, "$1+DB"));
  const DB_GIVEN = /^(?:DB|ダメージ・?ボーナス|ダメボ)\s*[:=]?\s*[+\-]?\d/i;
  // "DB なし" of the piece. Behind dice or in brackets it is about a weapon: 拳銃 1D10、DBなし
  const saysNoDb = s => /^(?:(?!\dd\d).)*?(?:DB|ボーナス|ダメボ)\s*[:=]?\s*なし/i.test(s.replace(/\([^()]*\)/g, " "));

  // 1d4 -> +1d4 , ±0 -> +0 , なし -> +0 , +1d4(+1) and +1d4(ビルド1) -> +1d4
  function normDb(v) {
    const t = String(v).normalize("NFKC").replace(/\s+/g, "").replace(/^±/, "+").replace(/^[‐-–−]/, "-").replace(/(?:\([+\-]?|[+\-])\d+\)$/, "");
    if (/^(?:なし|無し?|none|[-―─ー]+)$/i.test(t)) return "+0";
    const value = (/^[+\-]?(?:\d*d\d+|\d+)(?:[+\-](?:\d*d\d+|\d+))*/i.exec(t) || [t])[0];
    return /^[+\-]/.test(value) ? value : "+" + value;
  }

  // 1D3+DB 【こぶし】 -> 1D3{DB} 【こぶし】: only what is rolled. The name stays as it was written, with a space in front.
  const ROLLED = /^(?:(?:x|rep|repeat)\d+\s+)?s?[+\-]?[\dd(][\dd+\-*/()]*$/i;
  function bindDb(line, ref) {
    const at = line.indexOf(LB), head = tidyDb((at < 0 ? line : line.slice(0, at)).normalize("NFKC"));
    const m = /^\s*(.*?)\+DB(?!\w)/i.exec(head);
    if (!m || !ROLLED.test(m[1])) return line;
    const rest = head.slice(m[0].length) + (at < 0 ? "" : line.slice(at));
    const more = /^(?:[+\-*/<>=()\d]|d(?=\d)|\{[^{}]*\})*/i.exec(rest)[0].replace(/[^\d)}]+$/, ""); // 1D3+DB+1 , (1D3+DB)*2
    return (m[1] === ALONE ? "" : m[1]) + ref + more + rest.slice(more.length).replace(/^(?=\S)/, " ");
  }

  // db: { label, value: null when nothing tells it, param: false when it is not to be a parameter }
  // -> { lines, missing: the damage needs a DB that nothing told }
  function withDb(c, lines, db) {
    const ref = `{${db.label}}`, bound = lines.map(t => bindDb(t, ref));
    if (!bound.some(t => t.includes(ref))) return { lines: bound, missing: false };
    if (!db.param) return { lines: bound.map(t => (!db.value && t.startsWith(ref) ? "+0" : "") + t.split(ref).join(db.value || "")), missing: false };
    const p = c.params.find(x => x.label === db.label), value = db.value || "+0";
    if (p) p.value = value; else c.params.push({ label: db.label, value });
    return { lines: bound, missing: db.value == null };
  }
  const missingDb = names => tr("{who}: ダメージに使う DB の値が見つからないので、+0 にしました。分かるときは書き足してください（例: DB +1d4）。", { who: listText(names, 6) });
  const isDb = k => CANON.has(k) && CANON.get(k).label === "DB";

  function columnsOf(rows, overrides) {
    const head = rows[0].cells;
    const over = overrides || {};
    let named = false;
    const columns = head.map((raw, index) => {
      const header = raw.trim();
      let label = header, kind = null, prefixed = false;
      for (const [re, id] of PREFIX) if (re.test(header)) { kind = id; label = header.replace(re, "").trim(); prefixed = true; break; }
      if (!kind && !header) kind = "ignore";
      if (!kind) kind = BY_HEAD.get(key(header)) || null;
      if (!kind) {
        const fraction = rows.slice(1).some(r => FRACTION.test(r.cells[index] || ""));
        kind = fraction || STATUS_HEADS.has(key(header)) ? "status" : "param";
      }
      const auto = kind;
      if (header && KIND_IDS.includes(over[header])) kind = over[header];
      if (kind === "name") named = true;
      return { index, header, label, kind, auto, prefixed };
    });
    return { columns, named };
  }

  function parse(text, overrides) {
    const warnings = [];
    const rows = split(text, delimiterOf(text));
    if (!rows.length) return { columns: [], chars: [], warnings };
    const { columns, named } = columnsOf(rows, overrides);
    if (!named && columns.length) {
      columns[0].kind = "name";
      warnings.push(tr("名前の列が見つからなかったので、1 列目を名前にしました（1 行目は見出しとして読んでいます）。"));
    }
    const firstName = columns.find(c => c.kind === "name"), dbColumn = columns.find(c => isDb(key(c.label)));
    const chars = [], noDb = [];
    for (const row of rows.slice(1)) {
      const c = {
        line: row.line, name: "", memo: "", initiative: null, externalUrl: "", commands: "", color: "", size: null,
        secret: null, invisible: null, hideStatus: null, status: [], params: [], faces: [],
      };
      const join = (a, b) => a && b ? a + "\n" + b : a || b;
      for (const col of columns) {
        const cell = (row.cells[col.index] || "").trim();
        if (cell === "" || col.kind === "ignore") continue;
        const where = tr("{line} 行目「{header}」", { line: row.line, header: col.header });
        switch (col.kind) {
          case "name": if (col === firstName) c.name = cell.replace(/\s*\n\s*/g, " "); break;
          case "memo": c.memo = join(c.memo, cell); break;
          case "commands": c.commands = join(c.commands, cell); break;
          case "externalUrl": c.externalUrl = cell; break;
          // 差分:笑顔 with anything in the cell, or a column 差分 whose cells list the labels
          case "face": c.faces.push(...(col.prefixed ? (flag(cell) === false ? [] : [col.label]) : splitFaces(cell))); break;
          case "initiative": case "size": {
            const n = number(cell);
            if (n == null) warnings.push(tr("{where}の「{cell}」は数として読めませんでした。", { where, cell }));
            else c[col.kind] = n;
            break;
          }
          case "color": {
            const m = /^#?([0-9a-f]{6})$/i.exec(cell.normalize("NFKC"));
            if (m) c.color = "#" + m[1].toLowerCase();
            else warnings.push(tr("{where}の「{cell}」は色（#888888 の形）として読めませんでした。", { where, cell }));
            break;
          }
          case "secret": case "invisible": case "hideStatus": {
            const f = flag(cell);
            if (f == null) warnings.push(tr("{where}の「{cell}」は ○ / × として読めませんでした。", { where, cell }));
            else c[col.kind] = f;
            break;
          }
          case "status": {
            const parts = cell.normalize("NFKC").split("/");
            const value = number(parts[0]), max = parts.length > 1 ? number(parts[1]) : value;
            if (value == null || max == null || parts.length > 2) warnings.push(tr("{where}の「{cell}」は「10」か「10/12」の形で入れてください（0 にしました）。", { where, cell }));
            c.status.push({ label: col.label, value: value == null ? 0 : value, max: max == null ? 0 : max });
            break;
          }
          case "param": c.params.push({ label: col.label, value: cell }); break;
        }
      }
      const told = dbColumn ? (row.cells[dbColumn.index] || "").trim() : "";
      const { lines, missing } = withDb(c, c.commands.split("\n"), {
        label: dbColumn ? dbColumn.label : "DB", value: told ? normDb(told) : null, param: !dbColumn || dbColumn.kind === "param",
      });
      c.commands = lines.join("\n");
      if (missing) noDb.push(c.name || tr("{line} 行目からの NPC", { line: c.line }));
      dexAsInitiative(c);
      chars.push(c);
    }
    if (noDb.length) warnings.push(missingDb(noDb));
    return { columns, chars, warnings };
  }

  // ---------------------------------------------------------------- NPC text (memo mode)
  //
  //   黒い影 ×3                    <- the first line of a block is the name; ×N makes N of them
  //   HP 20  DEX 80  SAN 55/99     <- label + number: a status (HP, MP, SAN or n/m), a parameter
  //   かぎ爪 70 1d6+1d4 / 回避 40     (abilities) or a skill, which becomes a line of the palette
  //   メモ: 路地裏に出る             <- メモ / 差分 / URL lines; a line that is already a command
  //   台詞: いらっしゃい                goes to the palette as it is, and so does what the NPC says
  // Blocks are separated by empty lines.
  //
  // The same reader takes NPC data copied from scenarios, where every writer has a style and PDF
  // copies add their own damage. Rather than rules per scenario, it absorbs what they share:
  // glued labels (STR12), brackets (〈回避〉 《》 【】 ＜＞ 〔〕), 成功値 / 成功率 / %, the other
  // edition's value in brackets (12(60), 60%(30/12)), paired labels (STR／DEX 60／50), damage
  // written after a skill in many ways, section headings (技能: 武器: 呪文: …), and from PDFs:
  // letters and digits split by spaces (D EX, 7 5), values or brackets carried to the next line.
  // Each character keeps `source`: its lines and what was read from each, so the page can show
  // what was missed. Explanations are not put in the memo unless asked (proseToMemo): CCFOLIA
  // shows a piece's memo to the other players.

  // Written as char codes: brackets and the full-width colon are data, not texts to translate.
  const LB = String.fromCharCode(0x3010), RB = String.fromCharCode(0x3011), FULL_COLON = String.fromCharCode(0xFF1A);
  const ROLLS = { auto: null, ccb: "CCB<=", cc: "CC<=", d100: "1d100<=", none: "" };
  const MAX_COPIES = 100;
  const ABILITIES = ["STR", "CON", "POW", "DEX", "APP", "SIZ", "INT", "EDU"];
  const JOINABLE = new Set(ABILITIES.concat(["SAN", "LUK", "MOV", "BLD"]));
  const CANON = new Map(); // key(label) -> { label, kind }
  const canon = (kind, label, ...aliases) => { for (const a of [label, ...aliases]) CANON.set(key(a), { label, kind }); };
  for (const a of ABILITIES) canon("param", a);
  for (const [kind, label, ...aliases] of W.canon) canon(kind, label, ...aliases);
  // Skill names of both editions, only to tell known labels from unknown ones on the page.
  const SKILLS = new Set(W.skills.map(key));
  const baseKey = label => key(String(label).replace(/[(（].*$/, ""));

  const SECTION_WORDS = [
    [/^(?:ステータス|能力値|能力値・?技能|能力値と技能|基本ステータス|データ)$/, "stats"],
    [/^(?:技能|主な技能|主要技能|戦闘技能|探索技能|その他の?技能|所持技能|戦闘|攻撃方法)$/, "stats"],
    [/^(?:武器|装備|所持品|武器・装備)$/, "weapons"],
    [/^(?:呪文|習得呪文|特殊能力|能力|特技|備考|特徴|補足|解説|注意|行動|設定)$/, "text"],
    [/^(?:メモ|memo|キャラクターメモ)$/i, "memo"],
    [/^(?:.*チャパレ|.*チャットパレット|コマンド|パレット)$/, "palette"],
    [/^(?:台詞|セリフ|せりふ|台詞例|セリフ例|speech|대사)$/i, "speech"],
  ];
  const sectionKind = word => { for (const [re, kind] of SECTION_WORDS) if (re.test(word)) return kind; return null; };
  const MARKS = /^[■□◆◇●○◯▼▽▲△★☆◎§・•▪►▶→⇒└├┗┣\s]+/;
  const NOTHING = /^(?:なし|無し?|none)(?=$|[\s、,。.\/])[\s、,。.\/]*/i; // 呪文: なし

  // A section heading: 【ステータス】 / 技能: 〈回避〉40 / 武器: -> { kind, rest }
  function sectionOf(line) {
    const s = line.replace(MARKS, "");
    let m = /^[〈《<【〔[「『(]([^〉》>】〕\]」』)]{1,20})[〉》>】〕\]」』)]\s*(.*)$/.exec(s);
    if (m) { const kind = sectionKind(m[1].replace(/[:\s]+$/, "")); return kind ? { kind, rest: m[2] } : null; }
    m = /^([^\s:]{1,14}?)\s*(?::\s*|\s+|$)(.*)$/.exec(s);
    const kind = m && sectionKind(m[1]);
    if (!kind || /^[+\-]?\d/.test(m[2])) return null; // 戦闘 60 is a skill
    return { kind, rest: m[2] };
  }

  const KANA = /^[ぁ-ゟ゠-ヿ\s・=ー]+$/; // a reading, not part of the name

  // The first line of a block: ■名前(よみ)、肩書き / 【名前】 / 名前 ×3 / 肩書き─名前(よみ)
  function headingOf(line) {
    let s = line.replace(MARKS, "").trim()
      .replace(/^(?:名前|name|エネミーデータ|エネミー|敵データ|敵情報|NPCデータ|NPC|モブ)\s*:\s*/i, "");
    const extra = [];
    let m = /^[【《〈<[〔「『]([^】》〉>\]〕」』]+)[】》〉>\]〕」』]\s*(.*)$/.exec(s);
    if (m) { s = m[1].trim(); extra.push(m[2]); }
    let count = 1;
    m = /^(.*?)(?:\s*[×✕✖*]\s*|\s+[xX]\s*)(\d{1,3})\s*(?:体|人|匹)?\s*(.*)$/.exec(s);
    if (m && m[1].trim()) { s = m[1].trim(); count = parseInt(m[2], 10); extra.push(m[3]); }
    m = /^(.+?)\s*[─—―]+\s*(.+)$/.exec(s) || /^(.+?)\s+-\s+(.+)$/.exec(s);
    if (m) {
      const reading = /\(([^()]*)\)/.exec(m[2]);
      if (reading && KANA.test(reading[1])) { extra.push(m[1]); s = m[2]; } else { extra.push(m[2]); s = m[1]; }
    }
    m = /^([^、,]+?)\s*[、,]\s*(.+)$/.exec(s);
    if (m) { s = m[1]; extra.push(m[2]); }
    // (よみ) (34 歳) (139) and what follows them
    for (let i = 0; i < 3; i++) {
      m = /^(.+?)\s*\(([^()]*)\)\s*(.*)$/.exec(s);
      if (!m || !(KANA.test(m[2]) || /\d/.test(m[2]))) break;
      s = m[1];
      extra.push(`(${m[2]})`, m[3]);
    }
    return { name: s.trim(), count, extra: extra.map(t => t.trim()).filter(Boolean) };
  }

  // ---- reading the items of a line

  const PROT = 0xE100; // a protected piece of text becomes one private character
  const NUM = /^[+\-]?\d+(?:\.\d+)?(?:\/[+\-]?\d+(?:\.\d+)?)?$/;
  const SAN_LOSS = /(?:正気度|SAN)\s*[^\d\s:、,]*\s*:?\s*(?:\d*d)?\d+\s*\/\s*\d*d\d+(?:\s*[+\-]\s*\d+)?/i; // 正気度喪失: 0/1D6 is about who sees it
  const RATED = /(?:^|[^\dd+\-*/.])\d+\s*%?\s*(?:\([^()]*\)\s*)*$/i; // こぶし 50%(25/10) in front of a bracket
  const DICE_START = /^[+\-]?\d*[dD]\d+/;
  const DICE = /^[+\-]?(?:\d*[dD]\d+|\d+)(?:[+\-*/](?:\d*[dD]\d+|\d+|DB|db|\{DB\}))*/;
  const DAMAGE_WORD = /^(?:[の与]?ダメージ[はが]?|威力|dmg|damage|ダメ)(?:\([^()]*\))?$/i;
  const OTHERWISE = /^(?:もしくは|または|or)$/i;
  const DAMAGE_OF = /^(.*[^の])の?(?:ダメージ|威力)$/; // こぶしダメージ 1D3
  const DB_GLUED = /^(DB|ダメージ・?ボーナス|ダメボ)([+\-]\d.*)$/i;
  const DB_NOTE = /^\(\s*(?:DB|ダメージ・?ボーナス|ダメボ)\s*[:=]?\s*([+\-]?\d[^\s()]*)\s*\)$/i; // STR 13 SIZ 14(DB+1D4)
  const ASIDE = /(?:なし|無し?|歳|才|点|cm|kg|m|男性?|女性?)$/i;                   // no name of an attack: 装甲なし DB+1D4
  const LIMIT = /^(?:最大|最高|上限|初期|開始|元|max(?:imum)?)[の値]?$|.(?:後|時|中|形態|状態)$/i; // 最大 HP and 変身後 HP are not HP
  // What is told about a weapon: 射程 15m , 故障 98-00 , 装弾数 6 発 , 射程 タッチ. None of it is rolled. The word has to end there (範囲攻撃 is
  // an attack), and a loose one has to begin there too (移動距離). 耐久力 is one of them, or the HP of the NPC: see weaponHp()
  const TIGHT = /(?:基本|有効|最大|最小|最長)?射程(?:距離|範囲)?|故障(?:\s*(?:ナンバー?|番号|No\.?|[率値]))?|(?:装弾|装填|残弾|弾)数|装弾|(?:1\s*(?:R|ラウンド|ターン)\s*(?:の|あたりの?)?\s*)?攻撃回数/.source;
  const LOOSE = /(?:爆発|効果|有効|攻撃|影響|感知)?(?:範囲|半径)|距離|長さ|全長|刃渡り|重さ|重量|(?:使用|発射|連射)?回数|連射数/.source;
  const IN_WORD = /[ぁ-ゖァ-ヺー一-鿿々]/;
  const WORD_END = /(?=は?\s*(?:$|[^ぁ-ゖァ-ヺー一-鿿々])|約|タッチ|接触|なし|無)/.source;
  const ABOUT_WORDS = `(?:${TIGHT}|${LOOSE}|${/耐久[力値度]?/.source})${WORD_END}`, ABOUT = new RegExp("^" + ABOUT_WORDS, "i");
  const ABOUT_ALONE = new RegExp(`^${ABOUT_WORDS}\\s*(?:\\([^()]*\\))?$`, "i"); // not 射程 視界 ビーム 40
  const LOOSE_ONLY = new RegExp(`^(?:${LOOSE})$`);
  // A unit belongs to the number right in front of it, and has to end there: not 射程 15 回避 40 , 15 人類学 40 , 15 ミリタリー 40
  const NO_WORD = /(?=[^ぁ-ゖァ-ヺー一-鿿々]|$)/.source, LIMITS = `${/(?:以内|以上|以下|まで|程度|前後|ほど)/.source}(?=${/[のにをがでは]?/.source}${NO_WORD})`;
  const ENDS = `(?=${LIMITS}|${/の/.source}|${NO_WORD})`, LATIN_UNIT = /(?:[cmk]?m|k?g)(?![a-z])/.source;
  const UNIT = `(?:${LATIN_UNIT}|${/(?:メートル|センチ(?:メートル)?|ミリ(?:メートル)?|キロ(?:メートル|グラム)?|グラム|ヤード|フィート|マス)/.source}${ENDS})`;
  const COUNTER = `${/[回発本枚個人体]/.source}${ENDS}`;
  const AMOUNT = `\\d+(?:\\.\\d+)?(?!\\.?\\d|\\s*d\\d|${/(?:R|ラウンド|T|ターン)/.source}(?![a-z]))(?:${UNIT}|${COUNTER}|\\s+(?:${UNIT}|${COUNTER})${NO_WORD})?`;
  const TOLD = `(?:(?:${/約|最大|最長/.source})?\\s*${AMOUNT}(?:\\s*${/[\/~〜+\-‐-–−]/.source}\\s*${AMOUNT})*(?:${LIMITS})?`      // 15/30/45m , 98-00
    + `|(?:STR|CON|SIZ|DEX|POW|INT|${/投擲/.source})(?:\\s*${/[\/÷×x*+]/.source}\\s*${AMOUNT}|${/の?半分/.source}|\\s*${UNIT}|(?![a-z]|\\s*[:=]?\\s*\\d))` // DEX/5m , STRm
    + `|${/(?:タッチ|接触|近接|至近(?:距離)?|[近中遠]距離|視界内?|視認|無限|不明|なし|無し?|[-―ー—–−]+(?!\s*\d))(?![ぁ-ゖァ-ヺー一-鿿々])/.source})`;
  const SPEC = new RegExp(`(${TIGHT}|${LOOSE})${WORD_END}(?:\\s*[:=])?\\s*${/は?/.source}\\s*(${TOLD})(${/\s*(?:・|(?:圏?[内外])?の(?=\s*[ぁ-ゖァ-ヺー一-鿿々]))/.source})?`, "gi"); // 射程 5m の触手
  // 1R2回攻撃 , 1ラウンドに2回まで , 2回/R , 貫通○
  const PER = /(?:\d{1,2}|毎|各)\s*(?:R|ラウンド|T|ターン|日|分|時間|戦闘|シナリオ)\s*(?:に|で|につき|あたり|毎に|ごとに|中に?)?\s*(?:最大|最高|合計)?\s*\d+(?!\.?\d|\s*d\d)\s*(?:回(?![避復数])|発(?![見明砲射])|連射)/.source
    + /(?:の|まで|ずつ)?(?:攻撃|射撃|発射|行動|発砲|使用)?(?:が?可能|が?可|できる|まで|する)?(?![ァ-ヺー一-鿿々])/.source;
  const PIERCING = /貫通\s*[:=]?\s*(?:[○×〇◯✕]|可能?|不可|有り?|無し?|あり|なし)(?![ぁ-ゖァ-ヺー一-鿿々])/.source;
  const OFTEN = new RegExp(`\\([^()]*\\)|(^|[^\\d])(?:(?:${PER}|${/\d+\s*(?:回|発)\s*\/\s*1?\s*(?:R|ラウンド|T|ターン)(?![a-z])/.source}|${PIERCING})(?:\\s*${/・/.source}\\s*)?)+`, "gi");
  // They are dropped, but not in brackets, which may be a part of a name, and not when they are the name: 1R2回攻撃 50% 1D6
  const dropOften = s => s.replace(/(攻撃回数\s*[:=]?\s*\d+)\s*\(\d+\)/g, "$1")          // 1(3)
    .replace(/(d\d+(?:\s*[+\-]\s*(?:\d+|DB))*)\s*\/\s*(?=\d+(?:[RT](?![a-z])|ラウンド|ターン|回(?![避復数])|発(?![見明砲射])))/gi, "$1 , ") // 1D10+DB/1R2回
    .replace(/(d\d+\S* , \d+\s*[回発](?:攻撃|射撃)?)(?=\s+[^\s\d、,。/|])/gi, "$1 , ") // 1D10/2回 回避 40
    .replace(OFTEN, (all, pre, at, whole) => {
      if (pre == null) return all;
      const front = whole.slice(0, at) + pre, behind = whole.slice(at + all.length), valued = /^\s*\d+\s*(?:%|\d*d\d)/i.test(behind);
      if (valued || (/^\s*\d+\s*(?:$|[、,。\/|])/.test(behind) && /(?:^|[、,。\/|])[^\p{L}\p{N}]*$/u.test(front))) return /\p{L}[^\p{L}\p{N}%]*$/u.test(front) ? pre + " " : all; // かぎ爪 1R2回 50%
      return pre.replace(/・/, "") + " , ";
    });
  const UNIT_IN_NAME = new RegExp(`(\\p{L}\\s*)(\\d+(?:\\.\\d+)?${LATIN_UNIT}${/[ぁ-ゖァ-ヺー一-鿿々]*/.source})(?=\\s+\\d{1,3}\\s*(?:%|\\d*[dD]\\d))`, "gu"); // ナイフ 30cm 50%
  const UNIT_GLUED = new RegExp(`(\\p{L}[:=]?\\s*\\d+(?:\\.\\d+)?(?:${LATIN_UNIT}(?=${/[ぁ-ゖァ-ヺー一-鿿々]/.source})|${UNIT}(?=[\\uE100-\\uF8FF])))`
    + `(?:${LIMITS})?${/(?:[のにをがでは](?=[ァ-ヺー一-鿿々\s]))?/.source}`, "gu"); // 身長170cm体重60kg , 移動 9m(泳ぎ 6m)
  const DOT_BEHIND = new RegExp(`(\\d(?:${UNIT}|${COUNTER})(?:${LIMITS})?)${/\s*・\s*/.source}`, "g"); // 移動 9m・回避 40
  const PER_TIME = new RegExp(`(\\d\\s*${UNIT})\\s*\\/\\s*1?\\s*${/(?:R|ラウンド|T|ターン|h|s|秒|分|時間?)(?![a-zぁ-ゖァ-ヺー一-鿿々])/.source}`, "gi"); // 8m/R
  const UNIT_ONLY = new RegExp(`^${UNIT}(?:${LIMITS})?$`), NO_NAME = new RegExp(`^[\\d.\\s]+(?:${UNIT}|${COUNTER})?$`, "i"); // 9 m 回避 40 , 15 m 26
  const SPEC_IN_BRACKETS = new RegExp(`${/[〈《<【〔[「『]/.source}\\s*(${TIGHT}|${LOOSE}|${/耐久[力値度]?/.source})\\s*${/[〉》>】〕\]」』]/.source}(?=\\s*[:=]?\\s*${TOLD})`, "gi");
  const OUTSIDE = /(?![^()]*\))/.source, ABOUT_NEXT = new RegExp(`${/(?:\s+|\s*・\s*)/.source}(?=${ABOUT_WORDS})${OUTSIDE}`, "gi"); // not in brackets
  const HANDS = /(?:貫通|[両片]手(?:持ち|用)?)(?![ぁ-ゖァ-ヺー一-鿿々])/.source, HANDS_ONLY = new RegExp(`^${HANDS}$`); // about a weapon, without a value
  const WEAPON_HP = "武器の耐久力"; // what it is called when it is not the HP of the NPC
  // A damage inside other text: ダメージ: 1D10 + DB / with a DB, which nothing else has: (素手 1D3+DB) / alone in brackets: (1D3) (1D6、貫通)
  const DICE_TEXT = /[+\-]?\d*d\d+(?:\s*[+\-*]\s*(?:\d*d\d+|\d+|DB(?:\/2)?))*/.source;
  const DICE_EACH = `${DICE_TEXT}(?:\\s*\\/\\s*(?=\\d*d\\d)${DICE_TEXT})*`; // 4D6/2D6/1D6
  const DAMAGE_IN = new RegExp(/(?:ダメージ|威力|dmg|damage|ダメ)[はが]?\s*[:=]?\s*/.source + `(${DICE_EACH})`, "i");
  const DICE_DB = /([+\-]?\d*d\d+(?:\s*[+\-*]\s*(?:\d*d\d+|\d+))*\s*\+\s*DB(?:\/2)?(?:\s*[+\-*]\s*(?:\d*d\d+|\d+))*)/i;
  const EVERY_DICE_DB = new RegExp(DICE_DB.source, "gi");
  const DICE_ALONE = new RegExp(/^\(\s*(?!\d*d100)/.source + `(${DICE_EACH})\\s*(?:(?:${/[、,;|・]|\/(?!\s*\d)/.source}|(?=${ABOUT_WORDS}|${HANDS})).*)?\\)$`, "i");
  const DICE_ANY = new RegExp(`(${DICE_EACH})`, "i");
  const NO_DAMAGE = new RegExp(`${DICE_TEXT}${/\s*(?:[人体匹枚個回歳日分]|時間|ターン|ラウンド)/.source}|${/[はがをに数]\s*:?\s*\d*d\d|報酬|回復|再生|喪失|減少|正気度/.source}`, "i"); // 手下 1D6 人
  // こぶし(50%) 1D3+DB -> こぶし 50% 1D3+DB , こぶし 1D3+DB 50% -> こぶし 50% 1D3+DB
  const RATE_LAST = new RegExp(/(\p{L})\s*:?\s*/u.source + `(${DICE_EACH})` + /\s*[、,:/]?\s*(\d{1,3})\s*%/.source, "giu"); // (\p{L}+) would be slow in long sentences
  const rateFirst = s => s
    .replace(/([^\s\d%()]\)?)\s*\(\s*(\d{1,3})\s*(?:(%)\s*\)|\)(?=[\s:、,/]*(?:(?:ダメージ|威力)\s*:?\s*)?\d*d\d))/gi, (all, before, rate, percent) => `${before} ${rate}${percent || ""} `)
    .replace(RATE_LAST, (all, last, dice, rate, at, whole) => /(?:ダメージ|威力)$/.test(whole.slice(Math.max(0, at - 3), at + 1)) ? all : `${last} ${rate}% ${dice.replace(/\s+/g, "")}`);
  const SAYS_DAMAGE = /DB|ダメージ|威力/i; // dice that are a damage for sure
  const damageIn = s => { const m = DAMAGE_IN.exec(s) || DICE_DB.exec(s) || DICE_ALONE.exec(s); return m ? m[1].replace(/\s+/g, "") : ""; };
  // ダメージ 1D3+DB / 【ダメージ】1D3 / 1D3のダメージ
  const DAMAGE_FIRST = new RegExp(`^(?:${/[〈《<【〔[「『]?与?(?:ダメージ|威力|dmg|damage|ダメ)[はが]?[〉》>】〕\]」』]?\s*[:=]?\s*[(〈《<【〔[「『]?\s*[+\-]?\d*d\d/.source}|${DICE_TEXT}${/\s*の?ダメージ/.source})`, "i");
  const BRACKETS = /[〈《<【〔[「『〉》>】〕\]」』]/g;
  // Whose is a damage that stands apart? Not one of HP, 回避, 目星 or 射程
  const FIGHTING = /^(?:キック|組み付き|こぶし|パンチ|頭突き|投擲|拳銃|サブマシンガン|ショットガン|マシンガン|ライフル|近接戦闘|射撃|爆破|砲術)/;
  const hurts = label => !CANON.has(key(label)) && !ABOUT.test(label) && (!SKILLS.has(baseKey(label.split(/[\s:：]/, 1)[0])) || FIGHTING.test(label)); // 芸術：ギター

  // What a label becomes when the user does not choose: { label, value, max, damage }
  const kindOf = it => {
    const known = CANON.get(key(it.label));
    if (known) return known.kind;
    if (it.about || it.unit || ABOUT_ALONE.test(it.label)) return /(?:数|装弾)$/.test(it.label) ? "status" : "ignore"; // 射程 15m , 身長 170cm
    if (it.value == null) return it.damage ? "skill" : "param";
    return it.max != null || /[点値数]$/.test(it.label) ? "status" : "skill";
  };

  // NFKC, then everything that differs between writers is made one shape. -> { text, prot }
  function prepare(line) {
    const prot = [];
    const keep = (text, paren, about) => String.fromCharCode(PROT + prot.push({ text, paren, about }) - 1);
    let s = fewSpaces(line.normalize("NFKC")).replace(/±/g, "+").replace(/(d\d+(?:\s*[+\-]\s*\d+)?)\s*\/\s*(\d+\s*(?:m(?![a-z])|メートル|ヤード))/gi, "$1($2)") // 5D6/2m
      .replace(/(d\d+(?:\s*[+\-]\s*\d+)?)\s*\/\s*(?=\d*d\d)/gi, "$1/");                       // 4D6 / 2D6 / 1D6
    // labels in brackets: 〈回避〉 《芸術:ギター》 【かみつく】 <キック> 〔呪文:深淵の息〕
    s = s.replace(/[〈《<【〔[「『]([^〈《<【〔[「『〉》>】〕\]」』]{1,40})[〉》>】〕\]」』]/g, (all, t) => DICE_ALONE.test(`(${t})`) ? ` (${t.trim()}) ` : ` ${keep(t.trim(), false)} `);
    s = s.replace(PER_TIME, "$1").replace(/([\d%)]|DB|のダメージ)\s*・\s*(?=\D)/gi, "$1 , ").replace(DOT_BEHIND, "$1 , ")                           // 1D3+DB・かぎ爪 45%
      .replace(/(^|[\s,、・])(?:(?:貫通|[両片]手(?:持ち|用)?)\s*・\s*)+(?=([^\s\d:=、,。()%]+))/g, (all, pre, name) => hurts(restoreWith(prot)(name)) ? all : pre + " , "); // 両手・回避 40
    // brackets that belong to a label: 芸術(魔術) 射撃(32口径拳銃) ; notes: (絶命時に発動する) ; a damage: かぎ爪(1D6+DB) 50%(1D3)
    s = s.replace(/\(([^()]*[^\d\s/()%.+\-][^()]*)\)/g, (all, t, at, whole) => {
      const front = whole.slice(0, at), apart = RATED.test(front) || (damageIn(all) && (!front.trim() || SAYS_DAMAGE.test(all)));
      return apart ? ` ${keep(all, true)} ` : keep(all, true);
    });
    s = s.replace(/((?:DB|DB\/2|d\d+)\s*)\(([+\-]\d+)\)/gi, (all, before, n) => before + keep(`(${n})`, true)); // 1D3+DB(+1)
    s = s.replace(OFTEN, (all, pre) => pre == null ? all : `${pre} ${keep(all.slice(pre.length).trim(), false)} `); // 1R2回攻撃 50%
    s = rateFirst(s);
    s = s.replace(/※(?:\s*\d+(?!\d*d\d))?/gi, " ");                                         // 99%※2
    s = s.replace(/\b([A-Z])\s+([A-Z]{2})\b/g, (all, a, b) => JOINABLE.has(a + b) ? a + b : all); // D EX
    s = s.replace(/(DB\/2)\s+(?=\d)/gi, "$1 , ");                                           // 1D6+DB/2 3 回攻撃
    s = s.replace(/(^|[^\d])(\d(?: \d)+)(?!\d|[dD]\d)/g, (all, pre, d) => /d/i.test(pre) && !/^(?:1|\d 0)/.test(d) ? all : pre + d.replace(/ /g, "")); // 7 5 , 1D1 0 but not 1D6 2
    s = s.replace(/(^|[^\d/])([1-9])(?:\s+(d)\s*|(d)\s+)(?=\d)/gi, "$1$2$3$4");                      // 1 D6 but not c 1/1 d 1/1
    s = s.replace(/\s*\(\s*(?:(?=\d*d\d)|[\d\s/]*\)?)/gi, " ");      // 12(60) 60(30/12) (1 0 : the other edition, but not (1D3
    // paired labels: STR/DEX 60/50 , STR / CON | 80 / 65 , DB/ビルド +1D4/1
    s = s.replace(/([^\s\d,/:=|]{0,5}[^\s\d,/:=|+\-](?:\s*\/\s*[^\s\d,/:=|]{0,5}[^\s\d,/:=|+\-])+)\s*[:=|]?\s*([+\-]?\d+(?:[dD]\d+)?(?:\s*\/\s*[+\-]?\d+(?:[dD]\d+)?)+)/g,
      (all, labels, values) => {
        const ls = labels.split(/\s*\/\s*/), vs = values.split(/\s*\/\s*/);
        return ls.length === vs.length && !ASIDE.test(ls[0]) && ls[0][0] !== "+" ? ls.map((l, i) => `${l} ${vs[i]}`).join(" , ") : all;
      });
    // about the weapon: one piece each
    s = s.replace(ABOUT_NEXT, gap => /\S/.test(gap) ? " , " : gap).replace(SPEC, (all, name, raw, dot, at, whole) => {
      const taken = CANON.has(key(name)) || (LOOSE_ONLY.test(name) && IN_WORD.test(whole[at - 1] || "")) || (!/率$/.test(name) && /^\s*%/.test(whole.substr(at + all.length, 9)));
      return taken ? all : ` ${keep(all, false, { label: name.replace(/^1\s*[^攻]+/, ""), raw: raw.trim() })} ${dot ? ", " : ""}`;
    }).replace(UNIT_IN_NAME, (all, front, t) => front + keep(t, false) + " ").replace(UNIT_GLUED, "$1 ");
    s = s.replace(/(成功率|成功値|技能値|確率)/g, " ").replace(/%/g, " ").replace(/(^|\s)\/(?=\s*\d*d\d)/gi, "$1 , ");
    for (let i = 0; i < 3; i++) s = s.replace(/(\d*[dD]\d+)\s*([+\-])\s*(?=\d|DB\b|db\b)/g, "$1$2");  // 1D10 + DB
    s = s.replace(/[、,|;]/g, " , ").replace(/\s*(。)\s*/g, " $1 ").replace(/[→⇒]/g, " ");
    s = s.replace(/\/(?!\s*[+\-]?\d)/g, " , ").replace(/(\+DB\/(?=2(?!\d)))|([^\d\s])\s*\//gi, (all, half, ch) => half || ch + " , "); // a slash between numbers is n/m
    s = s.replace(/([^\s\d:=])\s*[:=]\s*/g, "$1 ");                                           // HP:12
    s = s.replace(/([^\s\d.+\-*/(,dD])(?=\d)/g, "$1 ");                                         // STR12 (not 1d6)
    s = s.replace(/(\d)(?=[^\s\d.dD+\-*/),])/g, "$1 ");                                         // 99天文学
    return { text: s.replace(/\s+/g, " ").trim(), prot };
  }

  const restoreWith = prot => t => t.replace(/[-]/g, c => prot[c.charCodeAt(0) - PROT].text);

  // のダメージ+拘束 -> 拘束 , (貫通) -> 貫通 , のダメージを与える。 -> nothing
  const noteOf = t => t.replace(/^[+\s。]+/, "").replace(/^の?ダメージ(?!・?ボーナス)/, "").replace(/^[+\s。]+|^を.*$/g, "").replace(/^\(([^()]*)\)$/, "$1").replace(/^[*×x]$/, "");

  // 4D6/2D6/1D6: a damage for each distance. In one line it would be rolled as a division
  function setDice(item, dice, note) {
    const [first, ...others] = dice.split(/\/(?=\d*d\d)/i);
    item.damage = first;
    item.note = note || "";
    if (others.length) item.alts = others.map(damage => ({ damage, note: item.note }));
    return item;
  }
  const diceOf = s => [s.damage, ...(s.alts || []).map(a => a.damage)].join("/");

  // -> the value of DB when it is told with the damage: 1D3+DB(+1D4)
  function setDamage(item, token, restore) {
    const t = restore(token);
    const m = DICE.exec(t);
    setDice(item, m[0], noteOf(t.slice(m[0].length)));
    const db = item.note.replace(/^[‐-–−]/, "-");
    if (!/DB(?:\/2)?$/i.test(m[0]) || !/^(?:[+\-]?\d*d\d+|[+\-]\d+)$/i.test(db)) return "";
    item.note = "";
    return db;
  }

  // -> { items: [{ label, value, max, raw, damage, note }], leftover: [text], stopped }
  // An item with a damage and no value: an attack whose success rate is not told. Without a label: nothing tells whose it is.
  // above: the skill on a line above that waits for its damage, given: does the NPC have this value already?, open: see weaponHp()
  function readItems(text, prot, above, given, open) {
    const restore = restoreWith(prot);
    const tokens = text.split(" ").filter(Boolean);
    const isNote = t => t.length === 1 && t.charCodeAt(0) >= PROT && prot[t.charCodeAt(0) - PROT] && prot[t.charCodeAt(0) - PROT].paren;
    const aboutOf = t => t.length === 1 && prot[t.charCodeAt(0) - PROT] && prot[t.charCodeAt(0) - PROT].about;
    const wordOf = t => restore(t).replace(MARKS, "");
    const items = [], leftover = [];
    let label = [], last = null, owner = above || null; // the item before, and the last one that can have a damage
    let apart = true;                                   // does the label begin behind a comma?
    const flush = () => { if (label.length) leftover.push(restore(label.join(" "))); label = []; };
    // The label in front of a value, without bullets and dashes. What stands before a label we know is no part of it:
    // 41 歳 STR 13 , 装甲なし DB +1D4 (but 通常 HP 12 / 変身後 HP 30: the second is no HP)
    const named = () => {
      const from = j => CANON.get(key(label.slice(j).map(wordOf).join("")));
      const at = label.findIndex((w, j) => label.length - j <= 12 && from(j)), before = at > 0 ? wordOf(label[at - 1]) : "", known = at > 0 && from(at).label;
      const skill = at < 0 && label.length > 1 && ABOUT.test(wordOf(label[0])) ? label.findIndex((w, j) => j && SKILLS.has(baseKey(label.slice(j).map(wordOf).join("")))) : 0;
      if (skill > 0) leftover.push(restore(label.splice(0, skill).join(" ")));   // 射程 見える所 回避 40
      const armed = last && hurts(last.label), hands = label.findIndex(w => !HANDS_ONLY.test(wordOf(w)));
      if (at < 0 && hands > 0 && ((armed && !apart) || ((armed || open) && !hurts(label.slice(hands).map(wordOf).join(""))))) label.splice(0, hands); // 日本刀 50 1D10+DB 両手 回避 40 , but not 、両手 パンチ 40
      const weapon = armed && at > 0 && /^耐久/.test(key(wordOf(label[at]))); // 日本刀 50 1D10+DB 両手 耐久力 20
      if (known && !CANON.has(key(before)) && !LIMIT.test(before) && (weapon || (!given(known) && !items.some(it => (CANON.get(key(it.label)) || it).label === known)
        && (known === "DB" || ASIDE.test(before) || /^[a-z]+$/i.test(wordOf(label[at])))))) leftover.push(restore(label.splice(0, at).join(" ")));
      return label.map(wordOf).filter(w => /[\p{L}\p{N}]/u.test(w)).join(" ").trim();
    };
    const take = (k, item) => { // the dice at k are the damage of item. -> where to go on
      const db = setDamage(item, tokens[k], restore), word = restore(tokens[k]);
      if (db) tokens.splice(k + 1, 0, ",", "DB", db);
      if (/^DB/i.test(word.slice(DICE.exec(word)[0].length))) leftover.push(word);  // 1D6+2DB: only a part of it was read
      k++;
      if (tokens[k] && /^の?ダメージ(?!・?ボーナス)/.test(restore(tokens[k]))) {
        const rest = noteOf(restore(tokens[k]));
        if (rest) item.note = item.note ? item.note + " " + rest : rest;
        k++;
      }
      return k;
    };
    const after = (i, item) => { // damage right after a value: 1d6 / ダメージ 1d6 / 1d6のダメージ / (注)1d4ダメージ+拘束 / (ダメージ1d6) / (1d6)
      const none = !hurts(item.label); // 回避 40 1d3 is taken as it stands, but not 回避 40 ダメージ 1D3+DB
      let k = i;
      if (tokens[k] && isNote(tokens[k])) {
        const note = restore(tokens[k]), told = damageIn(note);
        if (told && !(none && SAYS_DAMAGE.test(note))) { setDice(item, told); return k + 1; }
        k++;
      }
      const said = tokens[k] && DAMAGE_WORD.test(wordOf(tokens[k])) && tokens[k + 1] && DICE_START.test(tokens[k + 1]);
      if (said) k++;
      if (!tokens[k] || !DICE_START.test(tokens[k]) || (none && (said || /DB/i.test(tokens[k])))) return i;
      return take(k, item);
    };
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i], word = restore(t);
      let next = tokens[i + 1] || "";
      if (/^[,/。]$/.test(t)) { flush(); continue; }
      const about = aboutOf(t);
      if (about) {
        if (!/^[+\-]?\d/.test(tokens.find((x, j) => j > i && !aboutOf(x)) || "")) flush(); // 拳銃 射程15m 50% 1D10: still the name of 50
        const n = /\d+(?:\.\d+)?/.exec(about.raw), of = /^\d+\/(\d+)$/.exec(about.raw); // 射程 タッチ: nothing to show , 装弾数 3/6
        items.push({ label: about.label, value: n ? parseFloat(n[0]) : null, max: of ? parseFloat(of[1]) : null, raw: about.raw, damage: "", note: "", about: true, quiet: !n });
        continue;
      }
      if (t.length > 1 && NUM.test(next) && isNote(t.slice(-1)) && damageIn(restore(t.slice(-1)))) { tokens.splice(i--, 1, t.slice(0, -1), t.slice(-1)); continue; } // こぶし(1D3) 50
      if (isNote(t)) {
        const told = damageIn(word), db = DB_NOTE.exec(word), dice = SAYS_DAMAGE.test(word) ? ["dmg", told] : [told];
        if (db && !label.length && (!last || last.damage || !hurts(last.label))) { tokens.splice(i--, 1, ",", "DB", db[1]); continue; }
        if (told && label.length && NUM.test(next)) { tokens.splice(i--, 2, next, ...dice); continue; }
        if (told && (!label.length || DAMAGE_WORD.test(wordOf(label[label.length - 1])) || SAYS_DAMAGE.test(word))) { tokens.splice(i--, 1, ...dice); continue; }
        if (!label.length) { if (db) leftover.push(word); continue; }
      }
      if (/^呪文/.test(word) && !/なし$/.test(word) && !(next && (NUM.test(next) || restore(next) === W.none))) { // a spell and what it does
        flush();
        const rest = restore(tokens.slice(i).join(" ")).replace(/\s*(。)\s*/g, "$1");
        for (const damage of rest.match(EVERY_DICE_DB) || []) items.push({ label: "", value: null, max: null, raw: damage, damage, note: "" });
        leftover.push(rest);
        return { items, leftover, stopped: true };
      }
      if (word === W.none && label.length) { label = []; continue; }            // 装甲なし
      // DB+1D4: a label and its value. Right behind a skill it may be the damage (こぶし 50 DB+1D3): shown as not read
      const glued = DB_GLUED.exec(t);
      if (glued && (label.length ? ASIDE.test(wordOf(label[label.length - 1])) : !last || tokens[i - 1] === "," || !hurts(last.label))) { flush(); tokens.splice(i--, 1, glued[1], glued[2]); continue; }
      if (label.length && NUM.test(t)) {
        const name = named();
        if (!name || NO_NAME.test(name) || DAMAGE_WORD.test(name) || DAMAGE_OF.test(name)) { label.push(t); flush(); continue; } // 〉 45 , ダメージ 5
        const [a, b] = t.split("/");
        const item = { label: name, value: parseFloat(a), max: b == null ? null : parseFloat(b), raw: a, damage: "", note: "" };
        label = [];
        items.push(item);
        if (UNIT_ONLY.test(next = tokens[i + 1] || "") && !NUM.test(tokens[i + 2] || "")) { item.unit = true; tokens.splice(i + 1, 1); } // 移動 9 m 回避 40
        if (kindOf(item) !== "skill" || ABOUT.test(name)) {                      // HP 12 1D6: not its damage
          if (!ABOUT.test(name)) last = null;                                    // かぎ爪 45 攻撃回数 2 1D6: still かぎ爪
          if (isNote(next = tokens[i + 1] || "") && !SAYS_DAMAGE.test(restore(next))) i++; // STR 13(3D6)
          continue;
        }
        last = item;
        if (hurts(name)) owner = item;
        i = after(i + 1, item) - 1;
        continue;
      }
      if (!label.length && NUM.test(t) && last && hurts(last.label) && tokens[i - 1] !== "," && !NUM.test(tokens[i + 2] || "")
        && (/^[回発](?:攻撃|射撃)?$/.test(next) || (UNIT_ONLY.test(next) && !/^(?:mm|ミリ)/.test(next)))) { label.push(t, next); flush(); i++; continue; } // 拳銃 50 1D10 15 m 回避 40
      if (DICE_START.test(t)) {
        const before = label.length ? wordOf(label[label.length - 1]) : "", of = DAMAGE_OF.exec(before);
        const said = DAMAGE_WORD.test(before) || !!of;                            // ダメージ 1d6 , こぶしダメージ 1d6
        if (said) label.splice(-1, 1, ...(of ? [of[1]] : []));
        if (owner && owner.damage && OTHERWISE.test(label.map(wordOf).join(""))) { // もしくは 1D6+DB(棍棒)
          const alt = { damage: "", note: "" };
          label = [];
          i = take(i, alt) - 1;
          owner.alts = [...(owner.alts || []), alt, ...(alt.alts || [])];
          continue;
        }
        const told = said || /DB/i.test(t) || /^の?ダメージ(?!・?ボーナス)/.test(restore(next));
        let name = named();
        if (name && (!told || isDb(key(name)))) { items.push({ label: name, value: null, max: null, raw: word, damage: "", note: "" }); label = []; continue; } // DB 1d6
        if (!hurts(name)) name = "";                                              // HP ダメージ 1D6
        const to = name ? null : told ? owner : last;
        const item = to && !to.damage ? to : told && !to ? { label: name, value: null, max: null, raw: word, damage: "", note: "" } : null;
        label = [];
        if (!item) { leftover.push((said ? before + " " : "") + word); continue; } // the second damage of a skill
        if (item !== to) items.push(item);
        last = owner = item;
        i = take(i, item) - 1;
        continue;
      }
      if (!label.length) apart = !i || tokens[i - 1] === ",";
      label.push(t);
    }
    flush();
    return { items, leftover, stopped: false };
  }

  // 耐久力 told with 射程 or 装弾数 is the weapon's. Right behind an attack it is, too, when the NPC has an HP besides: HP 12 / 日本刀
  // 50% 1D10+DB 耐久力 20. Marks those "sure" and "maybe". open: is the line above about a weapon? within: or what stands in front in this line?
  // -> is this one?
  function weaponHp(items, open, sure, within) {
    const isHp = it => it.value != null && it.max == null && !it.about && /^耐久/.test(key(it.label)) && CANON.has(key(it.label));
    const isAbout = it => it.about || (!CANON.has(key(it.label)) && ABOUT.test(it.label));
    const canon = it => (it && CANON.get(key(it.label))) || { label: "" };
    const attacks = it => it.damage || !it.label || (!canon(it).kind && (it.value == null || (kindOf(it) === "skill" && hurts(it.label))));
    let strong = sure, held = null;
    open = within || (open && items.every(it => isHp(it) || isAbout(it)));
    items.forEach((it, i) => {
      if (isHp(it) && open && !held && !/^(?:MP|SAN|LUK|MOV|BLD|[A-Z]{3})$/.test(canon(items[i + 1]).label)) { // 耐久力 12 MP 5: of the NPC
        held = it;
        it.weapon = strong ? "sure" : "maybe";
      } else if (isAbout(it)) {
        open = true;
        strong = strong || /射程|故障|装弾|装填|弾数|刃渡り/.test(it.label);      // 全長 5m and 重さ 200kg may tell of a body
        if (held && strong) held.weapon = "sure";
      } else if (canon(it).label !== "DB") {
        open = !!attacks(it);
        strong = sure;
        held = null;
      }
    });
    return open && !held;
  }

  // ---- lines of a block

  const COMMAND = /^(?:s?(?:CCB?|RESB?|CBRB?)\b|s?\d*[dD]\d+|choice|[:@])/i;
  const PROSE = /。|[ぁ-ゟ]{6,}/;
  const hasDigit = t => /\d/.test(t.normalize("NFKC"));
  const opens = t => (t.match(/[〈《<【〔[「『(（＜]/g) || []).length;
  const closes = t => (t.match(/[〉》>】〕\]」』)）＞]/g) || []).length;

  const DAMAGE_DB = /(?:ダメージ|威力)\s*:?\s*(?:DB|ダメージ・?ボーナス|ダメボ)$/i; // complete: what follows is another thing
  // ダメージ | 1D3 , DB | +1D4 , 1D6+ | DB , 1D6 | +DB : one thing on two lines
  function goesOn(above, below) {
    const a = above.normalize("NFKC"), b = below.normalize("NFKC");
    if (/(?:ダメージ|威力)\s*:?$/.test(a)) return (DICE_START.test(b) || (!/の(?:ダメージ|威力)\s*:?$/.test(a) && /^(?:DB|ダメージ・?ボーナス|ダメボ)\s*(?:$|[、,。)])/i.test(b))) && !/d\d[^、,。]*$/i.test(a); // not 1d6のダメージ | 1d8 しっぽ
    if (/(?:DB|ダメージ・?ボーナス|ダメボ)\s*:?$/i.test(a)) {
      if (DAMAGE_DB.test(a)) return /^[+\-±−]\s*\d/.test(b);
      return !/\+\s*[^\s\d]+\s*:?$/.test(a) && /^(?:[+\-±−]?\s*(?:\d*d\d+|\d+(?![\d\s]*[匹人体]))|(?:なし|無し)$)/i.test(b);
    }
    return /d\d+\s*\+$/i.test(a) ? /^(?:\d|DB|ダメ)/i.test(b) : /d\d+$/i.test(a) && /^\+\s*(?:\d|DB|ダメ)/i.test(b);
  }

  // PDF copies break lines inside an item. Join them back. -> [{ line, text, raw }]
  function joinLines(rows) {
    const out = [];
    for (const row of rows) {
      const prev = out[out.length - 1];
      const t = row.text.trim();
      if (prev) {
        const p = prev.text;
        const short = t.length <= 2 && /^[ぁ-ヿ]+$/.test(t) && /[ぁ-ヿ]$/.test(p);
        if (/^[、,，]/.test(t) || short || (opens(p) > closes(p) && closes(t) > opens(t))) {
          prev.text = p + t; prev.raw.push(row.text); continue;                    // 、肩書き / スタ+ン / 〈こぶし+〉80
        }
        if (/[^\d\s%％。]$/.test(p) && !PROSE.test(p) && /^\d[\d ]*(?:[%％(（\s]|$)/.test(t) && !sectionOf(p.normalize("NFKC")) && !DAMAGE_DB.test(p.normalize("NFKC"))) {
          prev.text = p + " " + t; prev.raw.push(row.text); continue;              // 〈図書館〉 + 80
        }
        if (goesOn(p, t)) { prev.text = p + " " + t; prev.raw.push(row.text); continue; }
      }
      out.push({ line: row.line, text: t, raw: [row.text] });
    }
    return out;
  }

  // 7th edition: values of the other edition in brackets (30/12), or abilities like 50, 65, 80.
  function editionOf(text, abilities, skills) {
    if (/%\s*[(（]\s*\d+\s*[/／]\s*\d+/.test(text.normalize("NFKC"))) return 7;
    if (abilities.length >= 3 && abilities.filter(v => v > 20).length >= abilities.length * 0.75 && abilities.every(v => v % 5 === 0)) return 7;
    if (skills.some(s => /^(?:近接戦闘|射撃|手さばき|魅惑|威圧)/.test(s.label))) return 7;
    return 6;
  }

  // Sentences that are data all the same: 牙 40%、ダメージ 1D6。 / 〈回避〉 40。 / 触手 1D6+DB。 A DB in the others is a damage:
  // 命中すると 1D6+DB のダメージ -> { data, rest: the sentences that are not }
  const RATE = new RegExp(/^([^\d、。]{0,23}[^\d、。\sはがをにでともの約第])\s*\d{1,3}(?!\d*d\d)\s*(%?)\s*(?:\([^()]*\)\s*)*/.source
    + `(?=$|${/[、,。]/.source}|${/[\s:/|→⇒〈《<【〔[「『(]*/.source}(?:${/の?ダメ|(?:(?:威力|dmg|damage)\s*[:=]?\s*)?\d*d\d/.source}|${ABOUT_WORDS}))`, "i");
  const VERB = /^[ぁ-ゟ]+[うくぐすつぬぶむる]$/; // まとわりつく
  const nameLike = t => VERB.test(t) || (t.length <= 12 && !/.[はがをにと]|[でもの]$/.test(t));
  function isData(s, hasDice) {
    const rate = RATE.exec(rateFirst(s)) || RATE.exec(s.replace(/\([^()]*\)/g, " "));
    const dice = /^([^\d、。]+?)\s*\d*d\d+(?:\s*[+\-]\s*\d+)*\s*(?:\+\s*DB|\)?\s*。*$)|^([^\d、。]+?)の?(?:ダメージ|威力)\s*:?\s*\d*d\d/i.exec(s);
    if (rate) return !!rate[2] || SKILLS.has(baseKey(rate[1].replace(BRACKETS, ""))) || (hasDice ? nameLike(rate[1]) : VERB.test(rate[1]));
    return DAMAGE_FIRST.test(s) || (!!dice && nameLike((dice[1] || dice[2]).replace(/[^\p{L}\p{N}]*(?:ダメージ|威力)?[^\p{L}\p{N}]*$/u, "")));
  }
  function cutProse(text) {
    const data = [], rest = [];
    for (const s of text.match(/[^。]+。*/g) || []) {
      if (isData(s.trim(), /d\d/i.test(text))) { data.push(s); continue; }
      rest.push(s.trim());
      for (const d of s.match(EVERY_DICE_DB) || []) data.push("dmg " + d);
    }
    return { data: data.join(" , "), rest };
  }

  // 「いらっしゃい」「また来たのかい」: each of them is a line of its own
  const speeches = text => /^(?:「[^「」]*」\s*){2,}$/.test(text) ? text.match(/「[^「」]*」/g) : [text];

  const ALONE_TO = new RegExp(`^\\s*(?:$|${/[、,。\/|(]|・?\s*/.source}(?:${ABOUT_WORDS}|${HANDS}))`, "i"); // behind the dice: 1D10、… , 1D10 射程 15m
  const BEHIND_NOTE = /^([^\s()]*d\d+[^()]*\([^()]*\))\s*(?=[^\s\d、,。()]+[\s:]*\d+\s*(?:$|[%、,/|(]|\d*d\d))/i; // 1D10+DB(両手) 回避 40
  const BEHIND_HANDS = new RegExp(`(\\s${HANDS})\\s+(?=[^\\s\\d${/、,。()/.source}]+[\\s:]*\\d)`, "g"); // 1D10+DB 両手 回避 40
  const HEAD_END = new RegExp(`(?:${/[、,。|]|\/(?!\s*\d)|・/.source}(?=\\s*${HANDS}))${OUTSIDE}`);
  const twoHp = s => { const n = (s.match(/耐\s*久/g) || []).length; return n > 1 || (n > 0 && /HP|ヒットポイント|体力/i.test(s)); };

  // かぎ爪ダメージ / かぎ爪ダメージ（拘束）, in the page's language
  const damageLabel = (label, note) => (note ? tr("{label}ダメージ（{note}）", { label, note }) : tr("{label}ダメージ", { label })).trim();

  // hints, noDb: the messages, and the NPCs whose DB nothing tells, are added to these
  // own: has the NPC an HP besides the 耐久力 behind an attack? Read once to see
  function readBlock(rows, o, labelsOut, hints, noDb, own) {
    if (own == null) own = twoHp(rows.map(r => r.text).join("\n").normalize("NFKC")) && readBlock(rows, o, new Map(), [], [], false).ownHp;
    const lines = joinLines(rows);
    const c = {
      line: rows[0].line, name: "", memo: "", initiative: null, externalUrl: "", commands: "", color: "", size: null,
      secret: null, invisible: null, hideStatus: null, status: [], params: [], faces: [], source: [],
    };
    const skills = [], explicit = [], speech = [], memo = [], prose = [];
    const weapons = []; // damages listed apart
    const times = new Map(); // how often HP, STR ... are given: more than once when several NPCs are joined
    let count = 1, section = "stats", weapon = "", lastSkill = null;
    let oneSkillAt = -1, title = { at: -1, text: "" }; // the last line with just one attack, and the last one that is nothing but a word
    let db = null, without = false; // the value of DB, "DB なし"
    let aboutWeapon = false; // the line above ends with an attack, or with what is told about it
    // read: what came out of the line, keys: the label each of them came from (to choose its kind again)
    const source = (l, state, read, keys) => c.source.push({ line: l.line, text: l.raw.join("\n"), state, read: (read || []).map(noAlone), keys: keys || [] });

    lines.forEach((l, idx) => {
      const nfkc = l.text.normalize("NFKC");
      // name
      if (idx === 0) {
        const sec = sectionOf(nfkc);
        const first = prepare(nfkc).text.split(" ")[0] || "";
        const restore0 = prepare(nfkc);
        const firstWord = restoreWith(restore0.prot)(first);
        const statFirst = !/^(?:名前|name)\s*:/i.test(nfkc) && (CANON.has(key(firstWord)) || SKILLS.has(baseKey(firstWord)));
        if (!sec && !statFirst) {
          const h = headingOf(nfkc);
          c.name = h.name;
          count = h.count;
          if (o.proseToMemo) memo.push(...h.extra);
          source(l, "name", [tr("名前: {name}", { name: h.name }) + (h.count > 1 ? ` ×${h.count}` : "")]);
          return;
        }
        hints.push(tr("{line} 行目からの NPC に名前がありません。最初の行に名前を書いてください。", { line: l.line }));
      }
      // メモ: / 差分: / URL: / パレット: / 台詞: (立ち絵: is passed over: images cannot be pasted)
      const tagged = /^(メモ|memo|立ち絵|画像|差分|faces?|url|参照url|パレット|チャットパレット|コマンド|台詞|セリフ|せりふ|speech|대사)\s*:\s*(.+)$/i.exec(nfkc);
      if (tagged) {
        const k = key(tagged[1]);
        // what is said goes to the chat as it was written (！ stays ！)
        const v = W.tags.speech.includes(k) ? l.text.replace(/^[^:：]*[:：]\s*/, "").trim() : tagged[2].trim();
        if (W.tags.image.includes(k)) { source(l, "skip"); return; }
        if (W.tags.memo.includes(k)) memo.push(v);
        else if (W.tags.face.includes(k)) c.faces.push(...splitFaces(v));
        else if (W.tags.url.includes(k)) c.externalUrl = v;
        else if (W.tags.speech.includes(k)) speech.push(...speeches(v));
        else explicit.push(v);
        source(l, "read", [`${tagged[1]}: ${v}`]);
        return;
      }
      if (/^https?:\/\/\S+$/.test(nfkc)) { c.externalUrl = nfkc; source(l, "read", [tr("参照 URL")]); return; }
      let text = nfkc, open = aboutWeapon, within = false;
      aboutWeapon = false;
      const sec = sectionOf(nfkc);
      if (sec) {
        const none = NOTHING.test(sec.rest); // 呪文: なし opens nothing: what follows is read
        section = none ? "stats" : sec.kind;
        weapon = "";
        if (!sec.rest) { source(l, "section"); return; }
        text = none ? sec.rest.replace(NOTHING, "") : sec.rest;
        if (!text) { source(l, "skip"); return; }
      }
      if (section === "memo") { memo.push(text); source(l, "read", [tr("メモ")]); return; }
      if (section === "speech") {
        const said = speeches(sec ? text : l.text);
        speech.push(...said);
        source(l, "read", said.map(t => tr("パレット: {command}", { command: t })));
        return;
      }
      const plain = text; // for the memo, as it was written
      text = tidyLine(text).replace(MARKS, "");
      // DB +1D4 or こぶし 50% 1D3+DB: the spells and remarks are over
      if (section === "text" && (DB_GIVEN.test(text) || (DICE_DB.test(text) && (RATE.exec(text) || [])[2]))) section = "stats";
      const remark = section === "text" || /^[#※]/.test(plain); // only a damage with a DB is taken out of these
      if (remark && (/^#/.test(plain) || !DICE_DB.test(text))) { prose.push(plain); source(l, "skip"); return; }
      if (section !== "palette" && SAN_LOSS.test(text)) {
        text = text.replace(SAN_LOSS, " ").trim();
        if (!/[\p{L}\p{N}]/u.test(text)) { prose.push(plain); source(l, "skip"); return; }
      }
      if (saysNoDb(text)) without = true;
      const often = section === "palette" ? text : dropOften(text);
      const word = section !== "palette" && (HANDS_ONLY.test(often) || (often !== text && !/[\p{L}\p{N}]/u.test(often)) || (ABOUT.test(often) && !/\d/.test(often))); // 両手 , 1R2回攻撃 , 射程タッチ
      text = often;
      if (word || ABOUT.test(text)) { // こぶし / 射程: タッチ / ダメージ 1D3+DB
        if (title.at === idx - 1) title.at = idx;
        if (oneSkillAt === idx - 1) oneSkillAt = idx;
      }
      if (word) { aboutWeapon = open; if (section !== "weapons") prose.push(plain); source(l, "skip"); return; }
      const above = lastSkill && !lastSkill.damage && title.at !== idx - 1 ? lastSkill : null; // waits for its damage
      // the damage of the skill above: 1d6のダメージ, or 1D3+DB when that line has one attack
      const dice = DICE_START.test(text) ? DICE.exec(text)[0] : "", behind = text.slice(dice.length);
      const alone = ALONE_TO.test(behind) && !/d100$/i.test(dice), withDbDice = alone && /DB/i.test(dice);
      const damageLine = dice && lastSkill && !lastSkill.damage && !/【/.test(text) && (/ダメージ|威力/.test(text) || (oneSkillAt === idx - 1 && alone));
      // the damage of a weapon or word above, or nobody's
      const apart = dice && !damageLine && !/【/.test(text) && (/^\s*の(?:ダメージ|威力)|^ダメージ/.test(behind) || (alone && weapon) || (withDbDice && title.at === idx - 1));
      // commands written in the scenario: CCB<=45 しっぽ / sCCB<=40 【キック】 sCCB<=35 【回避】 1d6 【…】
      if (section === "palette" || (!damageLine && !apart && (COMMAND.test(text) || /<=/.test(text)))) {
        const [, times, all] = /^((?:(?:x|rep|repeat)\d+\s+)?)(.*)$/i.exec(joinDb(COMMAND.test(text) ? plain.replace(MARKS, "") : plain)); // x2 1d6 【…】 is one roll
        const cmds = all.split(/\s+(?=s?(?:CCB?|RESB?|CBRB?)\s*(?:<=|\()|s?\d*[dD]\d+(?:[+\-*/](?:\d*d?\d+|DB)|[+\-*/]?\{DB\})*\s*[【[(])/i)
          .map(t => t.trim()).filter(Boolean).map(t => /【/.test(t) ? t : t.replace(/^(\S+)\s+(.+)$/, `$1 ${LB}$2${RB}`))
          .map((t, i) => bindDb(i ? t : times + t, "{DB}"));
        explicit.push(...cmds);
        source(l, "read", cmds.map(t => tr("パレット: {command}", { command: t })));
        return;
      }
      if (damageLine || (lastSkill && /^(?:もしくは|または|or)\s*\d*[dD]\d+/i.test(text))) { // 1d6のダメージ (on its own line)
        const alt = !damageLine;
        const [told1, ...others] = text.replace(/^(?:もしくは|または|or)\s*/i, "").replace(ABOUT_NEXT, " , ").replace(BEHIND_NOTE, "$1 , ").replace(BEHIND_HANDS, "$1 , ").split(HEAD_END), head = told1.split(/[、,。|]|\/(?!\s*\d)/)[0];
        const more = others.filter(t => ABOUT.test(t.trim()) ? section !== "weapons" : /\d/.test(t)); // 1D3+DB、射程 3m、回避 40
        open = aboutWeapon = within = true;
        const p = prepare(head);
        const [tok, ...rest] = p.text.split(" ");
        const item = { damage: "", note: "" };
        const told = setDamage(item, tok, restoreWith(p.prot));
        // もしくは1D6+DB（肉切りナイフ使用時）: the note in brackets says when
        const note = rest.find(t => t.length === 1 && p.prot[t.charCodeAt(0) - PROT] && p.prot[t.charCodeAt(0) - PROT].paren);
        if (note && !item.note) item.note = p.prot[note.charCodeAt(0) - PROT].text.replace(/^\(|\)$/g, "");
        if (alt) (lastSkill.alts = lastSkill.alts || []).push(item); else Object.assign(lastSkill, item);
        if (told) more.unshift("DB " + told); // 1D3+DB(+1D4)
        if (!more.length) { source(l, "read", [tr("{label}のダメージ {damage}", { label: lastSkill.label, damage: diceOf(item) })]); return; }
        text = more.join(" , ");
      }
      if (/^(?:もしくは|または|or)\s*\d*d\d/i.test(text)) text = text.replace(/^\D+/, "dmg "); // nobody's
      // (ダメージ1d8/ 装弾数6 /…) or (1D3+DB) under a skill
      if (/^[(（][^)）]*[)）]\s*。?\s*$/.test(text) && section !== "weapons" && !DB_NOTE.test(text)) {
        const told = damageIn(text.replace(/\s*。?\s*$/, ""));
        if (told && above) { setDice(above, told); aboutWeapon = true; source(l, "read", [tr("{label}のダメージ {damage}", { label: above.label, damage: told })]); return; }
        if (!told) { aboutWeapon = open; source(l, "skip"); return; }
      }
      let p = prepare(text);
      const [first, second] = p.text.split(" "), firstWord = restoreWith(p.prot)(first || "");
      // 杖 / ダメージ1D6 ＋ DB、長さ… , ナイフ 1D4+DB. What has a value of its own is read as ever: こぶし 50 1D3 , 回避 40 , STR 13
      const valued = /%|％/.test(l.text) || DB_GIVEN.test(text) || /^[^\d\s]+\s*\d{1,3}\s*[\s、,]\s*(?:ダメージ\s*:?\s*)?\d*d\d/i.test(text)
        || (NUM.test(second || "") && !hurts(firstWord) && !ABOUT.test(firstWord));
      if (section === "weapons" && !valued) {
        if (/。/.test(text)) { // 日本刀 1D10+DB。 but not 1D6 ターンで止まる。
          const { data, rest } = cutProse(text);
          prose.push(...rest);
          if (!data) { source(l, "skip"); return; }
          text = data;
        }
        const bare = t => t.replace(BRACKETS, "").replace(/\s+/g, "").replace(/^\(+|[(:。]+$/g, "");
        const parts = text.split(/[、,;|]/).filter(t => DICE_ANY.test(t) && (SAYS_DAMAGE.test(t) || !NO_DAMAGE.test(t))), read = []; // 日本刀 1D10+DB、ナイフ 1D4+DB
        if (!parts.length && ABOUT.test(text)) { source(l, "skip"); return; } // 日本刀 / 射程: タッチ / ダメージ…
        if (!parts.length) { weapon = bare(text); source(l, "read", [tr("武器: {name}", { name: weapon })]); return; }
        for (const part of parts) {
          const m = DAMAGE_IN.exec(part) || DICE_ANY.exec(part), damage = m[1].replace(/\s+/g, ""), before = bare(part.slice(0, m.index));
          const label = DAMAGE_IN.test(part) && /^$|[\d:]|[両片]手|タッチ|射程|回数|攻撃|装弾|耐久|時$|の$/.test(before) ? weapon || before : before || weapon;
          const w = label || !above || above.damage ? { label, value: null, damage: "", note: "" } : above;
          setDice(w, damage);
          if (w !== above) weapons.push(w);
          read.push(label ? tr("{label}のダメージ {damage}", { label, damage }) : `${damageLabel(w.label, "")} ${damage}`);
          weapon = "";
        }
        source(l, "read", read);
        return;
      }
      // one word: the name of what follows (かぎ爪 / ダメージ 1D6+DB)
      if (/^[^\s\d。、,:]{1,16}$/.test(text) && /\p{L}/u.test(text) && !/^呪文|なし$/.test(text)) {
        title = { at: idx, text: text.replace(BRACKETS, "").replace(/^\((.*?)\)?$/, "$1") };
        prose.push(plain);
        source(l, "skip");
        return;
      }
      if (remark || (PROSE.test(p.text.replace(/[-]/g, "")) && !CANON.has(key(firstWord)))) {
        const { data, rest } = cutProse(text);
        if (!data) { prose.push(plain); source(l, "skip"); return; }
        prose.push(...rest);
        p = prepare(data);
      }
      const { items, leftover, stopped } = readItems(p.text, p.prot, above, label => c.status.concat(c.params).some(x => x.label === label), open);
      // what follows a spell is its description, not data that was missed
      if (stopped) prose.push(leftover.pop());
      const now = !!(above && above.damage);                                       // the damage of the skill above was in this line
      aboutWeapon = weaponHp(items, open || now, section === "weapons", within || (now && DAMAGE_FIRST.test(text)));
      const read = [], keys = [];
      let attacks = 0, used = false;
      if (above && above.damage) { used = true; read.push(tr("{label}のダメージ {damage}", { label: above.label, damage: diceOf(above) })); keys.push(""); }
      for (const it of items) {
        if (it.quiet) continue;
        if (!it.label) { // a damage alone: the word on the line above may be its name
          const s = { label: title.at === idx - 1 ? title.text : "", value: null, damage: it.damage, note: it.note, alts: it.alts };
          used = true;
          skills.push(s);
          lastSkill = s;
          read.push(s.label ? tr("{label}のダメージ {damage}", { label: s.label, damage: diceOf(s) }) : `${damageLabel("", s.note)} ${diceOf(s)}`);
          keys.push("");
          continue;
        }
        const weapon = it.weapon === "sure" || (!!it.weapon && own);
        const k = weapon ? WEAPON_HP : key(it.label), known = weapon ? null : CANON.get(k), auto = weapon ? "ignore" : kindOf(it);
        const kind = (o.labels && o.labels[k]) || auto;
        const label = weapon ? tr("武器の耐久力") : known ? known.label : it.label.replace(/:/g, FULL_COLON);
        // written: as the scenario wrote it (耐久力), label: what it becomes (HP)
        const entry = labelsOut.get(k) || { label, written: weapon ? label : it.label, key: k, auto, kind, known: !!known || weapon || ABOUT.test(it.label) || SKILLS.has(baseKey(it.label)), count: 0 };
        entry.count++;
        labelsOut.set(k, entry);
        keys.push(k);   // one for each read.push() below
        const dbBefore = db; // told with every damage: 1D3+DB(+1D4)
        if (label === "DB") db = normDb(it.raw);
        if (label === "HP" && !it.weapon) c.ownHp = true;
        if (kind !== "ignore" || auto !== "ignore") used = true;
        if (kind === "ignore") { read.push(tr("（使わない）{label}", { label })); continue; }
        if (it.damage && kind !== "skill") skills.push({ label, value: null, damage: it.damage, note: it.note, alts: it.alts }); // chosen to be a parameter
        if (kind === "initiative") { c.initiative = it.value; read.push(tr("イニシアチブ {value}", { value: it.value })); continue; }
        if (known && kind !== "skill" && !(label === "DB" && dbBefore === db)) times.set(label, (times.get(label) || 0) + 1);
        if (kind === "status") {
          const s = { label, value: it.value == null ? 0 : it.value, max: it.max == null ? (it.value == null ? 0 : it.value) : it.max };
          const at = c.status.findIndex(x => x.label === label);
          if (at >= 0) c.status[at] = s; else c.status.push(s);
          read.push(`${label} ${s.value}${s.max !== s.value ? "/" + s.max : ""}`);
        } else if (kind === "param") {
          const value = label === "DB" ? db : it.value == null || it.about || /^[+\-]/.test(it.raw) ? it.raw : String(it.value);
          const at = c.params.findIndex(x => x.label === label);
          if (at >= 0) c.params[at].value = value; else c.params.push({ label, value });
          read.push(`${label} ${value}`);
        } else {
          const s = { label, value: it.value, damage: it.damage, note: it.note, alts: it.alts };
          if (it.value == null && !it.damage) setDice(s, it.raw);                  // chosen: ショットガン 4D6/2D6/1D6
          skills.push(s);
          if (hurts(label)) { lastSkill = s; attacks++; }
          read.push(label + (s.value == null ? "" : " " + s.value) + (s.damage ? tr("（ダメージ {damage}）", { damage: diceOf(s) }) : ""));
        }
      }
      if (attacks === 1) oneSkillAt = idx;
      const unread = leftover.filter(hasDigit);
      source(l, unread.length ? (read.length ? "partial" : "unread") : read.length ? "read" : "skip", read.concat(unread.map(t => `⚠${t}`)), keys); // ⚠ marks what was not read
      if (!used && !unread.length) prose.push(plain);
    });

    // Damages listed apart: 日本刀 90% + 武器: 日本刀 / ダメージ1D10+DB. Without a skill of that name they stay lines of their own.
    skills.push(...weapons);
    for (const w of skills.filter(s => s.value == null && s.label)) {
      const same = skills.filter(s => s.value != null && baseKey(s.label) === baseKey(w.label)), open = same.filter(s => !s.damage);
      for (const s of open) Object.assign(s, { damage: w.damage, note: w.note, alts: w.alts });
      if (open.length || same.some(s => s.damage === w.damage)) skills.splice(skills.indexOf(w), 1);
    }
    dexAsInitiative(c);
    const abilities = c.params.filter(p => ABILITIES.includes(p.label)).map(p => number(p.value)).filter(v => v != null);
    c.edition = editionOf(rows.map(r => r.text).join("\n"), abilities, skills);
    let prefix = o.roll in ROLLS && o.roll !== "auto" ? ROLLS[o.roll] : c.edition === 7 ? ROLLS.cc : ROLLS.ccb;
    if (prefix && o.secretRoll) prefix = "s" + prefix;
    // what the scenario already wrote as commands is not written twice (1D3 【こぶし】 is the damage: the skill is still to come)
    const written = new Set();
    const rolled = new Set(); // and neither is a damage: 1D4{DB}ナイフ
    for (const t of explicit) {
      const m = /【([^】]+)】/.exec(t);
      if (m && (/<=/.test(t) || !/^s?\d*d(?!100\b)\d/i.test(t))) written.add(key(m[1]));
      else if (m) rolled.add(key(tidyDb(t.split(/\s/)[0]) + m[1]).replace(/ダメージ$/, ""));
    }
    const damages = explicit.some(t => !/<=/.test(t) && /^(?:\w+\s+)?s?\d*d(?!100\b)\d/i.test(t)); // the scenario wrote those as well
    const palette = [];
    for (const s of skills) {
      const has = written.has(key(s.label));
      if ((has && damages) || (s.value == null && rolled.has(key(s.damage + s.label)))) continue;
      if (s.value == null || has) { /* only a damage */ }
      else if (prefix) palette.push(`${prefix}${s.value} ${LB}${s.label}${RB}`);
      else c.params.push({ label: s.label, value: String(s.value) });
      if (s.damage) palette.push(`${s.damage} ${LB}${damageLabel(s.label, s.note)}${RB}`);
      for (const a of s.alts || []) palette.push(`${a.damage} ${LB}${damageLabel(s.label, a.note)}${RB}`);
    }
    // chosen to be something else than a parameter: the value itself goes into the damage
    const param = !Object.keys(o.labels || {}).some(k => isDb(k) && o.labels[k] !== "param") || c.params.some(p => p.label === "DB");
    const { lines: rolls, missing } = withDb(c, palette.concat(explicit), { label: "DB", value: db == null && without ? "+0" : db, param });
    c.commands = rolls.concat(speech).join("\n");
    c.memo = memo.concat(o.proseToMemo ? prose.map(noAlone) : []).join("\n");
    c.count = count;

    const who = c.name || tr("{line} 行目からの NPC", { line: c.line });
    if (missing) noDb.push(who);
    const missed = c.source.filter(s => s.state === "partial" || s.state === "unread").map(s => s.line);
    if (missed.length) hints.push(tr("{who}: {lines} 行目に読めなかった数字があります。「ラベル 数字」（例: 目星 60）の形にすると読めます。", { who, lines: missed.slice(0, 4).join(", ") }));
    const [again, n] = [...times].reduce((most, x) => x[1] > most[1] ? x : most, ["", 1]);
    if (n > 1) hints.push(tr("{who}: {label} が {n} 回出てきます。何体ぶんかがつながっているときは、NPC の間に空行を入れてください。", { who, label: again, n }));
    if (!c.status.length && !c.params.length && !skills.length && !explicit.length && !speech.length && c.source.length > 1) hints.push(tr("{who}: 数値を読み取れませんでした。", { who }));
    return c;
  }

  // 黒い影 + A -> 黒い影A, Shadow + A -> Shadow A
  const numbered = (name, tail) => name + (/[A-Za-z0-9]$/.test(name) ? " " : "") + tail;
  const suffix = (i, n, style) => style === "number" || n > 26 ? String(i + 1) : String.fromCharCode(65 + i);

  /**
   * opts: { roll: "auto" | "ccb" | "cc" | "d100" | "none", secretRoll, suffix: "alpha" | "number",
   *         proseToMemo, labels: { <key(label)>: "skill" | "status" | "param" | "ignore" } }
   * -> { columns: [], chars, warnings, labels: [{ label, key, auto, kind, known, count }] }
   */
  function parseMemo(text, opts) {
    const o = Object.assign({ roll: "auto" }, opts || {});
    const warnings = [], chars = [], labels = new Map(), noDb = [];
    const blocks = [];
    let rows = [];
    String(text || "").replace(/\r\n?/g, "\n").split("\n").forEach((raw, i) => {
      if (raw.trim()) rows.push({ line: i + 1, text: raw });
      else if (rows.length) { blocks.push(rows); rows = []; }
    });
    if (rows.length) blocks.push(rows);
    for (const b of blocks) {
      const c = readBlock(b, o, labels, warnings, noDb);
      let n = c.count;
      delete c.count;
      delete c.ownHp;
      if (n > MAX_COPIES) { warnings.push(tr("{line} 行目「{name}」は {max} 体までにしました。", { line: c.line, name: c.name, max: MAX_COPIES })); n = MAX_COPIES; }
      if (n <= 1) { chars.push(c); continue; }
      for (let i = 0; i < n; i++) chars.push(Object.assign(JSON.parse(JSON.stringify(c)), { name: numbered(c.name, suffix(i, n, o.suffix)) }));
    }
    if (noDb.length) warnings.push(missingDb(noDb));
    return { columns: [], chars, warnings, labels: [...labels.values()] };
  }

  // ---------------------------------------------------------------- one NPC pasted after another
  //
  // A blank line ends an NPC, but one copied from a scenario comes without it: pasted right behind another NPC it
  // would be read as more of that one. gaps() gives the line breaks missing in front of the pasted text and behind it.
  // It is another NPC when it has a name, read alone, and gives something that the NPC it touches gives too (HP, STR,
  // 回避 ...). Anything else may be the rest of the same NPC, copied separately, and is left as it is.

  // What follows the damage in a line is about the weapon: ダメージ 1D8、長さ 1m、耐久力 12
  // (the word stays: an empty line would end the NPC)
  const ABOUT_WEAPON = /(ダメージ|威力)\s*:?\s*[+\-]?\d.*$/gm;
  const charsOf = text => parseMemo(text.normalize("NFKC").replace(ABOUT_WEAPON, "$1")).chars;
  const labelsOf = c => c.source.flatMap(l => l.keys).filter(k => k && k !== WEAPON_HP && (CANON.has(k) || !ABOUT.test(k))).map(k => CANON.has(k) ? CANON.get(k).label : k);

  function isAnother(above, below) {
    const blank = /\n\s*\n/; // only the two that touch are read
    const a = charsOf(above.trimEnd().split(blank).pop()).pop(), b = charsOf(below.trimStart().split(blank, 1)[0])[0];
    if (!a || !b || !b.name) return false;
    const given = new Set(labelsOf(a));
    return labelsOf(b).some(label => given.has(label));
  }

  // -> { front, back }: "", "\n" or "\n\n"
  function gaps(before, pasted, after) {
    const none = { front: "", back: "" };
    if (before.slice(before.lastIndexOf("\n") + 1).trim() && after.split("\n", 1)[0].trim()) return none; // put inside a line
    const missing = (above, below) => {
      if (!above.trim() || !below.trim()) return "";
      const between = above.slice(above.trimEnd().length) + below.slice(0, -below.trimStart().length);
      return "\n".repeat(Math.max(0, 3 - between.split("\n").length));
    };
    const front = missing(before, pasted), back = missing(pasted, after);
    // in the middle of an NPC: neither half may be told from what was pasted
    if ((front && !isAnother(before, pasted)) || (back && !isAnother(pasted, after))) return none;
    return { front, back };
  }

  // ---------------------------------------------------------------- pasted pieces
  //
  // What character sheet sites copy for CCFOLIA: {"kind":"character","data":{...}} (CCFOLIA's
  // Clipboard API, see piece.v1.js). Also read: an array of them, several of them one after another, and the
  // same wrapped in a string. Images are left out: CCFOLIA does not take them from outside.
  function parsePieces(text) {
    const found = [];
    const take = v => {
      if (typeof v === "string") { try { take(JSON.parse(v)); } catch (err) { /* not JSON */ } return; }
      if (Array.isArray(v)) { v.forEach(take); return; }
      if (v && typeof v === "object" && v.kind === "character" && v.data && typeof v.data === "object") found.push(v.data);
    };
    const s = String(text || "").trim();
    try { take(JSON.parse(s)); } catch (err) {
      // several objects one after another: cut at the top-level braces
      let depth = 0, start = -1, inString = false;
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (inString) { if (ch === "\\") i++; else if (ch === '"') inString = false; continue; }
        if (ch === '"') inString = true;
        else if (ch === "{") { if (depth++ === 0) start = i; }
        else if (ch === "}" && depth > 0 && --depth === 0) { try { take(JSON.parse(s.slice(start, i + 1))); } catch (e) { /* skip */ } }
      }
    }
    const str = v => typeof v === "string" ? v : "";
    return found.map(d => ({
      line: "⧉", name: str(d.name), memo: str(d.memo), initiative: number(d.initiative), externalUrl: str(d.externalUrl), commands: str(d.commands),
      color: /^#[0-9a-f]{6}$/i.test(str(d.color)) ? d.color : "", size: typeof d.width === "number" ? d.width : null,
      secret: typeof d.secret === "boolean" ? d.secret : null, invisible: typeof d.invisible === "boolean" ? d.invisible : null,
      hideStatus: typeof d.hideStatus === "boolean" ? d.hideStatus : null,
      status: (Array.isArray(d.status) ? d.status : []).filter(x => x && typeof x === "object")
        .map(x => ({ label: String(x.label == null ? "" : x.label), value: number(x.value) || 0, max: number(x.max) || 0 })),
      params: (Array.isArray(d.params) ? d.params : []).filter(x => x && typeof x === "object")
        .map(x => ({ label: String(x.label == null ? "" : x.label), value: String(x.value == null ? "" : x.value) })),
      faces: (Array.isArray(d.faces) ? d.faces : []).map(x => str(x && x.label).trim()).filter(Boolean),
    }));
  }

  root.NpcParse = { parse, parseMemo, gaps, parsePieces, split, delimiterOf, splitFaces, numbered, listText, key, KINDS, number, ROLLS };
})(typeof window !== "undefined" ? window : globalThis);
