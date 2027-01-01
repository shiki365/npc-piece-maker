// node _dev/test.js  - checks parse.v1.js, samples.v1.js and piece.v1.js without a browser.
"use strict";
const assert = require("assert");
require("../words.v1.js");
require("../samples.v1.js");
require("../parse.v1.js");
require("../piece.v1.js");
const P = globalThis.NpcParse, N = globalThis.NpcPiece, S = globalThis.NpcSamples;

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log("ok  " + name); };

test("tsv with quoted multi-line cells", () => {
  const text = '名前\tHP\tMP\tDEX\tチャットパレット\tメモ\nアリス\t10/12\t５\t60\t"CCB<=60 【回避】\n1d3 ""こぶし"""\t学生\n\nボブ\t14\t\t45\t\t\n';
  const { columns, chars, warnings } = P.parse(text);
  assert.deepStrictEqual(columns.map(c => c.kind), ["name", "status", "status", "param", "commands", "memo"]);
  assert.strictEqual(chars.length, 2);
  assert.deepStrictEqual(chars[0].status, [{ label: "HP", value: 10, max: 12 }, { label: "MP", value: 5, max: 5 }]);
  assert.deepStrictEqual(chars[0].params, [{ label: "DEX", value: "60" }]);
  assert.strictEqual(chars[0].commands, 'CCB<=60 【回避】\n1d3 "こぶし"');
  assert.strictEqual(chars[0].initiative, 60); // no column for it: the order of DEX, as in the notes
  assert.deepStrictEqual(chars[1].status, [{ label: "HP", value: 14, max: 14 }]);
  assert.strictEqual(chars[1].line, 4);
  assert.strictEqual(warnings.length, 0);
  assert.strictEqual(P.parse("名前\tDEX\tイニシアチブ\nA\t60\t5").chars[0].initiative, 5);
});

test("csv, prefixes, flags, colour, overrides", () => {
  const text = "name,ステータス:気力,パラメータ:HP,差分:笑顔,差分,盤面,立ち絵,色,サイズ,非公開,装甲\n"
    + "A,3/5,99,○,通常 怒り,○,a.png,#FF0000,6,○,2\nB,x,1,,,×,,red,big,×,";
  const r = P.parse(text, { "装甲": "status" });
  // images and the board are not something a pasted piece can carry: those columns are passed over
  assert.deepStrictEqual(r.columns.map(c => c.kind), ["name", "status", "param", "face", "face", "ignore", "ignore", "color", "size", "secret", "status"]);
  const [a, b] = r.chars;
  assert.deepStrictEqual(a.status, [{ label: "気力", value: 3, max: 5 }, { label: "装甲", value: 2, max: 2 }]);
  assert.deepStrictEqual(a.params, [{ label: "HP", value: "99" }]);
  assert.deepStrictEqual(a.faces, ["笑顔", "通常", "怒り"]);
  assert.deepStrictEqual([a.color, a.size, a.secret], ["#ff0000", 6, true]);
  assert.deepStrictEqual([b.color, b.size, b.secret, b.faces], ["", null, false, []]);
  assert.strictEqual(r.warnings.length, 3); // x, red, big
});

test("no name column: the first column is the name", () => {
  const r = P.parse("キャラ\tHP\nA\t1");
  assert.strictEqual(r.columns[0].kind, "name");
  assert.strictEqual(r.chars[0].name, "A");
  assert.strictEqual(r.warnings.length, 1);
});

test("empty input", () => {
  assert.deepStrictEqual(P.parse("").chars, []);
  assert.deepStrictEqual(P.parse("名前\tHP\n").chars, []);
  assert.deepStrictEqual(P.parseMemo("").chars, []);
  assert.deepStrictEqual(P.parseMemo("\n \n").chars, []);
});

test("memo: statuses, params, skills, copies", () => {
  const text = [
    "アリス", "HP 12  MP 10  SAN 55/99", "STR 50 DEX 60　DB +1d4", "回避 30 / こぶし 50 1d3+DB／図書館：65％、目星=70", "メモ: 大学生", "好奇心が強い。", "立ち絵: alice_base",
    "差分: 通常 怒り、笑顔", "1d100 【幸運】", "https://example.com/sheet", "", "",
    "黒い影 ×3", "HP 20, DEX 80, 装甲 2", "かぎ爪 70 1d6+1d4", "イニシアチブ 99", "",
    "名前: Alex2", "HP 5",
  ].join("\n");
  const { chars, warnings } = P.parseMemo(text, { roll: "ccb" });
  assert.strictEqual(warnings.length, 0);
  assert.deepStrictEqual(chars.map(c => c.name), ["アリス", "黒い影A", "黒い影B", "黒い影C", "Alex2"]);
  const a = chars[0];
  assert.deepStrictEqual(a.status, [{ label: "HP", value: 12, max: 12 }, { label: "MP", value: 10, max: 10 }, { label: "SAN", value: 55, max: 99 }]);
  assert.deepStrictEqual(a.params, [{ label: "STR", value: "50" }, { label: "DEX", value: "60" }, { label: "DB", value: "+1d4" }]);
  // +DB refers to the DB parameter, so CCFOLIA fills it in ({DB} keeps its sign: 1d3+1d4)
  assert.strictEqual(a.commands, "CCB<=30 【回避】\nCCB<=50 【こぶし】\n1d3{DB} 【こぶしダメージ】\nCCB<=65 【図書館】\nCCB<=70 【目星】\n1d100 【幸運】");
  // explanations stay out of the memo (other players can see it) unless asked
  assert.strictEqual(a.memo, "大学生");
  assert.strictEqual(P.parseMemo(text, { roll: "ccb", proseToMemo: true }).chars[0].memo, "大学生\n好奇心が強い。");
  assert.deepStrictEqual([a.faces, a.externalUrl, a.initiative, a.line], [["通常", "怒り", "笑顔"], "https://example.com/sheet", 60, 1]);
  assert.strictEqual(a.source.find(s => s.text.startsWith("立ち絵")).state, "skip");
  const b = chars[2];
  assert.deepStrictEqual([b.initiative, b.line], [99, 13]);
  assert.deepStrictEqual(b.params, [{ label: "DEX", value: "80" }, { label: "装甲", value: "2" }]);
  assert.strictEqual(b.commands, "CCB<=70 【かぎ爪】\n1d6+1d4 【かぎ爪ダメージ】");
  // what was read keeps the key of its label, so the page can let the user choose again
  const line = a.source.find(s => s.text.startsWith("HP 12"));
  assert.deepStrictEqual([line.read, line.keys], [["HP 12", "MP 10", "SAN 55/99"], ["HP", "MP", "SAN"].map(P.key)]);
});

test("memo: other rolls, numbered copies", () => {
  assert.strictEqual(P.parseMemo("A\n回避 40", { roll: "cc" }).chars[0].commands, "CC<=40 【回避】");
  const none = P.parseMemo("A\n回避 40 1d3", { roll: "none" }).chars[0];
  assert.deepStrictEqual([none.params, none.commands, none.initiative], [[{ label: "回避", value: "40" }], "1d3 【回避ダメージ】", null]);
  assert.deepStrictEqual(P.parseMemo("ゾンビ x2", { suffix: "number" }).chars.map(c => c.name), ["ゾンビ1", "ゾンビ2"]);
  assert.deepStrictEqual(P.parseMemo("Ghoul x2").chars.map(c => c.name), ["Ghoul A", "Ghoul B"]);
  assert.strictEqual(P.parseMemo("群れ ×999").chars.length, 100);
  const db = P.parseMemo("A\nSTR 50  DEX 60  DB +0\nMOV ８").chars[0];
  assert.deepStrictEqual([db.params.map(p => p.label + "=" + p.value).join(), db.initiative, db.memo], ["STR=50,DEX=60,DB=+0,MOV=8", 60, ""]);
});

