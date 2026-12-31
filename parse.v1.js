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

  // What differs between writers in one shape (NFKC is done).
  // In what is rolled: 1D3 + ダメージボーナス -> 1D3+DB , {ダメボ} -> {DB}
  const joinDb = s => s
    .replace(/((?:\d*d\d+|\d+)(?:\s*[+\-*]\s*(?:\d*d\d+|\d+))*)\s*\+\s*(?:DB(?!\w)|ダメージ・?ボーナス|ダメボ)/gi,
      (all, roll) => /d/i.test(roll) ? roll.replace(/\s+/g, "") + "+DB" : all)
    .replace(/\{\s*(?:DB|ダメージ・?ボーナス|ダメボ)\s*\}/gi, "{DB}");
  // Everywhere else too: 1D3{DB} -> 1D3+DB , DB(ダメージボーナス) -> DB , DB(+1D4) -> DB +1D4 , DB:−1D4 and DB ± 0 -> DB:-1D4
  // and DB +0 , DB:- -> DB なし
  const tidyDb = s => joinDb(s)
    .replace(/([\d)])\s*\+?\s*\{DB\}/g, "$1+DB")
    .replace(/(DB|ダメージ・?ボーナス|ダメボ)\s*\(\s*(?:DB|ダメージ・?ボーナス|ダメボ)\s*\)/gi, "$1")
    .replace(/(^|[^+])(DB|ダメージ・?ボーナス|ダメボ)\s*\(\s*([^()\s]*\d)\s*\)/gi, "$1$2 $3")
    .replace(/(^|[^+])(DB|ダメージ・?ボーナス|ダメボ)(\s*[:=]?\s*)([+±]\s*|[-‐-–−])(?=\d)/gi,
      (all, before, name, between, sign) => before + name + between + (/[+±]/.test(sign) ? "+" : "-"))
    .replace(/(^|[^+])(DB|ダメージ・?ボーナス|ダメボ)\s*[:=]?\s*(?:無し?|none|[-‐-―−─ー]+)(?=$|[\s、,/|;)])(?!\s*[+-]?\d)/gi, `$1$2 ${W.none}`);
  const DB_GIVEN = /^(?:DB|ダメージ・?ボーナス|ダメボ)\s*[:=]?\s*[+\-]?\d/i;
  // "DB なし" of the piece. Behind dice or in brackets it is about a weapon: 拳銃 1D10、DBなし
  const saysNoDb = s => /^(?:(?!\dd\d).)*?(?:DB|ボーナス|ダメボ)\s*[:=]?\s*なし/i.test(s.replace(/\([^()]*\)/g, " "));

  // 1d4 -> +1d4 , ±0 -> +0 , なし -> +0 , +1d4(+1) -> +1d4 (the build)
  function normDb(v) {
    const t = String(v).normalize("NFKC").replace(/\s+/g, "").replace(/^±/, "+").replace(/^[‐-–−]/, "-").replace(/(?:\([+\-]?|[+\-])\d+\)$/, "");
    return /^(?:なし|無し?|none|[-―─ー]+)$/i.test(t) ? "+0" : /^[+\-]/.test(t) ? t : "+" + t;
  }

  // 1D3+DB 【こぶし】 -> 1D3{DB} 【こぶし】: only what is rolled. The name stays as it was written, with a space in front.
  const ROLLED = /^(?:(?:x|rep|repeat)\d+\s+)?s?[+\-]?[\dd(][\dd+\-*/()]*$/i;
  function bindDb(line, ref) {
    const at = line.indexOf(LB), head = tidyDb((at < 0 ? line : line.slice(0, at)).normalize("NFKC"));
    const m = /^\s*(.*?)\+DB(?!\w)/i.exec(head);
    if (!m || !ROLLED.test(m[1])) return line;
    const rest = head.slice(m[0].length) + (at < 0 ? "" : line.slice(at));
    const more = /^(?:[+\-*/<>=()\d]|d(?=\d)|\{[^{}]*\})*/i.exec(rest)[0].replace(/[^\d)}]+$/, ""); // 1D3+DB+1 , (1D3+DB)*2
    return m[1] + ref + more + rest.slice(more.length).replace(/^(?=\S)/, " ");
  }

  // db: { label, value: null when nothing tells it, param: false when it is not to be a parameter }
  // -> { lines, missing: the damage needs a DB that nothing told }
  function withDb(c, lines, db) {
    const ref = `{${db.label}}`, bound = lines.map(t => bindDb(t, ref));
    if (!bound.some(t => t.includes(ref))) return { lines: bound, missing: false };
    if (!db.param) return { lines: bound.map(t => t.split(ref).join(db.value || "")), missing: false };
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
  const MARKS = /^[■□◆◇●○▼▽★☆◎§・\s]+/;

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
  const DICE_START = /^[+\-]?\d*[dD]\d+/;
  const DICE = /^[+\-]?(?:\d*[dD]\d+|\d+)(?:[+\-*/](?:\d*[dD]\d+|\d+|DB|db|\{DB\}))*/;
  const DAMAGE_WORD = /^(?:の?ダメージ|威力|dmg|ダメ)$/i;
  const DB_GLUED = /^(DB|ダメージ・?ボーナス|ダメボ)([+\-]\d.*)$/i;
  const DAMAGE_IN = /ダメージ\s*[:：]?\s*([+\-]?\d*[dD]\d+(?:\s*[+\-]\s*(?:\d*[dD]\d+|\d+|DB))*)/i; // ダメージ: 1D10 + DB, inside other text

  // NFKC, then everything that differs between writers is made one shape. -> { text, prot }
  function prepare(line) {
    const prot = [];
    const keep = (text, paren) => String.fromCharCode(PROT + prot.push({ text, paren }) - 1);
    let s = line.normalize("NFKC").replace(/±/g, "+");
    // labels in brackets: 〈回避〉 《芸術:ギター》 【かみつく】 <キック> 〔呪文:深淵の息〕
    s = s.replace(/[〈《<【〔[「『]([^〈《<【〔[「『〉》>】〕\]」』]{1,40})[〉》>】〕\]」』]/g, (all, t) => ` ${keep(t.trim(), false)} `);
    // brackets that belong to a label: 芸術(魔術) 射撃(32口径拳銃) ; notes: (絶命時に発動する)
    s = s.replace(/\(([^()]*[^\d\s/()%.+\-][^()]*)\)/g, all => keep(all, true));
    s = s.replace(/※\s*\d+/g, " ");                                                        // 99%※2
    s = s.replace(/\b([A-Z])\s+([A-Z]{2})\b/g, (all, a, b) => JOINABLE.has(a + b) ? a + b : all); // D EX
    s = s.replace(/(^|[^\d])(\d(?: \d)+)(?!\d)/g, (all, pre, d) => pre + d.replace(/ /g, ""));      // 7 5
    s = s.replace(/\s*\(\s*[\d\s/]*\)?/g, " ");                     // 12(60) 60(30/12) (1 0 : the other edition
    // paired labels: STR/DEX 60/50 , STR / CON | 80 / 65 , DB/ビルド +1D4/1
    s = s.replace(/((?:[A-Za-z]{2,4}|[^\s\d,/:=|]{1,6})(?:\s*\/\s*(?:[A-Za-z]{2,4}|[^\s\d,/:=|]{1,6}))+)\s*[:=|]?\s*([+\-]?\d+(?:[dD]\d+)?(?:\s*\/\s*[+\-]?\d+(?:[dD]\d+)?)+)/g,
      (all, labels, values) => {
        const ls = labels.split(/\s*\/\s*/), vs = values.split(/\s*\/\s*/);
        return ls.length === vs.length ? ls.map((l, i) => `${l} ${vs[i]}`).join(" , ") : all;
      });
    s = s.replace(/(成功率|成功値|技能値|確率)/g, " ").replace(/%/g, " ");
    for (let i = 0; i < 3; i++) s = s.replace(/(\d*[dD]\d+)\s*([+\-])\s*(?=\d|DB\b|db\b)/g, "$1$2");  // 1D10 + DB
    s = s.replace(/[、,|;]/g, " , ");
    s = s.replace(/\/(?!\s*[+\-]?\d)/g, " , ").replace(/([^\d\s])\s*\//g, "$1 , ");          // a slash between numbers is n/m
    s = s.replace(/([^\s\d:=])\s*[:=]\s*/g, "$1 ");                                           // HP:12
    s = s.replace(/([^\s\d.+\-*/(,dD])(?=\d)/g, "$1 ");                                         // STR12 (not 1d6)
    s = s.replace(/(\d)(?=[^\s\d.dD+\-*/),])/g, "$1 ");                                         // 99天文学
    return { text: s.replace(/\s+/g, " ").trim(), prot };
  }

  const restoreWith = prot => t => t.replace(/[-]/g, c => prot[c.charCodeAt(0) - PROT].text);

  function setDamage(item, token, restore) {
    const t = restore(token);
    const m = DICE.exec(t);
    item.damage = m[0];
    item.note = t.slice(m[0].length).replace(/^[+\s]+/, "").replace(/^の?ダメージ/, "").replace(/^[+\s]+/, "");
  }

  // -> { items: [{ label, value, max, raw, damage, note }], leftover: [text], stopped }
  function readItems(text, prot) {
    const restore = restoreWith(prot);
    const tokens = text.split(" ").filter(Boolean);
    const isNote = t => t.length === 1 && t.charCodeAt(0) >= PROT && prot[t.charCodeAt(0) - PROT] && prot[t.charCodeAt(0) - PROT].paren;
    const items = [], leftover = [];
    let label = [], last = null;
    const flush = () => { if (label.length) leftover.push(restore(label.join(" "))); label = []; };
    const after = (i, item) => { // damage right after a value: 1d6 / ダメージ 1d6 / 1d6のダメージ / (注)1d4ダメージ+拘束 / (ダメージ1d6)
      let k = i;
      if (tokens[k] && isNote(tokens[k])) {
        const m = DAMAGE_IN.exec(restore(tokens[k]));                              // (ダメージ1D6、対象はランダム)
        if (m) { item.damage = m[1].replace(/\s+/g, ""); return k + 1; }
        k++;
      }
      if (tokens[k] && DAMAGE_WORD.test(restore(tokens[k])) && tokens[k + 1] && DICE_START.test(tokens[k + 1])) k++;
      if (!tokens[k] || !DICE_START.test(tokens[k])) return i;
      setDamage(item, tokens[k], restore);
      k++;
      if (tokens[k] && /^の?ダメージ/.test(restore(tokens[k]))) {
        const rest = restore(tokens[k]).replace(/^の?ダメージ/, "").replace(/^[+\s]+/, "");
        if (rest) item.note = item.note ? item.note + " " + rest : rest;
        k++;
      }
      return k;
    };
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i], word = restore(t);
      if (t === "," || t === "/") { flush(); continue; }
      if (isNote(t) && !label.length) continue;
      if (/^呪文/.test(word) && !(tokens[i + 1] && NUM.test(tokens[i + 1]))) { // a spell and what it does
        flush();
        leftover.push(restore(tokens.slice(i).join(" ")));
        return { items, leftover, stopped: true };
      }
      if (word === W.none && label.length) { label = []; continue; }            // 装甲なし
      // DB+1D4: a label and its value. Right behind a skill it may be the damage (こぶし 50 DB+1D3): shown as not read
      const glued = !label.length && DB_GLUED.exec(t);
      if (glued && (!last || tokens[i - 1] === "," || CANON.has(key(last.label)))) { tokens.splice(i--, 1, glued[1], glued[2]); continue; }
      if (label.length && NUM.test(t)) {
        const [a, b] = t.split("/");
        const item = { label: restore(label.join(" ")).trim(), value: parseFloat(a), max: b == null ? null : parseFloat(b), raw: a, damage: "", note: "" };
        label = [];
        items.push(item);
        last = item;
        i = after(i + 1, item) - 1;
        continue;
      }
      if (DICE_START.test(t)) {
        const damageWord = label.length === 1 && DAMAGE_WORD.test(restore(label[0]));
        if (label.length && !damageWord) {                                       // DB 1d6
          items.push({ label: restore(label.join(" ")).trim(), value: null, max: null, raw: restore(t), damage: "", note: "" });
          label = [];
          continue;
        }
        if (last && !last.damage) { label = []; i = after(i, last) - 1; continue; } // ダメージ 1d6 / 1d6のダメージ
      }
      label.push(t);
    }
    flush();
    return { items, leftover, stopped: false };
  }

  // ---- lines of a block

  const COMMAND = /^(?:s?(?:CCB?|RESB?|CBRB?)\b|s?\d*[dD]\d+|choice|[:@])/i;
  const PROSE = /。|[ぁ-ゟ]{6,}/;
  const hasDigit = t => /\d/.test(t.normalize("NFKC"));
  const opens = t => (t.match(/[〈《<【〔[「『(（＜]/g) || []).length;
  const closes = t => (t.match(/[〉》>】〕\]」』)）＞]/g) || []).length;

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
        if (/[^\d\s%％。]$/.test(p) && !PROSE.test(p) && /^\d[\d ]*(?:[%％(（\s]|$)/.test(t) && !sectionOf(p.normalize("NFKC"))) {
          prev.text = p + " " + t; prev.raw.push(row.text); continue;              // 〈図書館〉 + 80
        }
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

  // 「いらっしゃい」「また来たのかい」: each of them is a line of its own
  const speeches = text => /^(?:「[^「」]*」\s*){2,}$/.test(text) ? text.match(/「[^「」]*」/g) : [text];

  // hints, noDb: the messages, and the NPCs whose DB nothing tells, are added to these
  function readBlock(rows, o, labelsOut, hints, noDb) {
    const lines = joinLines(rows);
    const c = {
      line: rows[0].line, name: "", memo: "", initiative: null, externalUrl: "", commands: "", color: "", size: null,
      secret: null, invisible: null, hideStatus: null, status: [], params: [], faces: [], source: [],
    };
    const skills = [], explicit = [], speech = [], memo = [], prose = [];
    const weaponDamage = new Map();
    const times = new Map(); // how often HP, STR ... are given: more than once when several NPCs are joined
    let count = 1, section = "stats", weapon = "", lastSkill = null;
    let oneSkillAt = -1, db = null, without = false; // the last line with just one skill, the value of DB, "DB なし"
    // read: what came out of the line, keys: the label each of them came from (to choose its kind again)
    const source = (l, state, read, keys) => c.source.push({ line: l.line, text: l.raw.join("\n"), state, read: read || [], keys: keys || [] });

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
      let text = nfkc;
      const sec = sectionOf(nfkc);
      if (sec) {
        section = sec.kind;
        weapon = "";
        if (!sec.rest) { source(l, "section"); return; }
        text = sec.rest;
      }
      if (section === "memo") { memo.push(text); source(l, "read", [tr("メモ")]); return; }
      if (section === "speech") {
        const said = speeches(sec ? text : l.text);
        speech.push(...said);
        source(l, "read", said.map(t => tr("パレット: {command}", { command: t })));
        return;
      }
      if (section === "text" || /^[#※]/.test(text)) { prose.push(text); source(l, "skip"); return; }
      const plain = text; // for the memo, as it was written
      text = tidyDb(text);
      if (saysNoDb(text)) without = true;
      // the damage of the skill above: 1d6のダメージ, or 1D3+DB and nothing else when that line has one skill
      const whole = DICE.exec(text);
      const damageLine = DICE_START.test(text) && lastSkill && !lastSkill.damage && !/【/.test(text)
        && (/ダメージ|威力/.test(text) || (oneSkillAt === idx - 1 && /DB/i.test(text) && whole[0] === text));
      // commands written in the scenario: CCB<=45 しっぽ / sCCB<=40 【キック】 sCCB<=35 【回避】 1d6 【…】
      if (section === "palette" || (!damageLine && (COMMAND.test(text) || /<=/.test(text)))) {
        const [, times, all] = /^((?:(?:x|rep|repeat)\d+\s+)?)(.*)$/i.exec(joinDb(plain)); // x2 1d6 【…】 is one roll
        const cmds = all.split(/\s+(?=s?(?:CCB?|RESB?|CBRB?)\s*(?:<=|\()|s?\d*[dD]\d+(?:[+\-*/](?:\d*d?\d+|DB)|[+\-*/]?\{DB\})*\s*[【[(])/i)
          .map(t => t.trim()).filter(Boolean).map(t => /【/.test(t) ? t : t.replace(/^(\S+)\s+(.+)$/, `$1 ${LB}$2${RB}`))
          .map((t, i) => bindDb(i ? t : times + t, "{DB}"));
        explicit.push(...cmds);
        source(l, "read", cmds.map(t => tr("パレット: {command}", { command: t })));
        return;
      }
      if (damageLine || (lastSkill && /^(?:もしくは|または|or)\s*\d*[dD]\d+/i.test(text))) { // 1d6のダメージ (on its own line)
        const alt = !damageLine;
        const p = prepare(text.replace(/^(?:もしくは|または|or)\s*/i, ""));
        const [tok, ...rest] = p.text.split(" ");
        const item = { damage: "", note: "" };
        setDamage(item, tok, restoreWith(p.prot));
        // もしくは1D6+DB（肉切りナイフ使用時）: the note in brackets says when
        const note = rest.find(t => t.length === 1 && p.prot[t.charCodeAt(0) - PROT] && p.prot[t.charCodeAt(0) - PROT].paren);
        if (note && !item.note) item.note = p.prot[note.charCodeAt(0) - PROT].text.replace(/^\(|\)$/g, "");
        if (alt) (lastSkill.alts = lastSkill.alts || []).push(item); else Object.assign(lastSkill, item);
        source(l, "read", [tr("{label}のダメージ {damage}", { label: lastSkill.label, damage: item.damage })]);
        return;
      }
      // (ダメージ1d8/ 装弾数6 /…) under a weapon skill
      if (/^\s*[(（][^)）]*[)）]\s*$/.test(text) && section !== "weapons") {
        const m = DAMAGE_IN.exec(text);
        if (m && lastSkill && !lastSkill.damage) {
          lastSkill.damage = m[1].replace(/\s+/g, "");
          source(l, "read", [tr("{label}のダメージ {damage}", { label: lastSkill.label, damage: lastSkill.damage })]);
        } else source(l, "skip");
        return;
      }
      if (section === "weapons" && !/%|％/.test(l.text) && !DB_GIVEN.test(text)) { // 杖 / ダメージ1D6 ＋ DB、長さ…
        const m = DAMAGE_IN.exec(text);
        if (m && weapon) { weaponDamage.set(baseKey(weapon), m[1].replace(/\s+/g, "")); source(l, "read", [tr("{label}のダメージ {damage}", { label: weapon, damage: m[1].replace(/\s+/g, "") })]); }
        else if (!m) { weapon = text.replace(/[〈《<【〔「『〉》>】〕」』]/g, "").replace(/\s+/g, "").trim(); source(l, "read", [tr("武器: {name}", { name: weapon })]); }
        else source(l, "skip");
        return;
      }
      const p = prepare(text);
      const firstWord = restoreWith(p.prot)(p.text.split(" ")[0] || "");
      if (PROSE.test(p.text.replace(/[-]/g, "")) && !CANON.has(key(firstWord))) { prose.push(plain); source(l, "skip"); return; }
      const { items, leftover, stopped } = readItems(p.text, p.prot);
      // what follows a spell is its description, not data that was missed
      if (stopped) prose.push(leftover.pop());
      const read = [], keys = [], before = skills.length;
      for (const it of items) {
        const k = key(it.label), known = CANON.get(k);
        const auto = known ? known.kind : it.value == null ? "param" : it.max != null ? "status" : /[点値数]$/.test(it.label) ? "status" : "skill";
        const kind = (o.labels && o.labels[k]) || auto;
        const label = known ? known.label : it.label.replace(/:/g, FULL_COLON);
        // written: as the scenario wrote it (耐久力), label: what it becomes (HP)
        const entry = labelsOut.get(k) || { label, written: it.label, key: k, auto, kind, known: !!known || SKILLS.has(baseKey(it.label)), count: 0 };
        entry.count++;
        labelsOut.set(k, entry);
        keys.push(k);   // one for each read.push() below
        if (label === "DB") db = normDb(it.raw);
        if (kind === "ignore") { read.push(tr("（使わない）{label}", { label })); continue; }
        if (kind === "initiative") { c.initiative = it.value; read.push(tr("イニシアチブ {value}", { value: it.value })); continue; }
        if (known && kind !== "skill") times.set(label, (times.get(label) || 0) + 1);
        if (kind === "status") {
          const s = { label, value: it.value == null ? 0 : it.value, max: it.max == null ? (it.value == null ? 0 : it.value) : it.max };
          const at = c.status.findIndex(x => x.label === label);
          if (at >= 0) c.status[at] = s; else c.status.push(s);
          read.push(`${label} ${s.value}${s.max !== s.value ? "/" + s.max : ""}`);
        } else if (kind === "param") {
          const value = label === "DB" ? db : it.value == null || /^[+\-]/.test(it.raw) ? it.raw : String(it.value);
          const at = c.params.findIndex(x => x.label === label);
          if (at >= 0) c.params[at].value = value; else c.params.push({ label, value });
          read.push(`${label} ${value}`);
        } else {
          const s = { label, value: it.value == null ? 0 : it.value, damage: it.damage, note: it.note };
          skills.push(s);
          lastSkill = s;
          read.push(`${label} ${s.value}` + (s.damage ? tr("（ダメージ {damage}）", { damage: s.damage }) : ""));
        }
      }
      if (skills.length === before + 1) oneSkillAt = idx;
      const unread = leftover.filter(hasDigit);
      source(l, !items.length && !unread.length ? "skip" : unread.length ? (items.length ? "partial" : "unread") : "read", read.concat(unread.map(t => `⚠${t}`)), keys); // ⚠ marks what was not read
      if (!items.length && !unread.length) prose.push(plain);
    });

    // weapons listed apart: 日本刀 90% + 武器: 日本刀 / ダメージ1D10+DB
    for (const s of skills) if (!s.damage && weaponDamage.has(baseKey(s.label))) s.damage = weaponDamage.get(baseKey(s.label));
    dexAsInitiative(c);
    const abilities = c.params.filter(p => ABILITIES.includes(p.label)).map(p => number(p.value)).filter(v => v != null);
    c.edition = editionOf(rows.map(r => r.text).join("\n"), abilities, skills);
    let prefix = o.roll in ROLLS && o.roll !== "auto" ? ROLLS[o.roll] : c.edition === 7 ? ROLLS.cc : ROLLS.ccb;
    if (prefix && o.secretRoll) prefix = "s" + prefix;
    // what the scenario already wrote as commands is not written twice (1D3 【こぶし】 is the damage: the skill is still to come)
    const written = new Set();
    for (const t of explicit) { const m = /【([^】]+)】/.exec(t); if (m && (/<=/.test(t) || !/^s?\d*d(?!100\b)\d/i.test(t))) written.add(key(m[1])); }
    // 【かぎ爪ダメージ】 / 【かぎ爪ダメージ（拘束）】, in the page's language
    const damageLabel = (label, note) => note ? tr("{label}ダメージ（{note}）", { label, note }) : tr("{label}ダメージ", { label });
    const palette = [];
    for (const s of skills) {
      if (written.has(key(s.label))) continue;
      if (prefix) palette.push(`${prefix}${s.value} ${LB}${s.label}${RB}`);
      else c.params.push({ label: s.label, value: String(s.value) });
      if (s.damage) palette.push(`${s.damage} ${LB}${damageLabel(s.label, s.note)}${RB}`);
      for (const a of s.alts || []) palette.push(`${a.damage} ${LB}${damageLabel(s.label, a.note)}${RB}`);
    }
    // chosen to be something else than a parameter: the value itself goes into the damage
    const param = !Object.keys(o.labels || {}).some(k => isDb(k) && o.labels[k] !== "param") || c.params.some(p => p.label === "DB");
    const { lines: rolls, missing } = withDb(c, palette.concat(explicit), { label: "DB", value: db == null && without ? "+0" : db, param });
    c.commands = rolls.concat(speech).join("\n");
    c.memo = memo.concat(o.proseToMemo ? prose : []).join("\n");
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
  const labelsOf = c => c.source.flatMap(l => l.keys).map(k => CANON.has(k) ? CANON.get(k).label : k);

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
