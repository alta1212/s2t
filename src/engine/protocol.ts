/** `text` is "\n" / "\n\n" at a paragraph boundary; `join`: no space before this word. Times in seconds. */
export interface Word { text: string; start: number; end: number; join?: boolean }

export type EngineEvent =
  | { type: "commit"; words: Word[] }                // final words, appended
  | { type: "replace"; words: Word[] }               // replaces every word so far (the pass at the end of a recording)
  | { type: "partial"; open: Word[]; tail: Word[] }; // not final yet, replaces the previous partial

export type ToWorker =
  | { type: "init"; wasm: ArrayBuffer; mt: ArrayBuffer | null; vad: ArrayBuffer; para: ArrayBuffer | null; threads: number }
  | { type: "model"; name: string; buf: ArrayBuffer }
  | { type: "start"; model: string; lang: string }
  | { type: "audio"; pcm: Float32Array }
  | { type: "stop" }
  | { type: "file"; model: string; lang: string; pcm: Float32Array };

export type FromWorker =
  | { type: "ready"; threads: number }
  | { type: "loaded"; name: string }
  | { type: "events"; events: EngineEvent[] }
  | { type: "progress"; done: number }
  | { type: "stopped" }
  | { type: "filedone"; speed: number }
  | { type: "error"; text: string };