// Ways scenario writers put NPC data, written fresh here (the real samples are in _dev/samples).
test("memo: notations that differ between writers", () => {
  const one = (t, o) => P.parseMemo("X\n" + t, Object.assign({ roll: "ccb" }, o)).chars[0];
  const sum = c => [c.status.map(s => `${s.label} ${s.value}/${s.max}`).join(), c.params.map(p => `${p.label} ${p.value}`).join(), c.commands];
  // glued, own gauge
  assert.deepStrictEqual(sum(one("STR50、CON45、HP11、宿り点12")), ["HP 11/11,宿り点 12/12", "STR 50,CON 45", ""]);
  // brackets, full-width %, 成功値
  assert.strictEqual(one("〈回避〉60％、《鍵開け》55% ＜キック＞成功値70").commands, "CCB<=60 【回避】\nCCB<=55 【鍵開け】\nCCB<=70 【キック】");
  // paired labels
  assert.deepStrictEqual(sum(one("HP11、STR／DEX 60／50、回避25%")).slice(0, 2), ["HP 11/11", "STR 60,DEX 50"]);
  assert.deepStrictEqual(sum(one("STR / CON | 80 / 65")).slice(1, 2), ["STR 80,CON 65"]);
  // damage: in brackets, after, on the next line, 7th's (half/fifth), a number inside the name
  assert.strictEqual(one("〈噛みつく〉60％（ダメージ1D6、対象はランダム） 回避 20").commands, "CCB<=60 【噛みつく】\n1D6 【噛みつくダメージ】\nCCB<=20 【回避】");
  assert.strictEqual(one("DB +1d4\n〈かぎ爪〉45％（ダメージ: 1D6 + DB）").commands, "CCB<=45 【かぎ爪】\n1D6{DB} 【かぎ爪ダメージ】");
  assert.strictEqual(one("〈噛みつく〉60％（対象はランダム）").commands, "CCB<=60 【噛みつく】");
  assert.strictEqual(one("〈噛みつく〉成功値60　1d6のダメージ").commands, "CCB<=60 【噛みつく】\n1d6 【噛みつくダメージ】");
  assert.strictEqual(one("〈ハサミ〉成功値70\n1d6のダメージおよび〈組みつき〉").commands, "CCB<=70 【ハサミ】\n1d6 【ハサミダメージ】");
  assert.strictEqual(one("DB +1d4\n近接戦闘(格闘) 50%(25/10)、ダメージ 1D3+DB\n回避 35%(17/7)", { roll: "auto" }).commands,
    "CC<=50 【近接戦闘(格闘)】\n1D3{DB} 【近接戦闘(格闘)ダメージ】\nCC<=35 【回避】");
  assert.strictEqual(one("射撃(32口径拳銃) 50%、ダメージ 1D8\nもしくは1D3+1（銃床で殴る）").commands,
    "CCB<=50 【射撃(32口径拳銃)】\n1D8 【射撃(32口径拳銃)ダメージ】\n1D3+1 【射撃(32口径拳銃)ダメージ（銃床で殴る）】");
  // PDF: split letters and digits, a value on the next line, a bracket broken over lines
  assert.deepStrictEqual(sum(one("S TR:7 0(14) D EX: 6 5\n耐久力\n1 4 MP:06")).slice(0, 2), ["HP 14/14,MP 6/6", "STR 70,DEX 65"]);
  assert.strictEqual(one("〈芸術（切り絵）〉\n6 5\n（〈キック\n〉 45 〈組み付き〉 3 0").commands, "CCB<=65 【芸術(切り絵)】\nCCB<=45 【キック】\nCCB<=30 【組み付き】");
  // a line that ends with ％ is complete: the number on the next line is not its value
  assert.deepStrictEqual(P.parseMemo("X\n〈回避〉60％\n3 匹で現れる").chars[0].source.map(s => [s.line, s.state]), [[1, "name"], [2, "read"], [3, "unread"]]);
  // weapons listed apart, and lines that are not data
  const w = one("日本刀 90%\n武器:\n日本刀\nダメージ1D10 + DB、耐久力20\n呪文:\n旧き印(基本P.280)\n年齢は30代。好物は甘いもの。");
  assert.deepStrictEqual([w.commands, w.status.length], ["CCB<=90 【日本刀】\n1D10{DB} 【日本刀ダメージ】", 0]);
  // a ready-made palette is kept, and its skills are not written twice
  assert.strictEqual(one("キック 40 回避 35\n【ココフォリア用チャパレ】\nsCCB<=40 【キック】 sCCB<=35 【回避】 1d6 【キック】").commands, "sCCB<=40 【キック】\nsCCB<=35 【回避】\n1d6 【キック】");
  assert.strictEqual(one("CCB<=45 しっぽ\n1d8 しっぽ威力").commands, "CCB<=45 【しっぽ】\n1d8 【しっぽ威力】");
});

test("memo: names, editions, secret rolls, label choices, hints", () => {
  const names = t => P.parseMemo(t + "\nHP 1").chars.map(c => c.name);
  assert.deepStrictEqual(names("【山田 太郎(やまだ たろう)】170cm 誕生日:4/1"), ["山田 太郎"]);
  assert.deepStrictEqual(names("▼怪しい店主─佐藤はな(さとうはな)"), ["佐藤はな"]);
  assert.deepStrictEqual(names("鈴木 一郎(40 歳)、市役所 職員"), ["鈴木 一郎"]);
  assert.deepStrictEqual(names("《陳 明(チェン・ミン)》"), ["陳 明"]);
  assert.deepStrictEqual(names("◆エネミーデータ：兵隊"), ["兵隊"]);
  assert.deepStrictEqual(names("屍食鬼*2（PL人数に合わせて調整）"), ["屍食鬼A", "屍食鬼B"]);
  assert.deepStrictEqual(names("高橋みお\n、旧家の跡取り"), ["高橋みお"]);
  // 7th: abilities on the x5 scale
  const seven = P.parseMemo("A\nSTR 70 CON 45 SIZ 65 DEX 35\n回避 30").chars[0];
  assert.deepStrictEqual([seven.edition, seven.commands], [7, "CC<=30 【回避】"]);
  assert.strictEqual(P.parseMemo("A\n回避 30", { roll: "auto", secretRoll: true }).chars[0].commands, "sCCB<=30 【回避】");
  // choosing what a label is
  const k = P.key("警戒値");
  const r = P.parseMemo("A\n警戒値 6 回避 30", { roll: "ccb", labels: { [k]: "param", [P.key("回避")]: "ignore" } });
  assert.deepStrictEqual([r.chars[0].params, r.chars[0].commands, r.labels.find(l => l.key === k).auto], [[{ label: "警戒値", value: "6" }], "", "status"]);
  assert.deepStrictEqual(r.chars[0].source[1].keys, [k, P.key("回避")]); // also for the one that is not used
  // hints that tell how to fix the text
  const h = P.parseMemo("A\nSTR 10\nB\nSTR 12\n\nHP 3\n\nC\n回避 ?40").warnings;
  assert.ok(h.some(w => /2 回出てきます/.test(w)), "two NPCs joined");
  assert.ok(h.some(w => /名前がありません/.test(w)), "no name");
  assert.ok(P.parseMemo("番犬\nHP 9 MP 7\n黒い影\nHP 20\n踊り子\nHP 9").warnings.some(w => /番犬: HP が 3 回出てきます/.test(w)), "three NPCs without STR joined");
});

