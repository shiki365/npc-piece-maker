// node _dev/test-page.js  - works the page like a user and checks what comes out. No server is needed.
// Needs Playwright (npm i playwright; NODE_PATH may point to where it is). CHANNEL=msedge uses the installed Edge.
// The parts run side by side, each in its own browser context. The clipboard is replaced by window.__clip, so a
// run neither mixes the parts up nor touches the clipboard of the person at this computer.
"use strict";
const { chromium } = require("playwright");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const URL = "http://localhost/npc-piece-maker/"; // never asked for: the files are handed over from ROOT
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".svg": "image/svg+xml" };
const FIVE = ["古書店の店主", "館の番犬", "黒い影A", "黒い影B", "黒い影C"];
let failed = 0, passed = 0, browser = null;
const errors = [], reports = [];

// In the page, before its scripts. how: "api" = navigator.clipboard works, "old" = only execCommand does, "none" = neither
function fakeClipboard(how) {
  window.__clip = null;
  navigator.clipboard.writeText = async text => { if (how !== "api") throw new Error("refused"); window.__clip = text; };
  window.__exec = document.execCommand.bind(document);
  document.execCommand = (command, ui, value) => {
    const box = document.activeElement;
    if (command === "insertText") return how !== "none" && window.__exec(command, ui, value); // the browser's own typing
    if (how !== "old" || command !== "copy" || !box || !("value" in box)) return false;
    window.__clip = box.value.slice(box.selectionStart, box.selectionEnd);
    return true;
  };
}

async function open(title, opts, how, query, stored) {
  const ctx = await browser.newContext(Object.assign({ viewport: { width: 1280, height: 900 }, locale: "ja-JP" }, opts));
  ctx.setDefaultTimeout(4000);
  const page = await ctx.newPage();
  page.on("pageerror", e => errors.push(title + ": " + e));
  page.on("console", m => { if (m.type() === "error") errors.push(title + ": " + m.text()); });
  page.on("dialog", d => d.accept());
  await page.route("**/*", route => {
    const name = new globalThis.URL(route.request().url()).pathname.replace("/npc-piece-maker/", "") || "index.html";
    route.fulfill({ body: fs.readFileSync(path.join(ROOT, name)), contentType: TYPES[path.extname(name)] || "application/octet-stream" });
  });
  await page.addInitScript(fakeClipboard, how || "api");
  if (stored) await page.addInitScript(([key, value]) => localStorage.setItem(key, value), stored);
  await page.goto(URL + (query || ""));

  const lines = [];
  reports.push({ title, lines });
  const ok = (name, cond, extra) => {
    if (cond) passed++; else failed++;
    lines.push((cond ? "✓ " : "✗ ") + name + (!cond && extra !== undefined ? "\n    " + JSON.stringify(extra) : ""));
  };
  return {
    page, ok,
    same: (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), { got, want }),
    names: () => page.$$eval("#chars td.title", list => list.map(x => x.firstChild.nodeValue)),
    text: sel => page.$eval(sel, e => e.textContent),
    clip: async () => JSON.parse(await page.evaluate(() => window.__clip)),
    copied: () => page.$$eval("#chars td.copy button", list => list.map(b => b.classList.contains("done"))),
    chosen: () => page.$eval('#chars tr[aria-selected="true"] td.title', e => e.firstChild.nodeValue),
    // typed, and the box left
    type: (sel, value) => page.$eval(sel, (box, v) => { box.value = v; box.dispatchEvent(new InputEvent("input", { bubbles: true })); box.dispatchEvent(new Event("change", { bubbles: true })); }, value),
    // a paste, as far as the page can tell: the paste event, then the input event it leads to
    paste: (sel, value) => page.$eval(sel, (box, v) => {
      box.focus();
      box.dispatchEvent(new ClipboardEvent("paste", { bubbles: true }));
      box.setRangeText(v, box.selectionStart, box.selectionEnd, "end");
      box.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste" }));
    }, value),
    // a real one, with Ctrl+V. at: where the caret is put before it, or [from, to]. Only for one part: all of them share the
    // clipboard, which headless Edge has for itself.
    ctrlV: async (sel, value, at) => {
      await page.$eval(sel, (box, [v, at]) => {
        document.addEventListener("copy", ev => { ev.clipboardData.setData("text/plain", v); ev.preventDefault(); ev.stopImmediatePropagation(); }, { once: true, capture: true });
        window.__exec("copy");
        box.focus();
        if (at != null) box.setSelectionRange(...[].concat(at, at).slice(0, 2));
      }, [value, at]);
      await page.keyboard.press("Control+v");
    },
    close: () => ctx.close(),
  };
}

