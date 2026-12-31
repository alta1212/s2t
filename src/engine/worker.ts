// Recognition worker. All session logic (streaming, VAD, end of turn) is in the library; this moves bytes and JSON.
import type { EngineEvent, FromWorker, ToWorker } from "./protocol";
import { instantiate, type Wasm } from "./wasm";

const RATE = 16000;
const BEAM = 1; // full-context pass, greedy: beam 4 is ~20% slower in WASM
const ERR = 512;

let W: Wasm;
let vad: Uint8Array, para: Uint8Array | null;
let session = 0;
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

function loadModel(name: string, buf: ArrayBuffer) {
  if (models[name]) return;
  const m = withBytes(new Uint8Array(buf), (a, an) => withBytes(vad, (v, vn) =>
    checked("could not load the model", err => W.ex.tinyasr_load(a, an, v, vn, err, ERR))));
  if (para) withBytes(para, (p, n) => checked("could not load the paragraph model", err => W.ex.tinyasr_set_para(m, p, n, err, ERR)));
  if (W.helpers) W.ex.tinyasr_set_parallel_for(m, W.ex.tinyasr_web_parallel_for(), 0, W.helpers + 1);
  models[name] = m;
}

const emit = (json: number) => {
  const events: EngineEvent[] = JSON.parse(str(json) || "[]");
  if (events.length) send({ type: "events", events });
};
function stop() {
  if (!session) return;
  emit(W.ex.tinyasr_session_finish(session));
  W.ex.tinyasr_session_free(session);
  session = 0;
}

function transcribe(model: string, lang: string, pcm: Float32Array) {
  const t = performance.now(), total = pcm.length / RATE;
  const f = withLang(lang, l => checked("could not start", err => W.ex.tinyasr_file_new(models[model], l, BEAM, err, ERR)));
  const drain = () => {
    for (let r; (r = W.ex.tinyasr_file_next(f));) {
      send({ type: "events", events: [{ type: "commit", words: JSON.parse(str(r)) }] });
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
  send({ type: "filedone", speed: total / ((performance.now() - t) / 1000) });
}

onmessage = async (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  try {
    switch (m.type) {
      case "init":
        vad = new Uint8Array(m.vad);
        para = m.para && new Uint8Array(m.para);
        W = await instantiate(m.wasm, m.mt, m.threads);
        return send({ type: "ready", threads: W.helpers + 1 });
      case "model":
        loadModel(m.name, m.buf);
        return send({ type: "loaded", name: m.name });
      case "start":
        stop();
        session = withLang(m.lang, l => checked("could not start", err =>
          W.ex.tinyasr_session_new(models[m.model], l, W.ex.tinyasr_clock(), BEAM, 0, err, ERR)));
        return;
      case "audio":
        if (session) emit(withPcm(m.pcm, p => W.ex.tinyasr_session_push(session, p, m.pcm.length)));
        return;
      case "stop":
        stop();
        return send({ type: "stopped" });
      case "file":
        stop();
        return transcribe(m.model, m.lang, m.pcm);
    }
  } catch (err) {
    send({ type: "error", text: err instanceof Error ? err.message : String(err) });
  }
};