// 1D3+DB is not rolled as it is: the damage refers to the DB of the piece, which is there then, with a sign.
test("memo: the DB in the damage, however it is written", () => {
  const read = (t, o) => P.parseMemo("番犬\n" + t, Object.assign({ roll: "ccb" }, o));
  const of = (t, o) => { const { chars: [c], warnings } = read(t, o); return [c.commands, c.params.map(p => p.label + p.value).join(), warnings.length]; };
  const FIST = "CCB<=50 【こぶし】\n1D3{DB} 【こぶしダメージ】";
  // the value of DB
  for (const [given, value] of [["DB +1D4", "+1D4"], ["DB 1D4", "+1D4"], ["DB0", "+0"], ["DB+1D4", "+1D4"], ["DB±0", "+0"], ["DB ± 0", "+0"], ["DB: + 1D4", "+1D4"], ["DB-1", "-1"],
    ["DB：−1D4", "-1D4"], ["DB（+1D4）", "+1D4"], ["DB +1D4（+1）", "+1D4"], ["DB（ダメージボーナス）：+1D4", "+1D4"], ["ダメージ・ボーナス(DB)：＋1D4", "+1D4"], ["ダメージボーナス −1", "-1"], ["ダメボ+1D4", "+1D4"],
    // told that there is none
    ["DB なし", "+0"], ["DB：無し", "+0"], ["DB：-", "+0"], ["DB：ー", "+0"], ["ダメージボーナス：なし", "+0"]]) assert.deepStrictEqual(of(`HP 9 ${given}\nこぶし 50% 1D3+DB`), [FIST, "DB" + value, 0], given);
  assert.deepStrictEqual(of("DB／ビルド +1D4／1\nこぶし 50% 1D3+DB"), [FIST, "DB+1D4,BLD1", 0]);
  assert.deepStrictEqual(of("DB:- BLD:0 STR 13\nこぶし 50% 1D3+DB"), [FIST, "BLD0,STR13,DB+0", 0]);
  assert.deepStrictEqual(of("武器:\nこぶし 50% 1D3+DB\nDB +1D4"), [FIST, "DB+1D4", 0]);
  // not told: +0, and one message for all of them. What is said about a gun is not about the NPC
  const three = P.parseMemo("A ×2\nこぶし 50 1D3+DB\n\nB\n拳銃 45% 1D10（DBなし）\nこぶし 50 1D3+DB\n\nC\nDB 0\nこぶし 50 1D3+DB\n\nD\nこぶし 50 1D3");
  assert.deepStrictEqual(three.chars.map(c => c.params.map(p => p.label + p.value).join()), ["DB+0", "DB+0", "DB+0", "DB+0", ""]);
  assert.ok(three.warnings.length === 1 && /^A、B: .*DB.*\+0/.test(three.warnings[0]), three.warnings.join());
  assert.deepStrictEqual(of("拳銃 45% 1D10（DBなし）\nこぶし 50% 1D3+DB\nDB +1D4").slice(1), ["DB+1D4", 0]);
  // the damage
  for (const t of ["1D3+DB", "1D3 ＋ ＤＢ", "1D3+db", "1D3+{DB}", "1D3{DB}", "1D3+ダメージボーナス", "（ダメージ 1D3 + DB）", "\n1D3+DB", "\n1D3 + DB", "\n1D3+DBのダメージ"])
    assert.deepStrictEqual(of(`DB +1D4\nこぶし 50% ${t}`), [FIST, "DB+1D4", 0], t);
  assert.strictEqual(of("DB 0\nこぶし 50% 1D3+1+DB\n蹴り 40%\n1D6 + DB\nもしくは 1D8+DB")[0], "CCB<=50 【こぶし】\n1D3+1{DB} 【こぶしダメージ】\nCCB<=40 【蹴り】\n1D6{DB} 【蹴りダメージ】\n1D8{DB} 【蹴りダメージ】");
  assert.strictEqual(of("DB 0\nこぶし 50% 蹴り 40%\n1D3+DB")[0], "CCB<=50 【こぶし】\nCCB<=40 【蹴り】\n1D3{DB}"); // whose it is, nobody can tell
  // written as commands: the check of the skill stays, a repeated roll stays one line, nothing is glued to the roll
  assert.strictEqual(of("DB 0\nこぶし 50%\n1D3+DB【こぶし】")[0], "CCB<=50 【こぶし】\n1D3{DB} 【こぶし】");
  assert.strictEqual(of("幸運 55\n1d100 【幸運】")[0], "1d100 【幸運】"); // a check without a target is one too
  assert.strictEqual(of("DB 0\nCCB<=50 【こぶし】 1D3+DB 【こぶしダメージ】\n1D6 + DB 蹴り")[0], FIST + "\n1D6{DB} 【蹴り】");
  assert.strictEqual(of("DB 0 STR 5\n【チャットパレット】\nx2 1D3+DB 【連打】\nx2 1D3+1 【連打】\n1D3+{DB}+{STR} 【怪力】\n1D3+DB（こぶし）\n1D3+DBのダメージ\nこぶしは1D3+DBだ")[0],
    "x2 1D3{DB} 【連打】\nx2 1D3+1 【連打】\n1D3{DB}+{STR} 【怪力】\n1D3{DB} (こぶし)\n1D3{DB} のダメージ\nこぶしは1D3+DBだ");
  assert.strictEqual(of("パレット: 1D3+DB 【こぶし】")[0], "1D3{DB} 【こぶし】");
  assert.doesNotThrow(() => read("もしくは1D6+DB\nHP 9"));
  // chosen not to be a parameter: the value itself goes in
  for (const kind of ["ignore", "status"]) assert.strictEqual(of("DB 1D4\nこぶし 50% 1D3+DB", { labels: { [P.key("DB")]: kind } })[0], "CCB<=50 【こぶし】\n1D3+1D4 【こぶしダメージ】");
  // left as it was written: what is said, the memo, and a DB that no damage needs
  const said = read("HP 9\nメモ: 1D3 + DB、DB−1\n台詞: 1D3+DB だ！").chars[0];
  assert.deepStrictEqual([said.commands, said.memo, said.params], ["1D3+DB だ！", "1D3 + DB、DB−1", []]);
  // DB+1D3 behind a skill may be its damage: not taken for the DB
  const other = read("HP 9 DB +1D4\nこぶし 50% DB+1D3").chars[0];
  assert.deepStrictEqual([other.params[0].value, other.source[2].state], ["+1D4", "partial"]);
});

// The palette of "番犬" with these lines, the value of DB (when a damage needs it), and what could not be read.
const damageOf = t => {
  const c = P.parseMemo("番犬\n" + t, { roll: "ccb" }).chars[0];
  return [c.commands, (c.params.find(p => p.label === "DB") || { value: "" }).value, c.source.flatMap(s => s.read).filter(r => /^⚠/.test(r)).join()];
};