const parts = {
  async copying() {
    const { page, ok, same, names, text, clip, copied, chosen, type, close } = await open("copying one after another");
    ok("empty at first: nothing to copy, and the list says what to do", await page.isDisabled("#copyPiece") && /NPC のデータを貼ると/.test(await text("#chars")));
    await page.click("#fillSample");
    same("the example becomes five pieces", await names(), FIVE);
    same("the button names the first piece", await text("#copyPiece"), "「古書店の店主」をコピー");
    await page.click("#copyPiece");
    same("what is copied", await clip(), { kind: "character", data: { name: "古書店の店主", initiative: 8, memo: "58 歳。片目が悪い",
      status: [{ label: "HP", value: 12, max: 12 }, { label: "MP", value: 13, max: 13 }, { label: "SAN", value: 60, max: 99 }],
      params: [{ label: "STR", value: "9" }, { label: "DEX", value: "8" }, { label: "DB", value: "+0" }],
      commands: "CCB<=60 【目星】\nCCB<=75 【図書館】\nCCB<=50 【こぶし】\n1d3 【こぶしダメージ】\nいらっしゃい。ゆっくり見ていって" } });
    same("the choice moves on to the next piece", [await chosen(), await text("#copyPiece")], ["館の番犬", "「館の番犬」をコピー"]);
    ok("the message says where to paste and what is next", /「古書店の店主」をコピーしました.*Ctrl\+V.*次は「館の番犬」/.test(await text("#status")), await text("#status"));
    for (const name of FIVE.slice(1)) {
      await page.keyboard.press("Enter"); // the button keeps the focus: come back from CCFOLIA and press Enter
      same("Enter copies " + name, (await clip()).data.name, name);
    }
    same("all five are marked", [await copied(), await text("#copyCount")], [[true, true, true, true, true], "5 / 5 体コピーしました"]);
    ok("the last one says so", /これで全部です/.test(await text("#status")));
    same("the button offers it again", await text("#copyPiece"), "「黒い影C」をもう一度コピー");

    const memo = await page.inputValue("#memo");
    await type("#memo", memo.replace("HP 20", "HP 25"));
    same("the ✓ goes away where the piece changed", await copied(), [true, true, false, false, false]);
    await type("#memo", memo);
    same("and comes back with the old data", await copied(), [true, true, true, true, true]);
    await page.reload();
    same("kept over a reload right after a change", [await names(), await copied()], [FIVE, [true, true, true, true, true]]);
    await page.click("#copyReset");
    same("✓ を消す", [await copied(), await text("#copyPiece")], [[false, false, false, false, false], "「古書店の店主」をコピー"]);
    await page.click("#copyPiece");
    await page.click("#copyPiece");
    await page.reload();
    same("opened again halfway: goes on with the next piece", [await chosen(), await text("#copyCount")], ["黒い影A", "2 / 5 体コピーしました"]);
    await page.click("#copyReset");
    await page.click("#chars tr:nth-child(4) td.copy button");
    same("a button in the list copies that piece", [(await clip()).data.name, await chosen()], ["黒い影B", "黒い影C"]);
    same("the focus stays in the list", await page.evaluate(() => !!document.activeElement.closest("#chars tr[aria-selected=true]") && document.activeElement.tagName), "BUTTON");

    await page.click("#chars tr:nth-child(1) td.title");
    await page.focus('#chars tr[aria-selected="true"]');
    await page.keyboard.press("ArrowDown");
    same("arrow keys move the choice", [await chosen(), await page.evaluate(() => document.activeElement.getAttribute("aria-selected"))], ["館の番犬", "true"]);
    await page.keyboard.press("End");
    same("End goes to the last piece", await chosen(), "黒い影C");
    await page.$eval("#memo", m => { m.focus(); m.setSelectionRange(m.value.indexOf("噛みつく"), m.value.indexOf("噛みつく")); m.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    same("the piece at the caret of the memo is shown", await chosen(), "館の番犬");
    await close();
  },

  async reading() {
    const { page, ok, same, names, text, clip, chosen, type, paste, close } = await open("reading, 確定, a table");
    await type("#memo", "番犬\nHP 9 警戒値 6\n〈噛みつく〉55％（ダメージ1D6） 追跡 80\n\n影 ×2\nHP 20\n3 匹で現れる");
    await page.click("#chars tr:nth-child(1) td.title");
    same("read from the scenario's way of writing", (await text("#sheet .palette")).split("\n"), ["CCB<=55 【噛みつく】", "1D6 【噛みつくダメージ】", "CCB<=80 【追跡】"]);
    ok("a number that was not read is pointed out", /影.*7 行目に読めなかった数字/.test(await text("#warnings")), await text("#warnings"));
    await page.click("#sourceRows .chip:has-text('追跡 80')");
    await page.selectOption("#sourceRows select", "param");
    ok("a read part can be made a parameter", !/【追跡】/.test(await text("#sheet .palette")) && /追跡 80/.test(await text("#sheet")), await text("#sheet"));
    await page.waitForFunction(() => /"追跡":"param"/.test(localStorage.getItem("ccf-npc-piece-maker.state") || ""));
    await page.click("#undo");
    ok("undo takes it back", /CCB<=80 【追跡】/.test(await text("#sheet .palette")));
    await page.click("#sourceRows .chip:has-text('追跡 80')");
    await page.$eval("#sourceRows select", s => s.blur());
    ok("leaving the pull-down brings the part back", await page.isVisible("#sourceRows .chip:has-text('追跡 80')"));
    await page.click("#labelsRow > summary");
    await page.selectOption('#labels select[aria-label*="警戒値"]', "ignore");
    ok("the list of labels does the same", !/警戒値/.test(await text("#sheet")));
    const before = await page.inputValue("#memo");
    await type("#memo", "番犬\nHP 9\nCCB<=45【しっぽ】\n1d3【しっぽのダメージ】");
    await page.click("#chars tr:nth-child(1) td.copy button");
    same("dice glued to a name get their space, in the sheet and in the copy", [(await text("#sheet .palette")).split("\n"), (await clip()).data.commands.split("\n")],
      Array(2).fill(["CCB<=45 【しっぽ】", "1d3 【しっぽのダメージ】"]));
    await type("#memo", "番犬\nHP 9\n拳銃 50% 1D10、射程 15m、耐久力 8");
    same("what is told about a weapon is not used", [(await text("#sheet .palette")).split("\n"), await text("#chars td.stat"), await page.$$eval("#sourceRows .src:last-child .chip", l => l.map(x => x.textContent))],
      [["CCB<=50 【拳銃】", "1D10 【拳銃ダメージ】"], "HP 9", ["拳銃 50（ダメージ 1D10）", "（使わない）射程", "（使わない）武器の耐久力"]]);
    await page.click("#sourceRows .chip:has-text('（使わない）射程')");
    await page.selectOption("#sourceRows select", "param");
    await page.click("#chars tr:nth-child(1) td.copy button");
    same("unless it is chosen: then with its unit", (await clip()).data.params, [{ label: "射程", value: "15m" }]);
    await page.click("#undo");
    await type("#memo", before);

    await page.click("#confirmChars");
    same("確定 keeps the pieces and empties the box", [await names(), await page.inputValue("#memo"), await page.evaluate(() => document.activeElement.id)], [["番犬", "影A", "影B"], "", "memo"]);
    await paste("#memo", "屍食鬼 ×2\nHP 13\nかぎ爪 30 1d6+1d4\n\n踊り子\nHP 9");
    same("the next NPCs come after them", await names(), ["番犬", "影A", "影B", "屍食鬼A", "屍食鬼B", "踊り子"]);
    same("a paste shows the first of what was pasted", await chosen(), "屍食鬼A");
    same("where each came from", await page.$$eval("#chars td.from", l => l.map(x => x.textContent)), ["確定", "確定", "確定", "1 行目", "1 行目", "5 行目"]);
    await page.click("#confirmChars");

    await page.check('input[name="mode"][value="table"]');
    await paste("#table", "名前\tHP\tDEX\t立ち絵\t気力\n店主\t12\t8\ta.png\t5\n踊り子\t9\t14\tb.png\t3");
    same("a table: one piece per row", (await names()).slice(-2), ["店主", "踊り子"]);
    ok("the same name twice is pointed out", /同じ名前の駒があります.*踊り子/.test(await text("#notices")), await text("#notices"));
    await page.selectOption('#columns select[aria-label*="気力"]', "status");
    await page.click("#chars tr:last-child td.copy button");
    const row = (await clip()).data;
    same("columns can be chosen again", [row.status, row.params, row.initiative], [[{ label: "HP", value: 9, max: 9 }, { label: "気力", value: 3, max: 3 }], [{ label: "DEX", value: "14" }], 14]);
    await close();
  },

  // 1D3+DB is not rolled as it is: the damage refers to the DB of the piece
  async damage() {
    const { page, ok, same, text, clip, type, close } = await open("the DB in the damage");
    await type("#memo", "番犬\nHP 9\nこぶし 50\n1D3+DB");
    ok("a DB that the text does not tell is +0, and the page says so", /番犬: .*DB の値が見つからない.*\+0/.test(await text("#warnings")), await text("#warnings"));
    await page.click("#copyPiece");
    const copied = (await clip()).data;
    same("and the damage can be rolled", [copied.commands, copied.params], ["CCB<=50 【こぶし】\n1D3{DB} 【こぶしダメージ】", [{ label: "DB", value: "+0" }]]);
    await type("#memo", "番犬\nHP 9 DB+1D4\nこぶし 50\n1D3+DB");
    same("written later, it takes the place", [await page.isVisible("#warnings"), /DB\s*\+1D4/.test(await text("#sheet"))], [false, true]);
    await page.click("#sourceRows .chip:has-text('DB +1D4')");
    await page.selectOption("#sourceRows select", "ignore");
    same("without the parameter, the value itself goes in", (await text("#sheet .palette")).split("\n"), ["CCB<=50 【こぶし】", "1D3+1D4 【こぶしダメージ】"]);
    // the choice is remembered: back to a parameter for the rest
    await page.click("#undo");
    await type("#memo", "番犬\n装甲なし DB +1D4\nこぶし 50%\nダメージ 1D3+DB\n蹴り 40%（1D6+DB）\nHP 9 1D8");
    same("a damage on the next line, and one that is only in brackets", [(await text("#sheet .palette")).split("\n"), /DB\s*\+1D4/.test(await text("#sheet"))],
      [["CCB<=50 【こぶし】", "1D3{DB} 【こぶしダメージ】", "CCB<=40 【蹴り】", "1D6{DB} 【蹴りダメージ】"], true]);
    same("dice that were not used are pointed out", [/6 行目に読めなかった数字/.test(await text("#warnings")), await text("#sourceRows .chip.miss")], [true, "読めず: 1D8"]);
    await close();
  },

  // NPCs copied from a scenario one after another, without a thought for blank lines
  async pasting() {
    const A = "古書店の店主\nHP 12 DEX 8\n目星 60", B = "【館の番犬】\nHP：9　DEX：14\n〈噛みつく〉55％（ダメージ1D6）", C = "黒い影 ×3\nHP 20 DEX 16", D = "踊り子\nHP 9";
    const { page, ok, same, names, text, chosen, type, ctrlV, close } = await open("NPCs pasted one after another");
    const box = () => page.inputValue("#memo"), said = async () => /間に空行を入れました/.test(await text("#status")), end = [1e6, 1e6];
    await ctrlV("#memo", A);
    same("the first one", [await box(), await names(), await said()], [A, ["古書店の店主"], false]);
    await ctrlV("#memo", B.replace(/\n/g, "\r\n"), end);
    same("the second one right behind it: a blank line comes between", [await box(), await names(), await chosen()], [A + "\n\n" + B, ["古書店の店主", "館の番犬"], "館の番犬"]);
    ok("and the page says so", await said(), await text("#status"));
    await page.keyboard.press("Control+z");
    same("Ctrl+Z in the box takes the paste back", [(await box()).trimEnd(), await names()], [A, ["古書店の店主"]]);
    await page.keyboard.press("Control+z");
    same("once more: the blank line too", await box(), A);
    await page.keyboard.press("Control+y");
    await page.keyboard.press("Control+y");
    same("Ctrl+Y brings both again", [await box(), await names()], [A + "\n\n" + B, ["古書店の店主", "館の番犬"]]);
    await page.focus("#memo");
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Enter");
    await ctrlV("#memo", C + "\n\n" + D);
    same("on the next line, two at once: one blank line, and the first of the two is shown", [await box(), await names(), await chosen()],
      [[A, B, C, D].join("\n\n"), ["古書店の店主", "館の番犬", "黒い影A", "黒い影B", "黒い影C", "踊り子"], "黒い影A"]);
    await page.waitForFunction(memo => JSON.parse(localStorage.getItem("ccf-npc-piece-maker.state") || "{}").memo === memo, await box());
    await page.click("#undo");
    ok("↶ 戻す knows it as a step", !/踊り子/.test(await box()), await box());

    await type("#memo", A);
    await ctrlV("#memo", B, end);
    const spoke = await said(), more = "\n技能\n聞き耳 75 隠れる 30";
    await ctrlV("#memo", more, end);
    same("the rest of the same NPC goes on with it, and the page speaks of a blank line no more", [spoke, await box(), await names(), await said()], [true, A + "\n\n" + B + more, ["古書店の店主", "館の番犬"], false]);
    await type("#memo", A);
    await ctrlV("#memo", B, 0);
    same("in front of another: the blank line comes behind", [await box(), await names(), await chosen(), await page.$eval("#memo", m => m.selectionStart)], [B + "\n\n" + A, ["館の番犬", "古書店の店主"], "館の番犬", B.length]);
    await ctrlV("#memo", C, B.length + 1);
    same("on the blank line between two: one on each side", [await box(), await chosen()], [[B, C, A].join("\n\n"), "黒い影A"]);
    await ctrlV("#memo", D, [B.length + 2, B.length + 2 + C.length]);
    same("over one that was marked: nothing to add", await box(), [B, D, A].join("\n\n"));
    await ctrlV("#memo", C, [B.length, B.length + 2 + D.length]);
    same("over one that was marked with the blank line: it comes again", await box(), [B, C, A].join("\n\n"));
    await type("#memo", A);
    await ctrlV("#memo", B, A.length - 1);
    same("inside a line: put in as it is", await box(), A.slice(0, -1) + B + A.slice(-1));

    await type("#memo", A);
    await page.$eval("#editor", d => { d.open = true; });
    await page.fill("#editorBody input", "店主");
    await ctrlV("#memo", B, end);
    same("the box is locked during hand edits, for a paste too", [await box(), await names()], [A, ["店主"]]);
    await close();

    const old = await open("NPCs pasted where a page cannot type", {}, "none");
    await old.ctrlV("#memo", A);
    await old.ctrlV("#memo", B, end);
    old.same("the blank line comes all the same", [await old.page.inputValue("#memo"), await old.names(), await old.chosen()], [A + "\n\n" + B, ["古書店の店主", "館の番犬"], "館の番犬"]);
    await old.close();
  },

  async editing() {
    const { page, ok, same, names, text, clip, type, paste, close } = await open("hand edits and settings for all");
    await type("#memo", "黒い影 ×3\nHP 20\n\n屍食鬼 ×2\nHP 13");
    await page.click("#chars tr:nth-child(4) td.title");
    await page.click("#editor > summary");
    await page.fill("#editorBody input", "屍食鬼の長");
    same("the name can be edited, and the box is locked meanwhile", [(await names())[3], await page.isVisible("#editedNote"), await page.$eval("#memo", e => e.readOnly)], ["屍食鬼の長", true, true]);
    same("the caret stays in the field", await page.evaluate(() => document.activeElement.value), "屍食鬼の長");
    await page.click("#edCopy");
    same("複製 finds a free name", await names(), ["黒い影A", "黒い影B", "黒い影C", "屍食鬼の長", "屍食鬼の長2", "屍食鬼B"]);
    await page.click("#chars tr:nth-child(1) td.title");
    await page.click("#edCopy");
    same("a copy of 黒い影A becomes 黒い影D", (await names()).slice(0, 4), ["黒い影A", "黒い影D", "黒い影B", "黒い影C"]);
    await page.click("#edDown");
    same("↓ moves it", (await names()).slice(0, 4), ["黒い影A", "黒い影B", "黒い影D", "黒い影C"]);
    await page.click("#edDelete");
    same("deleted", (await names()).slice(0, 4), ["黒い影A", "黒い影B", "黒い影C", "屍食鬼の長"]);
    await page.click("#undo");
    same("and back", (await names()).slice(0, 4), ["黒い影A", "黒い影B", "黒い影D", "黒い影C"]);
    await page.click("#editorBody button:has-text('ステータスを追加')");
    await page.fill("#editorBody .kv.three:nth-of-type(2) input[type=text], #editorBody .kv.three:last-of-type input[type=text]", "装甲");
    ok("a status can be added", /装甲/.test(await text("#sheet")), await text("#sheet"));
    await page.click("#rebuild");
    same("入力から作り直す drops the edits", await names(), ["黒い影A", "黒い影B", "黒い影C", "屍食鬼A", "屍食鬼B"]);
    await page.click("#addChar");
    await page.keyboard.type("給仕");
    same("＋ 駒を 1 体足す: the name is ready to be typed", (await names()).slice(-1), ["給仕"]);
    await page.click("#confirmChars");
    same("confirmed with the edits", [(await names()).length, await page.isVisible("#editedNote")], [6, false]);
    await paste("#memo", "踊り子\nHP 1/1 a 1/1 b 1/1 c 1/1 d 1/1 e 1/1 f 1/1 g 1/1 h 1/1");
    await page.click("#addChar");
    await page.keyboard.type("踊り子");
    ok("the same name twice is pointed out, as it is since CCFOLIA v1.34", /同じ名前の駒があります.*見分けがつきません.*踊り子/.test(await text("#notices")), await text("#notices"));
    await page.click("#undo");
    ok("more than 8 statuses are pointed out", /8 個より多い.*踊り子/.test(await text("#notices")), await text("#notices"));

    await page.click("#tab-piece");
    await page.check("#optSecret");
    await page.fill("#optSize", "6");
    await page.fill("#optCommon", ":HP-1");
    await page.click("#chars tr:nth-child(1) td.copy button");
    const d = (await clip()).data;
    same("settings for all reach a confirmed piece", [d.secret, d.width, d.height, d.commands, "hideStatus" in d], [true, 6, 6, ":HP-1", false]);
    // lines used often: one press adds one, never twice
    await page.click("#commonAdd");
    await page.click("#commonAdd");
    ok("the same line is not added twice", /もう共通のチャットパレットに入っています/.test(await text("#status")), await text("#status"));
    await page.selectOption("#commonLine", ":HP=max");
    await page.click("#commonAdd");
    same("lines used often are added under what was typed", await page.inputValue("#optCommon"), ":HP-1\n:HP-\n:HP=max");
    await page.click("#chars tr:nth-child(1) td.copy button");
    same("and reach the copied piece", (await clip()).data.commands, ":HP-1\n:HP-\n:HP=max");
    await page.focus("#commonAdd");
    await page.keyboard.press("Control+z");
    same("Ctrl+Z takes the last one back", await page.inputValue("#optCommon"), ":HP-1\n:HP-");
    await page.click("#chars tr:nth-child(2) td.title");
    await page.uncheck("#editorBody .check:nth-of-type(1) input");
    await page.click("#chars tr:nth-child(2) td.copy button");
    same("one piece can differ", ["secret" in (await clip()).data, (await clip()).data.width], [false, 6]);
    await close();
  },

  async files() {
    const { page, ok, same, names, text, clip, copied, chosen, type, close } = await open("other sites' pieces and project files");
    await type("#memo", "店主\nHP 12");
    await page.click("details.paste > summary");
    await page.fill("#pasteJson", JSON.stringify({ kind: "character", data: { name: "探索者", initiative: 12, iconUrl: "https://example.com/a.png", status: [{ label: "HP", value: 11, max: 11 }], commands: "CCB<=50 【目星】" } }));
    await page.click("#pasteAdd");
    same("brought in as one piece", [await names(), await chosen(), await text("#chars tr:last-child td.from")], [["店主", "探索者"], "探索者", "取り込み"]);
    await page.click("#copyPiece");
    ok("without the image of the other site", !/example\.com/.test(JSON.stringify(await clip())) && (await clip()).data.name === "探索者");
    await page.fill("#pasteJson", "これは違う");
    await page.click("#pasteAdd");
    ok("something else is refused with a hint", /見つかりませんでした/.test(await text("#pasteStatus")));

    await page.click("#tab-save");
    const [file] = await Promise.all([page.waitForEvent("download"), page.click("#saveProject")]);
    const saved = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "npc-piece-")), "project.json");
    await file.saveAs(saved);
    const data = JSON.parse(fs.readFileSync(saved, "utf8"));
    ok("the project file has a name of its own and no marks", /^npc-\d{8}-\d{4}\.npc-piece\.json$/.test(file.suggestedFilename()) && data.app === "ccf-npc-piece-maker" && !("copied" in data.state), file.suggestedFilename());
    await page.click("#resetAll");
    same("最初に戻す", await text("#count"), "0");
    const openFile = async n => { await page.setInputFiles("#projectFile", saved); await page.waitForFunction(x => document.querySelector("#count").textContent === String(x), n); };
    await openFile(2);
    same("opened again, nothing marked", [await names(), await copied()], [["店主", "探索者"], [false, false]]);
    await page.click("#resetAll");
    fs.writeFileSync(saved, JSON.stringify({ app: "ccf-character-batch-maker", version: 1, state: { mode: "memo", memo: "店主\nHP 12", opts: { place: "board", size: 8 },
      kept: [{ line: "✓", name: "門番", imageKey: "k", active: true, status: [{ label: "HP", value: 5, max: 5 }], params: [], commands: "", faces: [{ label: "笑顔", imageKey: "x" }], size: null, secret: null, hideStatus: null }] } }));
    await openFile(2);
    await page.click("#chars tr:nth-child(1) td.copy button");
    same("a project of the old ZIP tool opens, faces as names", (await clip()).data, { name: "門番", initiative: 0, status: [{ label: "HP", value: 5, max: 5 }], faces: [{ iconUrl: null, label: "笑顔" }], width: 8, height: 8 });
    fs.writeFileSync(saved, '{"app":"something else"}');
    await page.setInputFiles("#projectFile", saved);
    await page.waitForFunction(() => /このツールのプロジェクトファイルではありません/.test(document.querySelector("#status").textContent));
    same("another tool's file changes nothing", await names(), ["門番", "店主"]);
    fs.rmSync(path.dirname(saved), { recursive: true });
    await close();
  },

  async refused() {
    let p = await open("navigator.clipboard refused", {}, "old");
    await p.page.click("#fillSample");
    await p.page.click("#copyPiece");
    p.same("the old way of copying works too, and the button keeps the focus", [(await p.clip()).data.name, await p.chosen(), await p.page.evaluate(() => document.activeElement.id)], ["古書店の店主", "館の番犬", "copyPiece"]);
    await p.close();
    p = await open("no way to copy", {}, "none");
    await p.page.click("#fillSample");
    await p.page.click("#copyPiece");
    p.same("the data is selected for the user", await p.page.evaluate(() => { const b = document.activeElement; return [b.id, b.selectionEnd - b.selectionStart === b.value.length, JSON.parse(b.value).data.name]; }), ["jsonText", true, "古書店の店主"]);
    p.same("and nothing is marked as copied", await p.copied(), [false, false, false, false, false]);
    await p.close();
  },

  async help() {
    let p = await open("the help on a narrow screen", { viewport: { width: 375, height: 800 } });
    p.same("starts closed", await p.page.$eval("details.help", d => d.open), false);
    await p.page.click("details.help > summary");
    await p.page.waitForFunction(() => localStorage.getItem("ccf-npc-piece-maker.help") === "open");
    await p.page.reload();
    p.same("opened by the user: open next time", await p.page.$eval("details.help", d => d.open), true);
    await p.close();
    p = await open("the help on a wide screen");
    await p.page.waitForTimeout(150);
    p.same("starts open, and nothing is remembered before the user acts", [await p.page.$eval("details.help", d => d.open), await p.page.evaluate(() => localStorage.getItem("ccf-npc-piece-maker.help"))], [true, null]);
    await p.close();
  },

  // The bar stays on the screen (at the top, or at the bottom of a narrow screen): it must not lie on what the Tab key goes to.
  async bar() {
    for (const [title, viewport] of [["the copy bar on a narrow screen", { width: 375, height: 700 }], ["the copy bar on a wide screen", { width: 1280, height: 600 }]]) {
      const { page, same, type, close } = await open(title, { viewport });
      await type("#memo", "とても長い名前のキャラクターで折り返しを確かめる\nHP 5\n目星 60\n\nとても長い名前のキャラクターで折り返しを確かめる二人目\nHP 5");
      await page.click("#copyPiece");
      await page.evaluate(() => { for (const d of document.querySelectorAll("details")) d.open = true; });
      const under = () => page.evaluate(() => {
        const e = document.activeElement, bar = document.querySelector(".copybar");
        if (!e || e === document.body) return "end";
        const a = e.getBoundingClientRect(), b = bar.getBoundingClientRect();
        const over = !bar.contains(e) && a.height < 120 && a.left < b.right && a.right > b.left && a.top < b.bottom - 1 && a.bottom > b.top + 1;
        return over ? "#" + e.id + " " + (e.textContent || "").trim().slice(0, 20) : "";
      });
      for (const [key, from] of [["Tab", "header a"], ["Shift+Tab", "footer a:last-of-type"]]) {
        const covered = [];
        let steps = 0;
        await page.focus(from);
        for (; steps < 200; steps++) {
          await page.keyboard.press(key);
          const at = await under();
          if (at === "end") break;
          if (at) covered.push(at);
        }
        same(key + " through the page: nothing under the bar", [steps > 40, covered], [true, []]);
      }
      same("the end of the page is not under it", await page.evaluate(() => {
        scrollTo(0, document.documentElement.scrollHeight);
        const b = document.querySelector(".copybar").getBoundingClientRect(), end = document.querySelector("footer").getBoundingClientRect().bottom;
        return b.top < innerHeight / 2 || end <= b.top;
      }), true);
      await close();
    }
  },

  // On the site, the withdrawn ZIP tool left its state in the same browser storage.
  async oldWork() {
    const old = { mode: "memo", memo: "", table: "", opts: { size: 4, active: true }, images: [{ id: "a", kind: "file" }], kept: [{ line: "✓", name: "門番", image: "a", status: [], params: [], faces: [{ label: "笑顔", imageId: "a", imageName: "" }] }], edited: null };
    const { page, same, names, text, close } = await open("work left by the ZIP tool", {}, "api", "", ["ccf-character-batch-maker.state", JSON.stringify(old)]);
    same("offered while nothing is entered", [await page.isVisible("#oldWork"), await text("#count")], [true, "0"]);
    await page.click("#takeOldWork");
    same("taken over", [await names(), await page.isVisible("#oldWork")], [["門番"], false]);
    await page.click("#undo");
    same("and undone", [await text("#count"), await page.isVisible("#oldWork")], ["0", true]);
    await close();
  },

  en: () => language("en", "Bookshop Owner"),
  ko: () => language("ko", "헌책방 주인"),
};

