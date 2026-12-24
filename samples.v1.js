/*!
 * samples.v1.js - i18n:off. The examples behind "例を入れる", one set per language (no UI)
 *
 * Example data, not texts of the page: each language has its own, written as a user of that language
 * would paste it (the readers understand English labels such as memo: and name as well). The Japanese
 * one shows two ways of writing: plain notes, and the style of a scenario's NPC data.
 */
(function (root) {
  "use strict";

  const table = rows => rows.map(r => r.join("\t")).join("\n");

  root.NpcSamples = {
    ja: {
      table: table([
        ["名前", "HP", "MP", "DEX", "回避", "チャットパレット", "メモ"],
        ["古書店の店主", "12", "13", "8", "16", '"CCB<=60 【目星】\nCCB<={回避} 【回避】"', "58 歳。片目が悪い"],
        ["館の番犬", "9", "7", "14", "28", '"CCB<=55 【噛みつく】\n1d6 【噛みつくダメージ】"', ""],
        ["黒い影", "20", "", "16", "40", "CCB<=70 【かぎ爪】", ""],
      ]),
      memo: [
        "古書店の店主", "HP 12  MP 13  SAN 60/99", "STR 9  DEX 8  DB +0", "目星 60 / 図書館 75 / こぶし 50 1d3", "メモ: 58 歳。片目が悪い", "台詞: いらっしゃい。ゆっくり見ていって", "",
        "■館の番犬(やかたのばんけん)", "STR12 CON10 SIZ8 POW7 DEX14", "HP：9　MP：7　DB：なし", "〈噛みつく〉55％　ダメージ 1D6、〈追跡〉80％", "",
        "黒い影 ×3", "HP 20  DEX 16  装甲 2", "かぎ爪 70 1d6+1d4 / 回避 40",
      ].join("\n"),
    },
    en: {
      table: table([
        ["name", "HP", "MP", "DEX", "Dodge", "commands", "memo"],
        ["Bookshop Owner", "12", "13", "8", "16", '"CCB<=60 【Spot Hidden】\nCCB<={Dodge} 【Dodge】"', "58, blind in one eye"],
        ["Mansion Hound", "9", "7", "14", "28", '"CCB<=55 【Bite】\n1d6 【Bite damage】"', ""],
        ["Black Shadow", "20", "", "16", "40", "CCB<=70 【Claw】", ""],
      ]),
      memo: [
        "Bookshop Owner", "HP 12  MP 13  SAN 60/99", "STR 9  DEX 8  DB +0", "Spot Hidden 60 / Library Use 75 / Fist 50 1d3", "memo: 58, blind in one eye", "speech: Welcome. Take your time.", "",
        "Mansion Hound", "STR 12  CON 10  SIZ 8  POW 7  DEX 14", "HP 9  MP 7", "Bite 55 1d6 / Track 80", "",
        "Black Shadow x3", "HP 20  DEX 16", "Claw 70 1d6+1d4 / Dodge 40",
      ].join("\n"),
    },
    ko: {
      table: table([
        ["name", "HP", "MP", "DEX", "회피", "commands", "memo"],
        ["헌책방 주인", "12", "13", "8", "16", '"CCB<=60 【관찰력】\nCCB<={회피} 【회피】"', "58세. 한쪽 눈이 나쁘다"],
        ["저택의 파수견", "9", "7", "14", "28", '"CCB<=55 【물기】\n1d6 【물기 대미지】"', ""],
        ["검은 그림자", "20", "", "16", "40", "CCB<=70 【발톱】", ""],
      ]),
      memo: [
        "헌책방 주인", "HP 12  MP 13  SAN 60/99", "STR 9  DEX 8  DB +0", "관찰력 60 / 자료조사 75 / 주먹 50 1d3", "memo: 58세. 한쪽 눈이 나쁘다", "대사: 어서 오세요. 천천히 보세요.", "",
        "저택의 파수견", "STR 12  CON 10  SIZ 8  POW 7  DEX 14", "HP 9  MP 7", "물기 55 1d6 / 추적 80", "",
        "검은 그림자 x3", "HP 20  DEX 16", "발톱 70 1d6+1d4 / 회피 40",
      ].join("\n"),
    },
  };
})(typeof window !== "undefined" ? window : globalThis);