// One attack, its rate and its damage, put together in every way we know. The damage is there once and has the name of the attack.
test("memo: a damage finds its attack, wherever it stands", () => {
  const NAMES = [["こぶし", "こぶし"], ["〈噛みつく〉", "噛みつく"], ["近接戦闘（格闘）", "近接戦闘(格闘)"], ["・まとわりつく", "まとわりつく"]];
  const RATES = [" 50%", "：50％", " 50", " 50%(25/10)", "（50%）", ""];
  const BETWEEN = [[" ", ""], ["、", ""], ["：", ""], ["→", ""], [" / ", ""], [" ダメージ ", ""], ["、ダメージ：", ""], ["：ダメージ ", ""], ["（", "）"], ["（ダメージ", "）"], ["（素手 ", "）"], ["（", "、素手）"], ["［", "］"],
    ["\nダメージ ", ""], ["\nダメージ：", ""], ["\n・ダメージ：", ""], ["\n【ダメージ】", ""], ["\n威力：", ""], ["\n（", "）"], ["\n", ""], [" ダメージ\n", ""], ["\n射程：タッチ\nダメージ：", ""], [" 攻撃回数 2 ", ""]];
  const DICE = [["1D3+DB", "1D3{DB}"], ["１Ｄ３ ＋ ＤＢ", "1D3{DB}"], ["1D3+1+DB", "1D3+1{DB}"], ["1D6+半DB", "1D6{DB}/2"]];
  const BEHIND = ["", "。", "、射程 タッチ", "のダメージを与える。", "、回避 40", "\n回避 40"];
  const wrong = [];
  let n = 0;
  for (const [name, label] of NAMES) for (const rate of RATES) for (const [open, close] of BETWEEN) for (const [dice, roll] of DICE) for (const behind of BEHIND) {
    if (!rate && (/^[、：→]| \/|攻撃回数/.test(open) || (/素手/.test(open) && /まと/.test(name)))) continue; // nobody writes these
    const text = `DB +1D4\n${name}${rate}${open}${dice}${close}${behind}`, [commands, db] = damageOf(text);
    const want = [...(rate ? [`CCB<=50 【${label}】`] : []), `${roll} 【${label}ダメージ】`, ...(/回避/.test(behind) ? ["CCB<=40 【回避】"] : [])].join("\n");
    n++;
    if (commands.replace("ダメージ（素手）】", "ダメージ】") !== want || db !== "+1D4") wrong.push(JSON.stringify(text) + " => " + JSON.stringify(commands));
  }
  assert.ok(n > 10000 && !wrong.length, `${wrong.length} of ${n}, like ${wrong.slice(0, 5).join("\n")}`);
});

