// Recognition worker. All session logic (streaming, VAD, end of turn) is in the library; this moves bytes and JSON.
import type { Detection, EngineEvent, FromWorker, ToWorker } from "./protocol";
import { instantiate, type Wasm } from "./wasm";

const RATE = 16000;
const BEAM = 1; // full-context pass, greedy: beam 4 is ~20% slower in WASM
const ERR = 512;

let W: Wasm;
let vad: Uint8Array, para: Uint8Array | null;
let session = 0, sessionId = 0;
let lid = 0, lidLangs: string[] = [];
const models: Record<string, number> = {};

const send = (m: FromWorker) => postMessage(m);
const mem = () => new Uint8Array(W.memory.buffer);

function str(p: number) {
  if (!p) return "";
  const m = mem();
  return new TextDecoder().decode(m.slice(p, m.indexOf(0, p)));
}
function withBytes<T>(b: Uint8Array, f: (p: number, n: number) => T): T {
  const p = W.ex.tinyasr_alloc(b.length);
  mem().set(b, p);
  try { return f(p, b.length); } finally { W.ex.tinyasr_dealloc(p, b.length); }
}
const withPcm = <T>(a: Float32Array, f: (p: number) => T) =>
  withBytes(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), p => f(p));

/** Calls f with an error buffer; throws the library's message when f returns NULL / 0. */
function checked(what: string, f: (err: number) => number): number {
  const err = W.ex.tinyasr_alloc(ERR);
  mem()[err] = 0;
  try {
    const p = f(err);
    if (!p) throw new Error(str(err) || what);
    return p;
  } finally { W.ex.tinyasr_dealloc(err, ERR); }
}
const withLang = (lang: string, f: (l: number) => number) => withBytes(new TextEncoder().encode(lang + "\0"), f);

/**
 * The model file with the VAD threshold at 0, so nothing is skipped: Silero does not take singing for speech.
 * "vad_on" / "vad_off" are settings of the format (TZF7): magic, u32 n, n × (str, i32), u32 n, n × (str, str), tensors...
 */
function withoutVad(b: Uint8Array): Uint8Array {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let o = 4;
  const u32 = () => { o += 4; return v.getUint32(o - 4, true); };
  for (let n = u32(); n--;) o += 2 + v.getUint16(o, true) + 4;
  const at = o, count = u32();
  const strings = ["vad_on", "0.00", "vad_off", "0.00000"]; // 32 bytes: the tensors after them stay 4-byte aligned
  const add = new Uint8Array(4 + strings.reduce((s, t) => s + 2 + t.length, 0)), a = new DataView(add.buffer);
  a.setUint32(0, count + 2, true);
  let q = 4;
  for (const t of strings) { a.setUint16(q, t.length, true); add.set(new TextEncoder().encode(t), q + 2); q += 2 + t.length; }
  // the format reads settings into a map, so ours must come after any the file has
  for (let n = count; n--;) { o += 2 + v.getUint16(o, true); o += 2 + v.getUint16(o, true); }
  const out = new Uint8Array(b.length + add.length - 4);
  out.set(b.subarray(0, at));
  out.set(add.subarray(0, 4), at);
  out.set(b.subarray(at + 4, o), at + 4);
  out.set(add.subarray(4), o);
  out.set(b.subarray(o), o + add.length - 4);
  return out;
}

function loadModel(name: string, buf: ArrayBuffer, music: boolean) {
  if (models[name]) return;
  const file = new Uint8Array(buf);
  const m = withBytes(music ? withoutVad(file) : file, (a, an) => withBytes(vad, (v, vn) =>
    checked("could not load the model", err => W.ex.tinyasr_load(a, an, v, vn, err, ERR))));
  if (para) withBytes(para, (p, n) => checked("could not load the paragraph model", err => W.ex.tinyasr_set_para(m, p, n, err, ERR)));
  if (W.helpers) W.ex.tinyasr_set_parallel_for(m, W.ex.tinyasr_web_parallel_for(), 0, W.helpers + 1);
  models[name] = m;
}

