// Main-thread side of the recognizer: downloads the engine and models, wraps the worker in promises.
import type { EngineEvent, FromWorker, ToWorker } from "./protocol";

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

export class Recognizer {
  onEvents: (events: EngineEvent[]) => void = () => {};
  onProgress: (done: number) => void = () => {};
  /** An error outside a pending call (i.e. while audio is streaming). */
  onError: (err: Error) => void = () => {};
  threads = 1;

  private worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  private models = new Map<string, Promise<void>>();
  private waiting: { type: FromWorker["type"]; resolve: (m: any) => void; reject: (e: Error) => void } | null = null;

  constructor() {
    this.worker.onmessage = (ev: MessageEvent<FromWorker>) => {
      const m = ev.data;
      if (m.type === "events") this.onEvents(m.events);
      else if (m.type === "progress") this.onProgress(m.done);
      else if (m.type === "error") this.fail(new Error(m.text));
      else if (m.type === this.waiting?.type) { const w = this.waiting; this.waiting = null; w.resolve(m); }
    };
    this.worker.onerror = e => this.fail(new Error(e.message || "worker failed"));
  }
  private fail(err: Error) {
    const w = this.waiting;
    this.waiting = null;
    if (w) w.reject(err); else this.onError(err);
  }
  private post(m: ToWorker, transfer: Transferable[] = []) { this.worker.postMessage(m, transfer); }
  private call<T extends FromWorker["type"]>(m: ToWorker, answer: T, transfer: Transferable[] = []) {
    return new Promise<Extract<FromWorker, { type: T }>>((resolve, reject) => {
      this.waiting = { type: answer, resolve, reject };
      this.post(m, transfer);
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

  /** Downloads (once) and loads a model. */
  load(model: string, onDownload: DownloadProgress) {
    let p = this.models.get(model);
    if (!p) {
      p = this.download(model, onDownload);
      this.models.set(model, p);
      p.catch(() => this.models.delete(model)); // the next use tries again
    }
    return p;
  }
  private async download(model: string, onDownload: DownloadProgress) {
    const r = await fetchModel(`${model}.tzf`);
    // with Content-Encoding the length is of the packed data, but the chunks arrive unpacked
    const total = r.headers.get("content-encoding") ? 0 : Number(r.headers.get("content-length"));
    const parts: BlobPart[] = [], reader = r.body!.getReader();
    for (let got = 0; ;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      onDownload(got += value.length, total);
    }
    const buf = await gunzip(new Blob(parts));
    await this.call({ type: "model", name: model, buf }, "loaded", [buf]);
  }

  start(model: string, lang: string) { this.post({ type: "start", model, lang }); }
  push(pcm: Float32Array<ArrayBuffer>) { this.post({ type: "audio", pcm }, [pcm.buffer]); }
  /** Ends the live session; resolves after its last events. */
  async stop() { await this.call({ type: "stop" }, "stopped"); }
  /** Transcribes a whole recording; resolves with the speed (× real time). */
  async transcribe(model: string, lang: string, pcm: Float32Array<ArrayBuffer>) {
    return (await this.call({ type: "file", model, lang, pcm }, "filedone", [pcm.buffer])).speed;
  }
}