test("memo: damages that are nobody's, weapons, and dice that are left over", () => {
  const FIST = "CCB<=50 【こぶし】\n1D3{DB} 【こぶしダメージ】";
  for (const [t, ...want] of [
    // the rate behind the dice, dice without DB, several attacks
    ["こぶし 1D3+DB 50%", FIST, "+0", ""],
    ["噛みつく 40%\n2D6", "CCB<=40 【噛みつく】\n2D6 【噛みつくダメージ】", "", ""],
    ["こぶし 50% 1D3+DB・蹴り 40% 1D6+DB", FIST + "\nCCB<=40 【蹴り】\n1D6{DB} 【蹴りダメージ】", "+0", ""],
    ["まとわりつく 45。ダメージは 1D6+DB。", "CCB<=45 【まとわりつく】\n1D6{DB} 【まとわりつくダメージ】", "+0", ""],
    // no rate: only the damage
    ["かぎ爪 1D6+DB", "1D6{DB} 【かぎ爪ダメージ】", "+0", ""],
    ["かぎ爪\nダメージ 1D6+DB", "1D6{DB} 【かぎ爪ダメージ】", "+0", ""],
    ["こぶしダメージ 1D3", "1D3 【こぶしダメージ】", "", ""],
    // not one of 回避, 芸術 or HP
    ["回避 40%\nダメージ 1D3+DB", "CCB<=40 【回避】\n1D3{DB} 【ダメージ】", "+0", ""],
    ["こぶし 50%、目星 60\nダメージ 1D3+DB", "CCB<=50 【こぶし】\n1D3{DB} 【こぶしダメージ】\nCCB<=60 【目星】", "+0", ""],
    ["〈芸術：ギター〉 35%\nダメージ 1D3+DB", "CCB<=35 【芸術：ギター】\n1D3{DB} 【ダメージ】", "+0", ""],
    ["製作：料理 35%\nダメージ 1D3+DB", "CCB<=35 【製作 料理】\n1D3{DB} 【ダメージ】", "+0", ""],
    ["HP ダメージ 1D6", "1D6 【ダメージ】", "", ""],
    ["命中すると 1D6+DB のダメージ。夜にだけ現れる。", "1D6{DB} 【ダメージ】", "+0", ""],
    // in remarks and behind spells
    ["呪文：〈支配〉\nこぶし 50% 1D3+DB\n回避 40", FIST + "\nCCB<=40 【回避】", "+0", ""],
    ["備考：触手 1D6+DB", "1D6{DB} 【触手ダメージ】", "+0", ""],
    // weapons listed apart
    ["武器：\n日本刀 1D10+DB、ナイフ 1D4+DB", "1D10{DB} 【日本刀ダメージ】\n1D4{DB} 【ナイフダメージ】", "+0", ""],
    ["武器：\n日本刀\n射程：タッチ\nダメージ：1D10+DB\n回避 40", "CCB<=40 【回避】\n1D10{DB} 【日本刀ダメージ】", "+0", ""],
    ["日本刀 45%\n武器：\n日本刀 1D10+DB", "CCB<=45 【日本刀】\n1D10{DB} 【日本刀ダメージ】", "+0", ""],
    ["武器：\n日本刀 1D10+DB。\n逃げる探索者を追いかける。1D6ターンで止まる。\n手下 1D6 人", "1D10{DB} 【日本刀ダメージ】", "+0", ""],
    // a damage for each distance is no division, and neither is the radius
    ...["ショットガン 50% 4D6/2D6/1D6", "ショットガン 50%（4D6／2D6／1D6）", "ショットガン 50%\nダメージ：4D6 / 2D6 / 1D6", "ショットガン 4D6/2D6/1D6 50%"]
      .map(t => [t, "CCB<=50 【ショットガン】\n4D6 【ショットガンダメージ】\n2D6 【ショットガンダメージ】\n1D6 【ショットガンダメージ】", "", ""]),
    ["ダイナマイト 40% 5D6/2m", "CCB<=40 【ダイナマイト】\n5D6 【ダイナマイトダメージ】", "", ""],
    ["正気度喪失：0/1D6\nこぶし 50% 1D3+DB", FIST, "+0", ""], // about those who see it
    // the value of DB: behind other words, in brackets, told with the damage
    ["装甲なし DB +1D4\nこぶし 50% 1D3+DB", FIST, "+1D4", ""],
    ["HP 9　装甲なし　DB+1D4\nこぶし 50% 1D3+DB", FIST, "+1D4", ""],
    ["呪文：なし\nDB値：+1D4\nこぶし 50% 1D3+DB", FIST, "+1D4", ""],
    ["SIZ 14（DB+1D4）\nこぶし 50% 1D3+DB", FIST, "+1D4", ""],
    ["D.B. +1D4\nこぶし 50% 1D3+DB", FIST, "+1D4", ""],
    ["DB\n+1D4\nこぶし 50% 1D3+DB", FIST, "+1D4", ""],
    ["こぶし 50% 1D3+DB（+1D4）", FIST, "+1D4", ""],
    ["こぶし 50% 1D3+DB(+1)", FIST, "+1", ""],
    ["平均ダメージ・ボーナス：＋1D4\nこぶし 50% 1D3+DB", FIST, "+1D4", ""],
    ["こぶし 50% 1D3（＋DB）", FIST, "+0", ""],
    // the damage is the DB alone, but not a DB with a value, DB無効 or the head of a table
    ...["触手 80% ダメージ DB", "触手 80%(40/16)、ダメージ：ＤＢ", "触手 80%（DB）", "触手 80%\nダメージ：ダメージ・ボーナス", "触手 80% DB、射程 タッチ", "武器：触手 80％、ダメージ db"]
      .map(t => [t, "CCB<=80 【触手】\n{DB} 【触手ダメージ】", "+0", ""]),
    ["触手 80% ダメージ DB（2D6）、回避 40", "CCB<=80 【触手】\n{DB} 【触手ダメージ】\nCCB<=40 【回避】", "+2D6", ""],
    ["触手 80%、ダメージ\nDB、回避 40", "CCB<=80 【触手】\n{DB} 【触手ダメージ】\nCCB<=40 【回避】", "+0", ""],
    ["触手 80% ダメージ DB\n2 回まで攻撃できる。", "CCB<=80 【触手】\n{DB} 【触手ダメージ】", "+0", ""],
    ["触手 80% ダメージ 半DB", "CCB<=80 【触手】\n{DB}/2 【触手ダメージ】", "+0", ""],
    ["触手 80% DB +1D4", "CCB<=80 【触手】", "+1D4", ""],
    ["触手 80% DB無効", "CCB<=80 【触手】", "", ""],
    ["武器 成功率 ダメージ DB\nこぶし 50% 1D3+DB", FIST, "+0", ""],
    // half of it, twice of it
    ["こぶし 50% 1D6+2DB", "CCB<=50 【こぶし】\n1D6{DB}*2 【こぶしダメージ】", "+0", ""],
    ...["DB/2", "1/2DB", "半DB", "DBの半分"].map(half => ["弓 40% 1D6+" + half, "CCB<=40 【弓】\n1D6{DB}/2 【弓ダメージ】", "+0", ""]),
    // the scenario wrote the roll, but not the damage
    ["こぶし 50% 1D3+DB\nCCB<=50 【こぶし】", "1D3{DB} 【こぶしダメージ】\nCCB<=50 【こぶし】", "+0", ""],
    ["こぶし 50% 1D3+DB\nCCB<=50 【こぶし】\n1D3+1D4 【ダメージ】", "CCB<=50 【こぶし】\n1D3+1D4 【ダメージ】", "", ""],
    // another damage of the same attack
    ["こぶし 50% 1D3+DB、もしくは 1D6+DB（棍棒）", FIST + "\n1D6{DB} 【こぶしダメージ（棍棒）】", "+0", ""],
    // what is left over is shown, not dropped, not glued to a number and no skill
    ["こぶし 50% ダメージ 5", "CCB<=50 【こぶし】", "", "⚠ダメージ 5"],
    ["HP 9 1D6", "", "", "⚠1D6"],
    ["こぶし 50% 1D3 1D6", "CCB<=50 【こぶし】\n1D3 【こぶしダメージ】", "", "⚠1D6"],
    ["こぶし 50% 1D6 2", "CCB<=50 【こぶし】\n1D6 【こぶしダメージ】", "", "⚠2"],
  ]) assert.deepStrictEqual(damageOf(t), want, t);
  // words in front of a label we know are no part of it
  const sum = t => { const c = P.parseMemo("番犬\n" + t).chars[0]; return c.status.concat(c.params).map(x => `${x.label} ${x.value}`).join(); };
  for (const [t, want] of [["年齢：41歳 STR 13", "年齢 41,STR 13"], ["男性 HP 12", "HP 12"], ["装甲なし／HP 9/9", "HP 9"], ["通常 HP 12 / 変身後 HP 30", "HP 12"], ["変身後 HP 30\nHP 12", "HP 12"], ["会社員 HP 12", "HP 12"]]) assert.strictEqual(sum(t), want, t);
  // chosen to be a parameter: the damage stays
  const chosen = P.parseMemo("番犬\nかぎ爪 45 1D6", { roll: "ccb", labels: { [P.key("かぎ爪")]: "param" } }).chars[0];
  assert.deepStrictEqual([chosen.params, chosen.commands], [[{ label: "かぎ爪", value: "45" }], "1D6 【かぎ爪ダメージ】"]);
});

