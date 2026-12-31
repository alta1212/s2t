// Main-thread side of the recognizer: downloads the engine and models, wraps the worker in promises.
import type { Detection, EngineEvent, FromWorker, ToWorker } from "./protocol";

const ENGINE = "engine/";
const LOCAL = "models/";
const REMOTE = "https://dkaraush.github.io/tinyasr/models/";

/** Some hosts (Cloudflare among them) answer a missing file with index.html and a 200. */
const found = (r: Response) => r.ok && !r.headers.get("content-type")?.includes("text/html");

async function getBytes(url: string) {
  const r = await fetch(url);
  if (!found(r)) throw new Error(`Máy chủ không có tệp ${url}`);
  return r.arrayBuffer();
}
/** The relaxed-SIMD build where the browser supports it (same results, faster), else the plain one. */
async function getWasm(name: string) {
  const b = await getBytes(`${ENGINE}${name}-relaxed.wasm`).catch(() => null);
  return b && WebAssembly.validate(b) ? b : getBytes(`${ENGINE}${name}.wasm`);
}
/** Our own copy when there is one, else the project's site. */
async function fetchModel(file: string) {
  const local = await fetch(`${LOCAL}${file}.gz`).catch(() => null);
  if (local && found(local)) return local;
  const r = await fetch(`${REMOTE}${file}.gz`);
  if (!r.ok) throw new Error(`Không tải được ${file}: HTTP ${r.status}`);
  return r;
}
/** Unpacks gzip; a server that sent Content-Encoding: gzip has the data unpacked already. */
async function gunzip(blob: Blob) {
  const [a, b] = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
  if (a !== 0x1f || b !== 0x8b) return blob.arrayBuffer();
  return new Response(blob.stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}
const getModel = (file: string) => fetchModel(file).then(r => r.blob()).then(gunzip);

export type DownloadProgress = (loaded: number, total: number) => void;

/** Omit that keeps a union a union. */
type WithoutId<T> = T extends { id: number } ? Omit<T, "id"> : never;
const KEEP = 2; // models in memory at once, ~120 MB each

export class Recognizer {
  onEvents: (events: EngineEvent[]) => void = () => {};
  onProgress: (done: number) => void = () => {};
  /** An error outside a pending call (i.e. while audio is streaming). */
  onError: (err: Error) => void = () => {};
  threads = 1;

  private worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  private files = new Map<string, Blob>(); // downloaded models, as they came
  private loaded: string[] = [];           // in the worker, the latest used last
  private lid: Promise<unknown> | null = null;
  private pending = new Map<number, { resolve: (m: any) => void; reject: (e: Error) => void }>();
  private lastId = 0;
  private session = 0;

  constructor() {
    this.worker.onmessage = (ev: MessageEvent<FromWorker>) => {
      const m = ev.data;
      // events of a session that was replaced (the language changed) are dropped
      if (m.type === "events") { if (m.session === this.session) this.onEvents(m.events); }
      else if (m.type === "progress") this.onProgress(m.done);
      else {
        const p = m.id === undefined ? undefined : this.pending.get(m.id);
        if (m.id !== undefined) this.pending.delete(m.id);
        if (m.type !== "error") p?.resolve(m);
        else if (p) p.reject(new Error(m.text)); else this.onError(new Error(m.text));
      }
    };
    this.worker.onerror = e => {
      const err = new Error(e.message || "worker failed"), waiting = [...this.pending.values()];
      this.pending.clear();
      if (waiting.length) waiting.forEach(p => p.reject(err)); else this.onError(err);
    };
  }
  private post(m: ToWorker, transfer: Transferable[] = []) { this.worker.postMessage(m, transfer); }
  private call<T extends FromWorker["type"]>(m: WithoutId<ToWorker>, _answer: T, transfer: Transferable[] = []) {
    const id = ++this.lastId;
    return new Promise<Extract<FromWorker, { type: T }>>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.post({ ...m, id } as ToWorker, transfer);
    });
  }

  async init() {
    const threads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
    const [wasm, mt, vad, para] = await Promise.all([
      getWasm("tinyasr"),
      threads > 1 ? getWasm("tinyasr-mt").catch(() => null) : null,
      getModel("silero_vad.onnx"),
      getModel("tinypar.tpar").catch(() => null),
    ]);
    this.threads = (await this.call({ type: "init", wasm, mt, vad, para, threads }, "ready")).threads;
  }

  /**
   * Downloads (once) and loads a model; returns its name for start / transcribe.
   * music: a variant that transcribes everything, also what does not sound like speech.
   */
  async load(model: string, onDownload: DownloadProgress, music = false): Promise<string> {
    const name = music ? `${model}+music` : model;
    if (!this.loaded.includes(name)) {
      let file = this.files.get(model);
      if (!file) this.files.set(model, file = await this.download(model, onDownload));
      const buf = await gunzip(file);
      while (this.loaded.length >= KEEP) this.post({ type: "unload", name: this.loaded.shift()! });
      await this.call({ type: "model", name, buf, music }, "loaded", [buf]);
    }
    this.loaded = [...this.loaded.filter(n => n !== name), name];
    return name;
  }
  private async download(model: string, onDownload: DownloadProgress) {
    const r = await fetchModel(`${model}.tzf`);
    // with Content-Encoding the length is of the packed data, but the chunks arrive unpacked
    const total = r.headers.get("content-encoding") ? 0 : Number(r.headers.get("content-length"));
    const parts: BlobPart[] = [], reader = r.body!.getReader();
    for (let got = 0; ;) {
      const { done, value } = await reader.read();
      if (done) return new Blob(parts);
      parts.push(value);
      onDownload(got += value.length, total);
    }
  }

  /** The language of a recording; the detector (4 MB) is downloaded on first use. */
  async detect(pcm: Float32Array<ArrayBuffer>): Promise<Detection> {
    this.lid ??= getModel("tinylid.bin").then(buf => this.call({ type: "lid", buf }, "loaded", [buf]));
    await this.lid.catch(err => { this.lid = null; throw err; });
    return (await this.call({ type: "detect", pcm }, "detected", [pcm.buffer])).result;
  }

  start(model: string, lang: string) { this.post({ type: "start", session: ++this.session, model, lang }); }
  push(pcm: Float32Array<ArrayBuffer>) { this.post({ type: "audio", pcm }, [pcm.buffer]); }
  /** Ends the live session; resolves after its last events. */
  async stop() { await this.call({ type: "stop" }, "stopped"); }
  /** Transcribes a whole recording; resolves with the speed (× real time). */
  async transcribe(model: string, lang: string, pcm: Float32Array<ArrayBuffer>) {
    return (await this.call({ type: "file", session: ++this.session, model, lang, pcm }, "filedone")).speed;
  }
}
