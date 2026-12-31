import { decodeFile, Mic, RATE, toWav } from "./audio";
import { Recognizer } from "./engine/client";
import { LANGUAGES } from "./languages";
import { type Cue, toCues, toJson, toSrt, toText, toVtt } from "./subtitles";
import { Transcript } from "./transcript";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const lang = $<HTMLSelectElement>("lang"), record = $<HTMLButtonElement>("record"), open = $<HTMLButtonElement>("open");
const file = $<HTMLInputElement>("file"), stage = $("stage"), player = $<HTMLVideoElement>("player");
const meter = $<HTMLCanvasElement>("meter"), caption = $("caption"), progress = $<HTMLProgressElement>("progress");
const textView = $("text"), jsonView = $("json"), exportsBar = $("exports");

const engine = new Recognizer();
const transcript = new Transcript(textView);

type State = "loading" | "idle" | "busy" | "recording";
let state: State = "loading";
let source = { name: "", language: "", duration: 0 };
let cues: Cue[] = [];
let recorded: Float32Array[] = [];
let mic: Mic | null = null;
let fromFile = false;

// ---- status ----
function setState(s: State) {
  state = s;
  const rec = s === "recording";
  record.disabled = s === "loading" || s === "busy";
  open.disabled = lang.disabled = s !== "idle";
  record.classList.toggle("on", rec);
  record.querySelector("span")!.textContent = rec ? "Dừng" : "Ghi âm";
  const ready = s === "idle" && transcript.words.length > 0;
  for (const b of exportsBar.querySelectorAll("button")) b.disabled = !ready;
  exportsBar.querySelector<HTMLButtonElement>("[data-export=wav]")!.hidden = !recorded.length;
  if (s === "idle") { progress.hidden = true; renderJson(); }
}
const say = (text: string) => { $("status").textContent = text; };
/** value 0..1, or null while the amount is unknown. */
function bar(value: number | null) {
  progress.hidden = false;
  if (value === null) progress.removeAttribute("value"); else progress.value = value;
}
function failed(what: string, err: unknown) {
  console.error(err);
  say(`${what}: ${err instanceof Error ? err.message : err}`);
}

// ---- media ----
function setMedia(blob: Blob | null, kind: "empty" | "recording" | "audio" | "video") {
  if (player.src) { player.pause(); URL.revokeObjectURL(player.src); }
  if (blob) player.src = URL.createObjectURL(blob); else { player.removeAttribute("src"); player.load(); }
  stage.dataset.kind = kind;
  caption.replaceChildren();
  shownCue = null;
}
// a file named like a video may hold only sound, and the other way round
player.addEventListener("loadedmetadata", () => { stage.dataset.kind = player.videoWidth ? "video" : "audio"; });

let shownCue: Cue | null = null;
function tick() {
  const t = player.currentTime;
  transcript.highlight(t);
  const cue = cues.findLast(c => c.start <= t + 0.01 && t < c.end + 0.25) ?? null;
  if (cue !== shownCue) {
    shownCue = cue;
    caption.replaceChildren(...(cue?.words ?? []).flatMap((w, i) => {
      const s = document.createElement("span");
      s.textContent = w.text;
      return i && !w.join ? [" ", s] : [s];
    }));
  }
  if (cue) {
    const now = cue.words.findLastIndex(w => w.start <= t + 0.01);
    [...caption.children].forEach((s, i) => { s.className = i === now ? "now" : i < now ? "said" : ""; });
  }
}
let looping = false;
function loop() {
  tick();
  looping = !player.paused && !player.ended;
  if (looping) requestAnimationFrame(loop);
}
player.addEventListener("play", () => { if (!looping) { looping = true; loop(); } });
player.addEventListener("seeked", tick);

transcript.onSeek = t => {
  player.currentTime = t;
  player.play().catch(err => failed("Không phát được", err));
};
textView.addEventListener("keydown", ev => {
  if (!transcript.playable || ev.ctrlKey || ev.metaKey || ev.altKey) return;
  if (ev.key === "ArrowRight") transcript.step(1);
  else if (ev.key === "ArrowLeft") transcript.step(-1);
  else if (ev.key === " ") { if (player.paused) player.play().catch(console.warn); else player.pause(); }
  else return;
  ev.preventDefault();
});
$("full").addEventListener("click", () => {
  if (document.fullscreenElement) document.exitFullscreen(); else stage.requestFullscreen?.();
});
document.addEventListener("fullscreenchange", () => { $("full").textContent = document.fullscreenElement ? "Thu nhỏ" : "Toàn màn hình"; });