// 拳銃 50% 1D10、射程 15m、故障 98、耐久力 8: only the attack and its damage are rolled, and the NPC keeps its own HP.
test("memo: what is told about a weapon is no roll, and not the HP of the NPC", () => {
  const read = (t, labels) => P.parseMemo("番犬\n" + t, { roll: "ccb", labels });
  // the palette, what the NPC has besides DB, and what could not be read or looks like two NPCs
  const of = (t, labels) => {
    const { chars: [c], warnings } = read(t, labels);
    return [c.commands, c.status.concat(c.params).filter(x => x.label !== "DB").map(x => `${x.label} ${x.value}`).join(),
      c.source.flatMap(s => s.read).filter(r => /^⚠/.test(r)).concat(warnings.filter(w => /回出てきます/.test(w))).join()];
  };
  const GUN = "CCB<=50 【拳銃】\n1D10 【拳銃ダメージ】", SWORD = "CCB<=50 【日本刀】\n1D10{DB} 【日本刀ダメージ】", DODGE = "CCB<=40 【回避】";
  const ATTACKS = [["拳銃 50% 1D10", GUN], ["拳銃 50%、ダメージ 1D10", GUN], ["〈拳銃〉50\nダメージ：1D10", GUN], ["日本刀 50% 1D10+DB", SWORD], ["日本刀 50%\n1D10 ＋ DB", SWORD]];
  const TOLD = [["射程 15m", "故障 98", "耐久力 8"], ["射程：１５ｍ", "故障ナンバー：98", "耐久力：8"], ["射程15/30/45m", "故障№98", "耐久力8"], ["射程 タッチ", "貫通○", "耐久 8"],
    ["基本射程 15ヤード以内", "故障 98-00", "耐久値8"], ["【射程】DEX/5m", "1R2回攻撃", "【耐久力】8"], ["両手", "射程 15", "耐久力 8"], ["重さ 1.2kg", "1ラウンドに2回まで", "射程距離 5メートル", "耐久力 8"]];
  const wrong = [];
  let n = 0;
  for (const [attack, rolls] of ATTACKS) for (const told of TOLD) for (const sep of ["、", " ", "　", "・", "／", " | ", "\n", "\n・"]) for (const [front, back, has] of [["HP 12\n", "", "HP 12"], ["", "\nHP 12", "HP 12"], ["耐久力 12 MP 5\n", "", "HP 12,MP 5"]])
    for (const after of ["", "\n回避 40", ...(/\n/.test(sep) ? [] : [sep + "回避 40"])]) { // 耐久力 8、回避 40 on a line of its own may be the NPC's
      const text = front + [attack, ...told].join(sep) + after + back, got = of(text);
      n++;
      if (got[0] !== rolls + (after ? "\n" + DODGE : "") || got[1] !== has || got[2]) wrong.push(JSON.stringify(text) + " => " + JSON.stringify(got));
    }
  assert.ok(n > 2000 && !wrong.length, `${wrong.length} of ${n}, like ${wrong.slice(0, 5).join("\n")}`);
  const attack = (name, dice = "1D6") => `CCB<=50 【${name}】\n${dice} 【${name}ダメージ】`;
  for (const [t, ...want] of [
    // how often and how many: statuses
    ["HP 12\n拳銃 50% 1D10 攻撃回数 2 装弾数 6発 耐久力 8", GUN, "HP 12,攻撃回数 2,装弾数 6", ""],
    // no other HP: 耐久力 is the HP as ever, but not next to 射程 or among the weapons
    ["日本刀 50% 1D10+DB 耐久力 20", SWORD, "HP 20", ""],
    ["拳銃 50% 1D10 耐久力 12 MP 5", GUN, "HP 12,MP 5", ""],
    ["全長 5m、重さ 200kg、耐久力 18\n拳銃 50% 1D10", GUN, "HP 18", ""],
    ["拳銃 50% 1D10 射程 15m 耐久力 8", GUN, "", ""],
    ["武器：\n日本刀 50% 1D10+DB 耐久力 20", SWORD, "", ""],
    // in brackets
    ["拳銃 50%（1D10／射程15m／故障98）", GUN, "", ""],
    ["拳銃 50%\n（1D10 射程 15m）", GUN, "", ""],
    // names that only begin like them, or have one in them
    ["範囲攻撃 50% ダメージ 2D6", attack("範囲攻撃", "2D6"), "", ""],
    ["範囲攻撃 50%\n2D6", attack("範囲攻撃", "2D6"), "", ""],
    ["距離を詰める 50%（1D6）", attack("距離を詰める"), "", ""],
    ["1R2回攻撃 50% 1D6", attack("1R2回攻撃"), "", ""],
    ["かぎ爪 1R2回 50% 1D6", attack("かぎ爪"), "", ""],
    ["拳銃 50%\n1D10、コルト・ガバメント 50% 1D6", GUN + "\n" + attack("コルト・ガバメント"), "", ""],
    ["拳銃 50% 1D10、両手 パンチ 50% 1D6", GUN + "\n" + attack("両手 パンチ"), "", ""],
    // the number ends with its unit: the name behind it stays whole
    ["拳銃 50% 1D10 射程 15 回避 40", GUN + "\n" + DODGE, "", ""],
    ["拳銃 50% 1D10 射程 15 人類学 40", GUN + "\nCCB<=40 【人類学】", "", ""],
    ["射程 15 ミリタリー知識 40", "CCB<=40 【ミリタリー知識】", "", ""],
    ["射程 STRm 回避 40", DODGE, "", ""],
    ["日本刀 50% 1D10+DB/2 回避 40", "CCB<=50 【日本刀】\n1D10{DB}/2 【日本刀ダメージ】\n" + DODGE, "", ""],
    ["移動 9m 回避 40", DODGE, "MOV 9", ""],
    ["移動 8m/R・回避 40", DODGE, "MOV 8", ""],
    ["身長170cm体重60kg、回避 40", DODGE, "", ""],
    // nothing tells what it is
    ["拳銃 50% 1D10 15m 回避 40", GUN + "\n" + DODGE, "", "⚠15 m"],
  ]) assert.deepStrictEqual(of(t), want, t);
  // they can be chosen: 射程 with its unit, and the 耐久力 of the weapon apart from that of the NPC
  const both = "HP 12\n拳銃 50% 1D10、射程 15m、耐久力 8";
  assert.deepStrictEqual(read(both).chars[0].source[2].read, ["拳銃 50（ダメージ 1D10）", "（使わない）射程", "（使わない）武器の耐久力"]);
  assert.deepStrictEqual(read(both).labels.map(l => [l.label, l.kind, l.known]), [["HP", "status", true], ["拳銃", "skill", true], ["射程", "ignore", true], ["武器の耐久力", "ignore", true]]);
  assert.deepStrictEqual(of(both, { [P.key("射程")]: "param", [P.key("武器の耐久力")]: "status" }), [GUN, "HP 12,武器の耐久力 8,射程 15m", ""]);
  assert.strictEqual(of("ショットガン 4D6/2D6/1D6", { [P.key("ショットガン")]: "skill" })[0], ["4D6", "2D6", "1D6"].map(d => d + " 【ショットガンダメージ】").join("\n"));
});

test("memo: a damage that is the DB alone shows as such, in the source and in the memo", () => {
  const c = P.parseMemo("番犬\n触手 80% ダメージ DB\n暗い所では、触手 40% ダメージ DB。音に寄ってくる。", { roll: "ccb", proseToMemo: true }).chars[0];
  assert.ok(!/0D0/.test(JSON.stringify(c)), JSON.stringify(c));
  assert.deepStrictEqual(c.source[1].read, ["触手 80（ダメージ DB）"]);
  // DB chosen to be nothing: its value goes into the damage
  const labels = { [P.key("DB")]: "ignore" }, of = t => P.parseMemo("番犬\n" + t, { roll: "ccb", labels }).chars[0].commands.split("\n").pop();
  assert.deepStrictEqual([of("DB +1D4\n触手 80% ダメージ DB"), of("触手 80% ダメージ DB")], ["+1D4 【触手ダメージ】", "+0 【触手ダメージ】"]);
});

test("memo: long texts do not hold the page up", () => {
  const start = Date.now();
  for (const t of ["暗がりから音もなく現れる".repeat(2000), "STR/".repeat(1000) + " 1/2", "The hound bites ".repeat(500) + "1D6+DB"]) P.parseMemo("番犬\n" + t);
  assert.ok(Date.now() - start < 2000, `${Date.now() - start} ms`); // some 0.2 s; it was minutes with (a+)+ in the wrong place
});

test("table: the DB in the palette", () => {
  const t = 'DB\tチャットパレット\nA\t1D4\t1D3+DB【こぶし！】\nB\tなし\t１Ｄ３ ＋ ＤＢ 【こぶし】\nC\t\t"CCB<=50 【こぶし】\n1D3+{DB} 【こぶし】"\nD\t1D4\t1D3 【こぶし】';
  const { chars, warnings } = P.parse("名前\t" + t);
  assert.deepStrictEqual(chars.map(c => c.commands), ["1D3{DB} 【こぶし！】", "1D3{DB} 【こぶし】", "CCB<=50 【こぶし】\n1D3{DB} 【こぶし】", "1D3 【こぶし】"]);
  assert.deepStrictEqual(chars.map(c => c.params.map(p => p.label + p.value).join()), ["DB+1D4", "DB+0", "DB+0", "DB1D4"]); // the last one is not used: as it was written
  assert.ok(warnings.length === 1 && /^C: .*DB/.test(warnings[0]), warnings.join());
  assert.strictEqual(P.parse("名前\t" + t, { DB: "ignore" }).chars[0].commands, "1D3+1D4 【こぶし！】");
  const [named] = P.parse("名前\tダメージボーナス\tチャットパレット\nA\t1D4\t1D3+DB 【こぶし】").chars;
  assert.deepStrictEqual([named.commands, named.params], ["1D3{ダメージボーナス} 【こぶし】", [{ label: "ダメージボーナス", value: "+1D4" }]]);
});

