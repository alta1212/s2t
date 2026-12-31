/** `text` is "\n" / "\n\n" at a paragraph boundary; `join`: no space before this word. Times in seconds. */
export interface Word { text: string; start: number; end: number; join?: boolean }

export type EngineEvent =
  | { type: "commit"; words: Word[] }                // final words, appended
  | { type: "replace"; words: Word[] }               // replaces every word so far (the pass at the end of a recording)
  | { type: "partial"; open: Word[]; tail: Word[] }; // not final yet, replaces the previous partial

/** What the language detector heard. speech: seconds of speech found (0 for a song); top: likeliest languages first. */
export interface Detection { speech: number; top: { lang: string; p: number }[] }

/** Messages with an `id` are answered by exactly one message (or error) with the same id. */
export type ToWorker =
  | { type: "init"; id: number; wasm: ArrayBuffer; mt: ArrayBuffer | null; vad: ArrayBuffer; para: ArrayBuffer | null; threads: number }
  | { type: "model"; id: number; name: string; buf: ArrayBuffer; music: boolean }
  | { type: "unload"; name: string }
  | { type: "lid"; id: number; buf: ArrayBuffer }
  | { type: "detect"; id: number; pcm: Float32Array }
  | { type: "start"; session: number; model: string; lang: string }
  | { type: "audio"; pcm: Float32Array }
  | { type: "stop"; id: number }
  | { type: "file"; id: number; session: number; model: string; lang: string; pcm: Float32Array };

export type FromWorker =
  | { type: "ready"; id: number; threads: number }
  | { type: "loaded"; id: number }
  | { type: "detected"; id: number; result: Detection }
  | { type: "events"; session: number; events: EngineEvent[] }
  | { type: "progress"; done: number }
  | { type: "stopped"; id: number }
  | { type: "filedone"; id: number; speed: number }
  | { type: "error"; id?: number; text: string };