function loadLid(buf: ArrayBuffer) {
  if (lid) return;
  const m = withBytes(new Uint8Array(buf), (p, n) => W.ex.tinylid_load(p, n));
  if (!m) throw new Error("could not load the language detector");
  withBytes(vad, (p, n) => W.ex.tinylid_set_vad(m, p, n));
  if (W.helpers) W.ex.tinylid_set_parallel_for(m, W.ex.tinyasr_web_parallel_for(), 0, W.helpers + 1);
  lidLangs = Array.from({ length: W.ex.tinylid_num_languages(m) }, (_, i) => str(W.ex.tinylid_language(m, i)));
  lid = m;
}
function predict(pcm: Float32Array): Float32Array {
  const n = lidLangs.length, out = W.ex.tinyasr_alloc(n * 4);
  try {
    const f = W.helpers ? W.ex.tinylid_predict_parallel : W.ex.tinylid_predict;
    if (withPcm(pcm, p => f(lid, p, pcm.length, RATE, 0, out)) !== 0) throw new Error("language detection failed");
    return new Float32Array(W.memory.buffer, out, n).slice();
  } finally { W.ex.tinyasr_dealloc(out, n * 4); }
}
function detect(pcm: Float32Array): Detection {
  const window = 30 * RATE, out = W.ex.tinyasr_alloc(pcm.length * 4);
  let speech: Float32Array;
  try {
    const n = Number(withPcm(pcm, p => W.ex.tinylid_speech(lid, p, pcm.length, out)));
    speech = new Float32Array(W.memory.buffer, out, Math.max(0, n)).slice();
  } finally { W.ex.tinyasr_dealloc(out, pcm.length * 4); }
  let probs: Float32Array;
  if (speech.length >= RATE / 2) probs = predict(speech.subarray(0, window));
  else {
    // no speech, maybe a song: the average over windows spread across it
    const k = Math.min(6, Math.ceil(pcm.length / window));
    probs = new Float32Array(lidLangs.length);
    for (let i = 0; i < k; i++) {
      const o = Math.floor(i * Math.max(0, pcm.length - window) / Math.max(1, k - 1));
      predict(pcm.subarray(o, o + window)).forEach((p, j) => { probs[j] += p / k; });
    }
  }
  const top = [...probs].map((p, i) => ({ lang: lidLangs[i], p })).sort((a, b) => b.p - a.p);
  return { speech: speech.length / RATE, top };
}

const emit = (json: number) => {
  const events: EngineEvent[] = JSON.parse(str(json) || "[]");
  if (events.length) send({ type: "events", session: sessionId, events });
};
function stop() {
  if (!session) return;
  emit(W.ex.tinyasr_session_finish(session));
  W.ex.tinyasr_session_free(session);
  session = 0;
}

function transcribe(id: number, model: string, lang: string, pcm: Float32Array) {
  const t = performance.now(), total = pcm.length / RATE;
  const f = withLang(lang, l => checked("could not start", err => W.ex.tinyasr_file_new(models[model], l, BEAM, err, ERR)));
  const drain = () => {
    for (let r; (r = W.ex.tinyasr_file_next(f));) {
      send({ type: "events", session: sessionId, events: [{ type: "commit", words: JSON.parse(str(r)) }] });
      send({ type: "progress", done: Math.min(1, W.ex.tinyasr_file_position(f) / total) });
    }
  };
  try {
    for (let o = 0; o < pcm.length; o += 5 * RATE) {
      const c = pcm.subarray(o, o + 5 * RATE);
      withPcm(c, p => W.ex.tinyasr_file_push(f, p, c.length));
      drain();
    }
    W.ex.tinyasr_file_finish(f);
    drain();
  } finally { W.ex.tinyasr_file_free(f); }
  send({ type: "filedone", id, speed: total / ((performance.now() - t) / 1000) });
}

onmessage = async (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  try {
    switch (m.type) {
      case "init":
        vad = new Uint8Array(m.vad);
        para = m.para && new Uint8Array(m.para);
        W = await instantiate(m.wasm, m.mt, m.threads);
        return send({ type: "ready", id: m.id, threads: W.helpers + 1 });
      case "model":
        loadModel(m.name, m.buf, m.music);
        return send({ type: "loaded", id: m.id });
      case "unload":
        if (models[m.name]) { W.ex.tinyasr_free(models[m.name]); delete models[m.name]; }
        return;
      case "lid":
        loadLid(m.buf);
        return send({ type: "loaded", id: m.id });
      case "detect":
        return send({ type: "detected", id: m.id, result: detect(m.pcm) });
      case "start":
        stop();
        sessionId = m.session;
        session = withLang(m.lang, l => checked("could not start", err =>
          W.ex.tinyasr_session_new(models[m.model], l, W.ex.tinyasr_clock(), BEAM, 0, err, ERR)));
        return;
      case "audio":
        if (session) emit(withPcm(m.pcm, p => W.ex.tinyasr_session_push(session, p, m.pcm.length)));
        return;
      case "stop":
        stop();
        return send({ type: "stopped", id: m.id });
      case "file":
        stop();
        sessionId = m.session;
        return transcribe(m.id, m.model, m.lang, m.pcm);
    }
  } catch (err) {
    send({ type: "error", id: "id" in m ? m.id : undefined, text: err instanceof Error ? err.message : String(err) });
  }
};
