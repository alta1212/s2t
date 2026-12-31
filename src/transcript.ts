import type { Word } from "./engine/protocol";
import { isBreak } from "./subtitles";

const clock = (t: number) => {
  const s = Math.floor(t), h = Math.floor(s / 3600), mm = String(Math.floor(s / 60) % 60).padStart(h ? 2 : 1, "0");
  return `${h ? h + ":" : ""}${mm}:${String(s % 60).padStart(2, "0")}`;
};

/** The words on the page: final ones are clickable and light up during playback, partial ones run behind them. */
export class Transcript {
  /** Final words, paragraph breaks included. */
  words: Word[] = [];
  onSeek: (time: number) => void = () => {};
  /** Clickable once there is audio to play. */
  playable = false;

  private spoken: Word[] = [];        // final words without the breaks, spans[i] shows spoken[i]
  private spans: HTMLElement[] = [];
  private para: HTMLElement | null = null;
  private live = document.createElement("span");
  private current = -1;
  private userScrolled = 0;

  constructor(private root: HTMLElement) {
    this.live.className = "live";
    root.addEventListener("click", ev => {
      const w = (ev.target as Element).closest<HTMLElement>("[data-i]");
      if (w && this.playable) this.onSeek(this.spoken[Number(w.dataset.i)].start);
    });
    // reading elsewhere: do not pull the text back to the playing word for a while
    for (const type of ["wheel", "touchmove"]) root.addEventListener(type, () => { this.userScrolled = performance.now(); }, { passive: true });
    this.clear();
  }

  clear() {
    this.words = []; this.spoken = []; this.spans = [];
    this.para = null; this.current = -1; this.playable = false; this.userScrolled = 0;
    this.live.replaceChildren();
    const p = document.createElement("p");
    p.className = "empty";
    p.textContent = "Lời nói sẽ hiện ở đây. Bấm vào một chữ để nghe lại từ đúng chỗ đó.";
    this.root.replaceChildren(p);
  }

  /** reveal: words appear one after another (a file's text arrives in large pieces). */
  append(words: Word[], reveal = false) {
    if (!words.length) return;
    const follow = this.atEnd();
    this.words.push(...words);
    let n = 0;
    for (const w of words) {
      if (isBreak(w)) { this.para = null; continue; }
      const span = document.createElement("span");
      span.className = "w";
      span.dataset.i = String(this.spoken.length);
      span.textContent = w.text;
      if (reveal) { span.classList.add("in"); span.style.animationDelay = `${Math.min(n++ * 15, 900)}ms`; }
      const p = this.para ?? this.newPara(w.start);
      if (p.querySelector(".w") && !w.join) p.append(" ");
      p.append(span);
      this.spoken.push(w);
      this.spans.push(span);
    }
    this.placeLive();
    if (follow) this.toEnd();
  }

  replace(words: Word[]) {
    const { playable } = this;
    this.clear();
    this.playable = playable;
    this.append(words);
  }

  partial(open: Word[], tail: Word[]) {
    const follow = this.atEnd();
    const nodes: (Node | string)[] = [];
    let first = true;
    for (const [ws, cls] of [[open, "open"], [tail, "tail"]] as const) for (const w of ws) {
      if (isBreak(w)) continue;
      const span = document.createElement("span");
      span.className = cls;
      span.textContent = w.text;
      if (!w.join && (!first || this.para)) nodes.push(" ");
      nodes.push(span);
      first = false;
    }
    this.live.replaceChildren(...nodes);
    this.placeLive();
    if (follow) this.toEnd();
  }

  /** Lights up the word spoken at `time`. */
  highlight(time: number) {
    let lo = 0, hi = this.spoken.length; // the last word that starts at or before time
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.spoken[mid].start <= time + 0.01) lo = mid + 1; else hi = mid; }
    const i = lo - 1;
    if (i === this.current) return;
    this.spans[this.current]?.classList.remove("now");
    this.current = i;
    const el = this.spans[i];
    if (!el) return;
    el.classList.add("now");
    if (performance.now() - this.userScrolled < 4000) return;
    const box = this.root.getBoundingClientRect(), r = el.getBoundingClientRect();
    if (r.top < box.top + 40 || r.bottom > box.bottom - box.height * 0.3)
      this.root.scrollBy({ top: r.top - box.top - box.height * 0.35, behavior: "smooth" });
  }

  /** The word `step` words from the current one. */
  step(step: number) {
    const w = this.spoken[Math.max(0, Math.min(this.spoken.length - 1, this.current + step))];
    if (w && this.playable) { this.userScrolled = 0; this.onSeek(w.start); }
  }

  private newPara(start: number) {
    this.root.querySelector(".empty")?.remove();
    const p = document.createElement("p"), time = document.createElement("time");
    time.textContent = clock(start);
    p.append(time);
    this.root.append(p);
    return this.para = p;
  }
  private placeLive() {
    if (!this.live.childNodes.length) { this.live.remove(); return; }
    this.root.querySelector(".empty")?.remove();
    (this.para ?? this.root).append(this.live);
  }
  private atEnd() { const r = this.root; return r.scrollTop + r.clientHeight >= r.scrollHeight - 60; }
  private toEnd() { this.root.scrollTop = this.root.scrollHeight; }
}