// One NPC pasted next to another (written here, in different ways): gaps() gives the missing blank line.
const NPCS = [
  "古書店の店主\nHP 12 MP 13 SAN 60/99\nSTR 9 DEX 8 DB +0\n目星 60 / 図書館 75 / こぶし 50 1d3+DB\nメモ: 58 歳。片目が悪い",
  "【館の番犬】\nSTR12　CON10　DEX14\nHP：9　MP：7　DB：＋1D4\n技能：〈噛みつく〉55％（ダメージ1D6）、〈追跡〉80％\n暗がりから音もなく現れる。",
  "黒い影 ×3\nHP 20 DEX 16 装甲 2\nかぎ爪 70 1d6+1d4 / 回避 40",
  "▼怪しい薬屋─佐藤はな(さとうはな)\n年齢：41 歳\nSTR／CON 50／55 SIZ／DEX 60／45\n耐久力 11 正気度 40\n近接戦闘(格闘) 50%(25/10)、ダメージ 1D3+DB\n回避 35%(17/7)",
  "■門番(もんばん)、屋敷の使用人\nS TR:7 0(14) D EX: 6 5\n耐久力\n1 4 MP:06\n技能\n〈こぶし〉 6 0 〈組み付き〉 4 5\n武器\n警棒\nダメージ1D6 ＋ DB、長さ1m、耐久力15\n猟銃\nダメージ2D6、装弾数2、耐久力12",
  "名前: Alex\nHP 11/11 SAN 45\nSTR 65 DEX 70\n拳銃 55 1d10",
];
const put = (before, pasted, after) => { const g = P.gaps(before, pasted, after); return before + g.front + pasted + g.back + after; };

test("memo: what the NPC says goes to the end of the palette, as it was written", () => {
  const read = text => P.parseMemo(text).chars[0];
  const a = read("門番\nHP 12\n台詞: 止まれ！　名を名乗れ。\\nここから先は通さない\nこぶし 50 1d3\n1d100 【合言葉】\nセリフ：「何だ？」「早く行け！」");
  assert.deepStrictEqual(a.commands.split("\n"), ["CCB<=50 【こぶし】", "1d3 【こぶしダメージ】", "1d100 【合言葉】",
    "止まれ！　名を名乗れ。\\nここから先は通さない", "「何だ？」", "「早く行け！」"]);
  const b = read("門番\nHP 12\n【台詞】\nようこそ！\n「何の用だ」\n技能: こぶし 50");
  assert.deepStrictEqual(b.commands.split("\n"), ["CCB<=50 【こぶし】", "ようこそ！", "「何の用だ」"]);
  const only = P.parseMemo("Doorman\nspeech: Halt!");
  assert.deepStrictEqual([only.chars[0].commands, only.warnings], ["Halt!", []]);
  // a line of speech does not hide a roll of the same name
  assert.strictEqual(read("番犬\n噛みつく 55\n台詞: 【噛みつく】ぞ").commands, "CCB<=55 【噛みつく】\n【噛みつく】ぞ");
  assert.strictEqual(P.parse("名前\tチャットパレット\t台詞\n門番\tCCB<=50 【こぶし】\t止まれ！").chars[0].commands, "CCB<=50 【こぶし】\n止まれ！");
});

test("gaps: an NPC pasted next to others stays one of its own", () => {
  const pieces = text => JSON.stringify(P.parseMemo(text).chars.map(c => [c.name, c.status, c.params, c.commands]));
  for (const a of NPCS) for (const b of NPCS) {
    const two = a + "\n\n" + b;
    assert.strictEqual(put(a, b, ""), two, "right behind");
    assert.strictEqual(put(a + "\n", b, ""), two, "on the next line");
    assert.strictEqual(put(a + "\n\n", b, ""), two, "with a blank line there already");
    assert.strictEqual(put(a, "\n\n" + b, ""), two, "with blank lines of its own");
    assert.strictEqual(put("", a, b), two, "in front");
    assert.strictEqual(put(a + "\n", b, "\n" + a), two + "\n\n" + a, "on the blank line between two");
    assert.strictEqual(put(a + "\n　", b, ""), a + "\n　\n" + b, "on a line of spaces");
    assert.notStrictEqual(pieces(a + b), pieces(two), "without it they would be one");
  }
});

test("gaps: the rest of the same NPC, or no NPC at all, is left as it is", () => {
  for (const npc of NPCS) {
    assert.ok(!P.parseMemo(npc).warnings.some(w => /回出てきます/.test(w)), "one NPC does not look like several");
    const lines = npc.split("\n");
    for (let i = 1; i < lines.length; i++) {
      const top = lines.slice(0, i).join("\n"), rest = lines.slice(i).join("\n");
      for (const end of ["", "\n"]) assert.deepStrictEqual(P.gaps(top + end, rest, ""), { front: "", back: "" }, lines[i]);
      assert.deepStrictEqual(P.gaps("", top, "\n" + rest), { front: "", back: "" }, lines[i]);
    }
  }
  const [a, b] = NPCS, none = { front: "", back: "" };
  assert.deepStrictEqual(P.gaps(a, "技能\n聞き耳 55 回避 30", ""), none);       // no name
  assert.deepStrictEqual(P.gaps(a, "探索の技能\n聞き耳 55 隠れる 30", ""), none); // a heading nobody knows, but nothing given twice
  assert.deepStrictEqual(P.gaps(a + "\n拳銃 50% 1D10\n射程 15m 耐久力 8", "散弾銃\n射程 30m 故障 98\n4D6", ""), none); // another weapon
  assert.deepStrictEqual(P.gaps("黒い影 ×3\n", b, ""), none);                       // only the name so far
  assert.deepStrictEqual(P.gaps(a.slice(0, 9), b, a.slice(9)), none);               // inside a line
  assert.deepStrictEqual(P.gaps(a, " \n", b), none);
  assert.deepStrictEqual(P.gaps("", b, ""), none);
});

test("the examples are read without a warning, in every language", () => {
  for (const lang of Object.keys(S)) {
    const memo = P.parseMemo(S[lang].memo), table = P.parse(S[lang].table);
    for (const r of [memo, table]) {
      assert.deepStrictEqual(r.warnings, [], lang);
      assert.ok(r.chars.length >= 3, lang);
      for (const c of r.chars) assert.ok(c.name && c.status.length && c.commands, `${lang}: ${c.name}`);
    }
  }
});

