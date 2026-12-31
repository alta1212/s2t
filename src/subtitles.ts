import type { Word } from "./engine/protocol";

export interface Cue { start: number; end: number; words: Word[] }

const MAX_WIDTH = 80;   // two lines
const LINE = 42;
const MAX_SECONDS = 6;
const MAX_GAP = 0.7;    // a pause this long starts a new cue
const MIN_SECONDS = 1;

export const isBreak = (w: Word) => w.text.trim() === "";
export const joinWords = (ws: Word[]) => ws.reduce((s, w, i) => s + (i && !w.join ? " " : "") + w.text, "");
/** Characters, East Asian ones counted twice. */
const width = (s: string) => [...s].reduce((n, c) => n + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]/.test(c) ? 2 : 1), 0);

export function toCues(words: Word[]): Cue[] {
  const cues: Cue[] = [];
  let cur: Word[] = [];
  const flush = () => {
    if (cur.length) cues.push({ start: cur[0].start, end: cur[cur.length - 1].end, words: cur });
    cur = [];
  };
  for (const w of words) {
    if (isBreak(w)) { flush(); continue; }
    if (cur.length) {
      const last = cur[cur.length - 1], w0 = width(joinWords(cur));
      if (w.start - last.end > MAX_GAP
        || w.end - cur[0].start > MAX_SECONDS
        || w0 + 1 + width(w.text) > MAX_WIDTH
        || (/[.?!…。？！।۔]["'”’»)]*$/.test(last.text) && w0 >= 12)
        || (/[,;:，；：、]$/.test(last.text) && w0 >= 50)) flush();
    }
    cur.push(w);
  }
  flush();
  // short cues stay up long enough to read, without running into the next one
  cues.forEach((c, i) => {
    const next = cues[i + 1]?.start ?? Infinity;
    c.end = Math.max(c.end, Math.min(next, c.start + MIN_SECONDS));
    if (c.end > next) c.end = Math.max(next, c.start);
  });
  return cues;
}

/** One line, or two of about the same length. */
function wrap(ws: Word[]) {
  const all = joinWords(ws);
  if (width(all) <= LINE) return all;
  let best = 1, diff = Infinity;
  for (let i = 1; i < ws.length; i++) {
    if (ws[i].join && width(ws[i].text) === ws[i].text.length) continue; // not inside a word
    const d = Math.abs(width(joinWords(ws.slice(0, i))) - width(joinWords(ws.slice(i))));
    if (d < diff) { diff = d; best = i; }
  }
  return diff === Infinity ? all : `${joinWords(ws.slice(0, best))}\n${joinWords(ws.slice(best))}`;
}

function stamp(sec: number, sep: string) {
  const ms = Math.round(sec * 1000), p = (n: number, l = 2) => String(Math.floor(n)).padStart(l, "0");
  return `${p(ms / 3600000)}:${p(ms / 60000 % 60)}:${p(ms / 1000 % 60)}${sep}${p(ms % 1000, 3)}`;
}
export const toSrt = (words: Word[]) =>
  toCues(words).map((c, i) => `${i + 1}\n${stamp(c.start, ",")} --> ${stamp(c.end, ",")}\n${wrap(c.words)}\n`).join("\n");
export const toVtt = (words: Word[]) => "WEBVTT\n\n" +
  toCues(words).map(c => `${stamp(c.start, ".")} --> ${stamp(c.end, ".")}\n${wrap(c.words).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}\n`).join("\n");

export function toParagraphs(words: Word[]): Word[][] {
  const out: Word[][] = [[]];
  for (const w of words) if (isBreak(w)) out.push([]); else out[out.length - 1].push(w);
  return out.filter(p => p.length);
}
export const toText = (words: Word[]) => toParagraphs(words).map(joinWords).join("\n\n");

export function toJson(words: Word[], meta: { source: string; language: string; duration: number }) {
  const sec = (n: number) => Math.round(n * 1000) / 1000;
  const plain = (w: Word) => ({ text: w.text, start: sec(w.start), end: sec(w.end) });
  return JSON.stringify({
    ...meta,
    duration: sec(meta.duration),
    text: toText(words),
    segments: toCues(words).map((c, id) => ({
      id, start: sec(c.start), end: sec(c.end), text: joinWords(c.words), words: c.words.map(plain),
    })),
  }, null, 2);
}
