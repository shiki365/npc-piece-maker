/*!
 * piece.v1.js - a character of the list -> what is pasted into CCFOLIA (no UI)
 *
 * CCFOLIA's official Clipboard API (beta, since v1.19.0): a JSON string pasted on the board makes one piece.
 *   https://docs.ccfolia.com/developer-api/clipboard-api   (read 2026-12-24, when CCFOLIA was 1.38)
 *   { "kind": "character", "data": Partial<Character> }
 *
 * Only fields of that page are written, and only the ones that say something: the rest is left to CCFOLIA's
 * own defaults. Never written:
 *   iconUrl          "You can not set external data for iconUrl and faces[].iconUrl"
 *   x, y, active     "the default value takes precedence"
 *   angle, owner     nothing to say about them
 * faces therefore carry their labels only (iconUrl: null); the images are chosen in CCFOLIA.
 *
 *   NpcPiece.data(c, opts) -> the data object, NpcPiece.text(c, opts) -> the JSON string to copy
 *   NpcPiece.mark(text)    -> a short fingerprint, to remember which pieces were copied as they are now
 *   opts: { size, commonCommands, secret, hideStatus }: what a character follows where it says null
 */
(function (root) {
  "use strict";

  const COLOR = "#888888"; // CCFOLIA's own color for a new piece: not worth writing
  const finite = v => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const text = v => String(v == null ? "" : v);
  const own = (value, common) => (value == null ? common : value);

  // CCFOLIA's dice (BCDice) are read up to the first space: CCB<=45【しっぽ】 rolls nothing, CCB<=45 【しっぽ】 does.
  // spaced() puts the space in where a line has none. Other names than 【】 count only behind a target: 1d6匹 is no roll.
  const DICE = /^\s*s?(?:CCB?(?![a-z])|\d*d\d|\d+dm|(?:RES|CBR)B?\()/i;
  const TARGET = /<=|^\s*s?(?:RES|CBR)/i;
  const NAME = /(?![ -~])[\p{L}\p{Ps}]/u; // a letter or an opening bracket, but not of the dice themselves
  function spaced(line) {
    const half = line.replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0)); // CCFOLIA reads them alike
    const dice = /^\s*(?:\{[^{}]*\}|[!-[\]-z|~])*/.exec(half)[0], next = half[dice.length] || "";
    if (!DICE.test(dice) || !(/【/.test(next) || (TARGET.test(dice) && NAME.test(next)))) return line;
    const end = dice.replace(/[^0-9a-z)\]}]+$/i, "").length; // CCB<=45(しっぽ): in front of the bracket
    return line.slice(0, end) + " " + line.slice(end);
  }

  function data(c, opts) {
    const o = opts || {};
    const d = { name: text(c.name), initiative: finite(c.initiative) };
    if (text(c.memo).trim()) d.memo = c.memo;
    if (text(c.externalUrl).trim()) d.externalUrl = c.externalUrl.trim();
    const status = (c.status || []).filter(s => text(s.label).trim() || s.value || s.max)
      .map(s => ({ label: text(s.label), value: finite(s.value), max: finite(s.max) }));
    if (status.length) d.status = status;
    const params = (c.params || []).filter(p => text(p.label).trim() || text(p.value).trim())
      .map(p => ({ label: text(p.label), value: text(p.value) }));
    if (params.length) d.params = params;
    const faces = (c.faces || []).map(text).filter(label => label.trim());
    if (faces.length) d.faces = faces.map(label => ({ iconUrl: null, label }));
    const size = own(c.size, o.size);
    if (size != null) { d.width = size; d.height = size; }
    if (own(c.secret, o.secret)) d.secret = true;
    if (c.invisible) d.invisible = true;
    if (own(c.hideStatus, o.hideStatus)) d.hideStatus = true;
    if (c.color && c.color.toLowerCase() !== COLOR) d.color = c.color;
    const commands = [c.commands, o.commonCommands].map(text).filter(s => s.trim()).join("\n");
    if (commands) d.commands = commands.split("\n").map(spaced).join("\n");
    return d;
  }

  const toText = (c, opts) => JSON.stringify({ kind: "character", data: data(c, opts) });

  // cyrb53: a 53-bit hash of a string (public domain), written in base 36
  function mark(s) {
    let a = 0xdeadbeef, b = 0x41c6ce57;
    for (let i = 0; i < s.length; i++) {
      const ch = s.charCodeAt(i);
      a = Math.imul(a ^ ch, 2654435761);
      b = Math.imul(b ^ ch, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
  }

  root.NpcPiece = { data, text: toText, mark, COLOR };
})(typeof window !== "undefined" ? window : globalThis);
