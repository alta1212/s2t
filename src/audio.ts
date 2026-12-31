export const RATE = 16000;

/** Any audio / video file the browser can decode, as 16 kHz mono. */
export async function decodeFile(file: File): Promise<Float32Array<ArrayBuffer>> {
  // decoding in a 16 kHz context resamples on the way: a third of the memory of decoding at 48 kHz first
  const buf = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await file.arrayBuffer());
  const out = new Float32Array(buf.length), n = buf.numberOfChannels;
  for (let c = 0; c < n; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i++) out[i] += d[i] / n;
  }
  return out;
}

// Runs at the device's own rate (a 16 kHz context gives silence on some inputs) and resamples to 16 kHz:
// linear interpolation over a 3-tap average, sent in 40 ms pieces. From the tinyasr web demo.
const WORKLET = `registerProcessor("pcm", class extends AudioWorkletProcessor {
  r = sampleRate / ${RATE}; t = 0; p = 0; q = 0; o = [];
  process(inputs) {
    const c = inputs[0][0];
    if (!c) return true;
    const r = this.r, n = c.length, x = new Float32Array(n);
    for (let j = 0; j < n; j++) {
      const a = j > 0 ? c[j - 1] : this.p, b = c[j], d = j + 1 < n ? c[j + 1] : b;
      x[j] = r >= 2 ? (a + b + d) / 3 : b;
    }
    let t = this.t;
    while (t < n - 1) {
      const k = Math.floor(t), a = k < 0 ? this.q : x[k];
      this.o.push(a + (x[k + 1] - a) * (t - k));
      t += r;
    }
    this.t = t - n; this.p = c[n - 1]; this.q = x[n - 1];
    if (this.o.length >= 640) {
      const o = Float32Array.from(this.o);
      this.o = [];
      this.port.postMessage(o, [o.buffer]);
    }
    return true;
  }
});`;

export class Mic {
  private stream?: MediaStream;
  private ctx?: AudioContext;
  private closed = false;

  constructor(private onChunk: (pcm: Float32Array<ArrayBuffer>) => void) {}

  /** raw: without the browser's processing, as the models were trained on raw audio. */
  async open(raw = true) {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: raw ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false } : true,
    });
    const ctx = new AudioContext();
    this.release();
    this.stream = stream;
    this.ctx = ctx;
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
    await ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
    if (this.closed) return this.release();
    const node = new AudioWorkletNode(ctx, "pcm");
    let heard = 0, peak = 0, checked = false;
    node.port.onmessage = ev => {
      if (this.closed || this.ctx !== ctx) return;
      const pcm: Float32Array<ArrayBuffer> = ev.data;
      if (raw && !checked) {
        for (const v of pcm) peak = Math.max(peak, Math.abs(v));
        // 2 s of silence: some setups only deliver sound with the browser's processing on
        if ((heard += pcm.length) >= 2 * RATE) { checked = true; if (peak < 0.001) this.open(false).catch(console.warn); }
      }
      this.onChunk(pcm);
    };
    ctx.createMediaStreamSource(stream).connect(node);
    if (ctx.state === "suspended") await ctx.resume();
  }
  close() { this.closed = true; this.release(); }
  private release() {
    this.stream?.getTracks().forEach(t => t.stop());
    this.ctx?.close();
    this.stream = this.ctx = undefined;
  }
}

/** 16 kHz mono 16-bit WAV. */
export function toWav(chunks: Float32Array[]): Blob {
  const n = chunks.reduce((s, c) => s + c.length, 0), v = new DataView(new ArrayBuffer(44));
  const text = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  text(0, "RIFF"); v.setUint32(4, 36 + 2 * n, true); text(8, "WAVEfmt "); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, RATE, true); v.setUint32(28, 2 * RATE, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); text(36, "data"); v.setUint32(40, 2 * n, true);
  const pcm = new Int16Array(n);
  let o = 0;
  for (const c of chunks) for (const s of c) pcm[o++] = Math.max(-1, Math.min(1, s)) * 32767;
  return new Blob([v.buffer, pcm], { type: "audio/wav" });
}

export function concat(chunks: Float32Array[]): Float32Array<ArrayBuffer> {
  const out = new Float32Array(chunks.reduce((s, c) => s + c.length, 0));
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

/** Average level, dBFS. */
export function loudness(pcm: Float32Array) {
  let e = 0;
  for (const v of pcm) e += v * v;
  return 10 * Math.log10(e / Math.max(1, pcm.length) + 1e-12);
}