// ---- recognition ----
engine.onEvents = events => {
  for (const e of events) {
    if (e.type === "partial") transcript.partial(e.open, e.tail);
    else {
      transcript.partial([], []);
      if (e.type === "commit") transcript.append(e.words, fromFile); else transcript.replace(e.words);
    }
  }
};
engine.onProgress = done => { bar(done); say(`Đang nhận dạng… ${Math.round(done * 100)}%`); };
engine.onError = err => {
  failed("Lỗi nhận dạng", err);
  if (state === "recording") void stopRecording();
};

const selected = () => LANGUAGES[Number(lang.value)];
async function loadModel() {
  const { model } = selected();
  say("Đang tải mô hình…");
  bar(null);
  await engine.load(model, (got, total) => {
    bar(total ? got / total : null);
    say(got === total ? "Đang nạp mô hình…" : `Đang tải mô hình… ${(got / 1e6).toFixed(0)}${total ? ` / ${(total / 1e6).toFixed(0)}` : ""} MB`);
  });
}
function begin(name: string) {
  transcript.clear();
  textView.classList.remove("playable");
  cues = [];
  recorded = [];
  source = { name, language: selected().code, duration: 0 };
}
function finish() {
  cues = toCues(transcript.words);
  transcript.playable = true;
  textView.classList.toggle("playable", transcript.words.length > 0);
  setState("idle");
  tick();
}

async function transcribeFile(f: File) {
  if (state !== "idle") return;
  begin(f.name);
  setState("busy");
  fromFile = true;
  setMedia(f, f.type.startsWith("video") ? "video" : "audio");
  try {
    say(`Đang đọc ${f.name}…`);
    bar(null);
    const pcm = await decodeFile(f).catch(err => {
      console.error(err);
      throw new Error("trình duyệt không giải mã được âm thanh trong tệp này. Hãy thử MP4, WebM, MP3, WAV hoặc M4A");
    });
    source.duration = pcm.length / RATE;
    await loadModel();
    engine.onProgress(0);
    const { model, code } = selected();
    const speed = await engine.transcribe(model, code, pcm);
    finish();
    say(transcript.words.length ? `Xong, nhanh gấp ${speed.toFixed(0)} lần thời gian thực. Bấm vào chữ để nghe.` : "Không nhận ra lời nói nào. Hãy kiểm tra ngôn ngữ đã chọn.");
  } catch (err) {
    finish();
    failed("Không xử lý được tệp", err);
  }
}