test("pasted pieces from character sheet sites", () => {
  const one = { kind: "character", data: { name: "探索者", initiative: 12, externalUrl: "https://iachara.com/view/1", iconUrl: "https://example.com/a.png",
    commands: "CCB<=50 【目星】", status: [{ label: "HP", value: 11, max: 11 }], params: [{ label: "STR", value: "10" }], color: "#ff0000", width: 6, secret: true,
    faces: [{ iconUrl: "https://example.com/b.png", label: "笑顔" }, null, {}] } };
  const [c] = P.parsePieces(JSON.stringify(one));
  assert.deepStrictEqual([c.name, c.initiative, c.color, c.size, c.secret, c.faces, c.commands], ["探索者", 12, "#ff0000", 6, true, ["笑顔"], "CCB<=50 【目星】"]);
  assert.deepStrictEqual(c.status, [{ label: "HP", value: 11, max: 11 }]);
  assert.ok(!JSON.stringify(c).includes("example.com"), "images are left out");
  assert.strictEqual(P.parsePieces(JSON.stringify([one, one])).length, 2);
  assert.strictEqual(P.parsePieces(JSON.stringify(one) + "\n" + JSON.stringify(one)).length, 2);
  assert.strictEqual(P.parsePieces(JSON.stringify(JSON.stringify(one))).length, 1);
  assert.strictEqual(P.parsePieces("名前\tHP").length, 0);
  assert.strictEqual(P.parsePieces('{"kind":"other","data":{}}').length, 0);
});

// The fields of https://docs.ccfolia.com/developer-api/clipboard-api, less the ones it says cannot be set.
const FIELDS = ["name", "memo", "initiative", "externalUrl", "status", "params", "faces", "width", "height", "secret", "invisible", "hideStatus", "color", "commands"];

test("piece: only documented fields, and only those that say something", () => {
  const full = { line: 3, name: "黒い影A", memo: "路地裏に出る", initiative: 80, externalUrl: " https://example.com/x ", commands: "CCB<=70 【かぎ爪】", color: "#ff0000", size: 6,
    secret: true, invisible: true, hideStatus: true, status: [{ label: "HP", value: 10, max: 20 }], params: [{ label: "DEX", value: 80 }], faces: ["通常", " ", "怒り"], source: [], edition: 6,
    iconUrl: "https://example.com/a.png", x: 1, y: 2, active: true, owner: "me", angle: 90 };
  const d = N.data(full, {});
  assert.deepStrictEqual(Object.keys(d).sort(), FIELDS.slice().sort());
  assert.deepStrictEqual(d.faces, [{ iconUrl: null, label: "通常" }, { iconUrl: null, label: "怒り" }]);
  assert.deepStrictEqual([d.width, d.height, d.externalUrl, d.params], [6, 6, "https://example.com/x", [{ label: "DEX", value: "80" }]]);
  const text = N.text(full, {});
  assert.deepStrictEqual(JSON.parse(text), { kind: "character", data: d });
  assert.ok(!/example\.com\/a\.png|"x"|"y"|"active"|"owner"|"angle"/.test(text));
  // nothing to say: CCFOLIA's own defaults are left alone
  assert.deepStrictEqual(N.data({ name: "", color: "#888888", status: [{ label: "", value: 0, max: 0 }], params: [{ label: "", value: "" }], faces: [], secret: false, hideStatus: false }, {}),
    { name: "", initiative: 0 });
});

test("piece: what all pieces share, and what one of them sets for itself", () => {
  const opts = { size: 4, commonCommands: "1d100 【ダイス】", secret: true, hideStatus: true };
  const a = N.data({ name: "A", commands: "CCB<=50 【目星】", size: null, secret: null, hideStatus: null }, opts);
  assert.deepStrictEqual([a.width, a.height, a.secret, a.hideStatus, a.commands], [4, 4, true, true, "CCB<=50 【目星】\n1d100 【ダイス】"]);
  const b = N.data({ name: "B", commands: "", size: 8, secret: false, hideStatus: false }, opts);
  assert.deepStrictEqual([b.width, b.secret, b.hideStatus, b.commands], [8, undefined, undefined, "1d100 【ダイス】"]);
});

test("piece: a dice line always has a space in front of the name, or CCFOLIA rolls nothing", () => {
  const out = (commands, opts) => N.data({ name: "A", commands }, opts).commands;
  const glued = [
    ["CCB<=45", "【しっぽ】"], ["1d3", "【しっぽのダメージ】"], ["sCCB<=40", "【しっぽ】"], ["CC(2)<=60", "【目星】"], ["1d100<=50", "【目星】"], ["RESB(12-8)", "【対抗】"],
    ["CCB<={近接戦闘(格闘)}", "【近接戦闘(格闘)】"], ["1d3+1{DB}", "【しっぽ】 毒があれば 1d6"], ["ＣＣＢ＜＝４５", "【しっぽ】"],
    ["CCB<=45", "しっぽ"], ["CCB<=45", "(しっぽ)"], ["CC<=60", "〈目星〉"], ["CCB<=(45+10)/2", "꼬리"],
  ];
  for (const [dice, name] of glued) assert.strictEqual(out(dice + name), dice + " " + name);
  // the rest is left as it was written: lines with a space, choice (needs none), commands of other kinds, and what is said
  const fine = ["CCB<=45 【しっぽ】", "CCB<=45　【しっぽ】", "1d3\\n【しっぽ】", "CCB<=45", "choice[右,左]【道】", ":HP-1", "@笑顔", "1d6匹の群れで現れる", "HP<=5になったら逃げる", "CCB<=50−10【回避】", "【噛みつく】ぞ", "止まれ！"];
  for (const line of fine) assert.strictEqual(out(line), line);
  // whichever way it came in, and in what all pieces share
  const memo = P.parseMemo("番犬\nHP 9\n目星 60\nCCB<=45【しっぽ】 1d3【しっぽのダメージ】\nパレット: CCB<=80【追跡】\n台詞: 1d6匹いる").chars[0];
  assert.strictEqual(out(memo.commands), "CCB<=60 【目星】\nCCB<=45 【しっぽ】\n1d3 【しっぽのダメージ】\nCCB<=80 【追跡】\n1d6匹いる");
  const [row] = P.parse('名前\tチャットパレット\n番犬\t"CCB<=45【しっぽ】\n1d3【しっぽのダメージ】"').chars;
  assert.strictEqual(out(row.commands, { commonCommands: "s1d100【秘密】\n:HP-" }), "CCB<=45 【しっぽ】\n1d3 【しっぽのダメージ】\ns1d100 【秘密】\n:HP-");
  const [piece] = P.parsePieces(JSON.stringify({ kind: "character", data: { name: "A", commands: "CCB<=50【目星】\nCCB<=30 【回避】" } }));
  assert.strictEqual(out(piece.commands), "CCB<=50 【目星】\nCCB<=30 【回避】");
});

test("piece: written and read back, nothing is lost", () => {
  for (const lang of Object.keys(S)) {
    for (const c of P.parseMemo(S[lang].memo).chars) {
      const [back] = P.parsePieces(N.text(c, {}));
      for (const k of ["name", "memo", "externalUrl", "commands", "status", "params", "faces"]) assert.deepStrictEqual(back[k], c[k], `${lang} ${c.name} ${k}`);
      assert.strictEqual(back.initiative, c.initiative || 0);
    }
  }
});

test("piece: the fingerprint changes with the piece", () => {
  const c = P.parseMemo("黒い影 ×3\nHP 20\nかぎ爪 70 1d6").chars;
  const marks = c.map(x => N.mark(N.text(x, {})));
  assert.strictEqual(new Set(marks).size, 3);
  assert.strictEqual(N.mark(N.text(c[0], {})), marks[0]);
  assert.notStrictEqual(N.mark(N.text(c[0], { secret: true })), marks[0]);
});

console.log(`${passed} tests passed`);