async function language(lang, first) {
  const { page, same, names, text, clip, type, close } = await open(lang, {}, "api", "?lang=" + lang);
  await page.click("#fillSample");
  for (const tab of ["piece", "save", "npc"]) await page.click("#tab-" + tab);
  await page.click("#editor > summary");
  await page.click("#copyPiece");
  await page.click("#edDelete");
  await page.click("#undo");
  await type("#memo", "Hound\nHP 9\n50 1d3+DB\nClaw 50 1d3+DB");
  await page.check('input[name="mode"][value="table"]');
  await page.click("#fillSample");
  same("nothing left untranslated", [(await clip()).data.name, await page.evaluate(() => [...I18n.missing])], [first, []]);
  // names and labels that happen to be words of the page stay as the user wrote them, also right after loading
  await page.check('input[name="mode"][value="memo"]');
  await type("#memo", "保存\nHP 3 コピー 5/5 名前 40\nメモ: 削除");
  await page.reload();
  same("the user's own words are not translated", [await names(), await text("#chars td.stat"), await text("#sheet .palette"), await text("#sourceRows .src:last-child .tx")], [["保存"], "HP 3　コピー 5", "CCB<=40 【名前】", "メモ: 削除"]);
  await close();
}

(async () => {
  browser = await chromium.launch(process.env.CHANNEL ? { channel: process.env.CHANNEL } : {});
  const results = await Promise.allSettled(Object.values(parts).map(run => run()));
  for (const r of reports) console.log(`== ${r.title}\n${r.lines.join("\n")}`);
  Object.keys(parts).forEach((name, i) => { if (results[i].status === "rejected") { failed++; console.log(`✗ ${name} stopped: ${results[i].reason.stack.split("\n").slice(0, 12).join("\n")}`); } });
  if (errors.length) { failed++; console.log("✗ errors in the console\n    " + errors.join("\n    ")); }
  await browser.close();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
