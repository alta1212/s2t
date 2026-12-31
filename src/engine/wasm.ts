// Instantiates the tinyasr WebAssembly module, multi-threaded when the page is cross-origin isolated.
// Port of the loader in https://github.com/dkaraush/tinyasr/blob/main/web/index.html (Apache-2.0).
const SPIN = 2000; // checks before sleeping: the next step usually comes within microseconds
const STACK = 1 << 20;

export interface Wasm { ex: any; memory: WebAssembly.Memory; helpers: number }

export async function instantiate(wasm: ArrayBuffer, mt: ArrayBuffer | null, threads: number): Promise<Wasm> {
  const now = () => performance.now() / 1000;
  if (mt && threads > 1) {
    const workers: Worker[] = [];
    let timeout = 0;
    try {
      const memory = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true });
      const ctl = new Int32Array(new SharedArrayBuffer(64)); // step, n, next task, helpers done, task, ctx
      let ex: any;
      const parallelFor = (n: number, task: number, ctx: number) => {
        ctl[1] = n; ctl[4] = task; ctl[5] = ctx;
        Atomics.store(ctl, 2, 0);
        Atomics.store(ctl, 3, 0);
        Atomics.add(ctl, 0, 1);
        Atomics.notify(ctl, 0);
        for (;;) { const i = Atomics.add(ctl, 2, 1); if (i >= n) break; ex.tinyasr_web_task(task, ctx, i); }
        // every helper reports once per step, so ctx is not used after this returns
        for (let k = 0, done; (done = Atomics.load(ctl, 3)) < workers.length; k++) if (k > SPIN) Atomics.wait(ctl, 3, done, 1);
      };
      const mod = new WebAssembly.Module(mt);
      ex = new WebAssembly.Instance(mod, { env: { memory, now, parallel_for: parallelFor } }).exports;
      await new Promise<void>((resolve, reject) => {
        let up = 0;
        timeout = self.setTimeout(() => reject(new Error("helper startup timed out")), 10000);
        for (let k = 1; k < threads; k++) {
          const w = new Worker(new URL("./helper.ts", import.meta.url), { type: "module" });
          workers.push(w);
          w.onerror = e => { e.preventDefault(); reject(new Error(e.message)); };
          w.onmessage = () => { if (++up === threads - 1) resolve(); };
          w.postMessage({
            mod, memory, ctl, spin: SPIN,
            top: ex.tinyasr_alloc(STACK) + STACK,
            tls: ex.tinyasr_alloc(ex.__tls_size.value),
          });
        }
      });
      return { ex, memory, helpers: workers.length };
    } catch (err) {
      workers.forEach(w => w.terminate());
      console.warn("tinyasr: using one thread", err);
    } finally {
      clearTimeout(timeout);
    }
  }
  const ex: any = new WebAssembly.Instance(new WebAssembly.Module(wasm), { env: { now } }).exports;
  return { ex, memory: ex.memory, helpers: 0 };
}