async function startRecording() {
  if (state !== "idle") return;
  begin(`ghi-am-${new Date().toLocaleString("sv").replace(/[ :]/g, "-")}`);
  setState("busy");
  fromFile = false;
  setMedia(null, "recording");
  levels.fill(0);
  drawMeter();
  let samples = 0;
  try {
    await loadModel();
    progress.hidden = true;
    say("Đang chờ quyền dùng micro…");
    const { model, code } = selected();
    engine.start(model, code);
    mic = new Mic(pcm => {
      recorded.push(pcm.slice());
      samples += pcm.length;
      pushLevel(pcm);
      engine.push(pcm);
      const s = Math.floor(samples / RATE);
      if (s !== Math.floor((samples - 640) / RATE)) timer(s);
    });
    await mic.open();
    setState("recording");
    say("Đang nghe…");
    timer(0);
  } catch (err) {
    mic?.close();
    mic = null;
    await engine.stop().catch(console.warn);
    setMedia(null, "empty");
    setState("idle");
    const name = err instanceof DOMException ? err.name : "";
    failed("Không ghi âm được", name === "NotAllowedError" ? "bạn chưa cho phép trang dùng micro"
      : name === "NotFoundError" ? "không tìm thấy micro nào" : err);
  }
}
const timer = (s: number) => { stage.dataset.time = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

async function stopRecording() {
  mic?.close();
  mic = null;
  setState("busy");
  say("Đang hoàn thiện văn bản…");
  let error: unknown = null;
  await engine.stop().catch(err => { error = err; });
  source.duration = recorded.reduce((s, c) => s + c.length, 0) / RATE;
  setMedia(recorded.length ? toWav(recorded) : null, recorded.length ? "audio" : "empty");
  finish();
  if (error) failed("Lỗi nhận dạng", error);
  else say(transcript.words.length ? "Đã ghi xong. Bấm vào chữ để nghe." : "Không nhận ra lời nói nào. Hãy kiểm tra micro và ngôn ngữ đã chọn.");
}

// ---- level meter ----
const levels = new Float32Array(64);
function pushLevel(pcm: Float32Array) {
  let e = 0;
  for (const v of pcm) e += v * v;
  levels.copyWithin(0, 1);
  levels[levels.length - 1] = Math.max(0, Math.min(1, (10 * Math.log10(e / pcm.length + 1e-9) + 60) / 50));
  drawMeter();
}
function drawMeter() {
  const w = meter.width = meter.clientWidth * devicePixelRatio, h = meter.height = meter.clientHeight * devicePixelRatio;
  const g = meter.getContext("2d")!, step = w / levels.length;
  g.fillStyle = getComputedStyle(meter).color;
  levels.forEach((v, i) => {
    const bh = Math.max(step * 0.5, v * h);
    g.beginPath();
    g.roundRect(i * step + step * 0.25, (h - bh) / 2, step * 0.5, bh, step * 0.25);
    g.fill();
  });
}

// ---- views and export ----
const asJson = () => toJson(transcript.words, { source: source.name, language: source.language, duration: source.duration });
function renderJson() { if (!jsonView.hidden) jsonView.textContent = transcript.words.length ? asJson() : "Chưa có dữ liệu."; }
for (const b of document.querySelectorAll<HTMLButtonElement>("[data-view]")) b.addEventListener("click", () => {
  const json = b.dataset.view === "json";
  jsonView.hidden = !json;
  textView.hidden = json;
  for (const o of document.querySelectorAll("[data-view]")) o.setAttribute("aria-pressed", String(o === b));
  renderJson();
});

function download(blob: Blob, ext: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${source.name.replace(/\.[^.]+$/, "")}.${ext}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
exportsBar.addEventListener("click", async ev => {
  const kind = (ev.target as HTMLElement).dataset.export, ws = transcript.words;
  if (kind === "srt") download(new Blob([toSrt(ws)], { type: "application/x-subrip" }), "srt");
  else if (kind === "vtt") download(new Blob([toVtt(ws)], { type: "text/vtt" }), "vtt");
  else if (kind === "json") download(new Blob([asJson()], { type: "application/json" }), "json");
  else if (kind === "txt") download(new Blob([toText(ws)], { type: "text/plain" }), "txt");
  else if (kind === "wav") download(toWav(recorded), "wav");
  else if (kind === "copy") {
    try {
      await navigator.clipboard.writeText(jsonView.hidden ? toText(ws) : asJson());
      say("Đã sao chép.");
    } catch (err) { failed("Không sao chép được", err); }
  }
});

// ---- input ----
record.addEventListener("click", () => state === "recording" ? stopRecording() : startRecording());
open.addEventListener("click", () => file.click());
file.addEventListener("change", () => {
  const f = file.files?.[0];
  file.value = ""; // the same file can be picked again
  if (f) void transcribeFile(f);
});
document.addEventListener("dragover", ev => { ev.preventDefault(); stage.classList.toggle("drop", state === "idle"); });
document.addEventListener("dragleave", ev => { if (!ev.relatedTarget) stage.classList.remove("drop"); });
document.addEventListener("drop", ev => {
  ev.preventDefault();
  stage.classList.remove("drop");
  const f = ev.dataTransfer?.files[0];
  if (f) void transcribeFile(f);
});

LANGUAGES.forEach((l, i) => lang.add(new Option(l.name, String(i))));
lang.value = String(Math.max(0, LANGUAGES.findIndex(l => l.code === localStorage.getItem("lang"))));
lang.addEventListener("change", () => localStorage.setItem("lang", selected().code));

setState("loading");
bar(null);
engine.init().then(() => {
  setState("idle");
  say(`Sẵn sàng (${engine.threads} luồng). Mỗi mô hình ngôn ngữ nặng khoảng 35 MB, chỉ tải khi dùng lần đầu.`);
}, err => { progress.hidden = true; failed("Không khởi động được", err); });
