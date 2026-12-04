import {
  AutoModelForQuestionAnswering,
  AutoModelForSequenceClassification,
  AutoTokenizer,
  env,
  pipeline,
  type PreTrainedModel,
  type PreTrainedTokenizer,
  type Tensor,
} from '@huggingface/transformers';

export type ModelJob = 'embed' | 'rerank' | 'qa' | 'stt';
export type ModelState = 'off' | 'loading' | 'ready' | 'failed';

/** Cross-encoder batch size: small batches of similar length waste little on padding. */
const RERANK_BATCH = 8;

export const MODEL_IDS: Record<ModelJob, string> = {
  embed: process.env.SUTRA_EMBED_MODEL ?? 'Xenova/bge-small-en-v1.5',
  rerank: process.env.SUTRA_RERANK_MODEL ?? 'Xenova/ms-marco-MiniLM-L-6-v2',
  qa: process.env.SUTRA_QA_MODEL ?? 'Xenova/distilbert-base-cased-distilled-squad',
  stt: process.env.SUTRA_STT_MODEL ?? 'Xenova/whisper-base.en',
};

export const EMBED_DIM = 384;
/** Texts per model call when embedding (see `embed`). */
const EMBED_GROUP = 8;
/** bge v1.5 recommends this instruction for short queries against passages. */
const QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';

export interface ModelStatus {
  job: ModelJob;
  id: string;
  state: ModelState;
  error: string | null;
  loadMs: number | null;
}

export interface SpanResult {
  /** Index of the context this span came from. */
  context: number;
  text: string;
  start: number;
  end: number;
  score: number;
}

type FeatureExtractor = (texts: string[], opts: { pooling: 'cls' | 'mean'; normalize: boolean }) => Promise<Tensor>;
type Transcriber = (audio: Float32Array, opts?: Record<string, unknown>) => Promise<{ text: string } | { text: string }[]>;

interface Pair {
  tokenizer: PreTrainedTokenizer;
  model: PreTrainedModel;
}

export interface ModelHubOptions {
  cacheDir: string;
  threads: number;
  dtype?: 'q8' | 'fp32';
  onEvent?: (kind: string, detail: string) => void;
}

/** Loads models once and reuses them. If a model cannot be loaded, the engine falls back gracefully. */
export class ModelHub {
  private embedder: FeatureExtractor | null = null;
  private reranker: Pair | null = null;
  private qaPair: Pair | null = null;
  private stt: Transcriber | null = null;
  private readonly status = new Map<ModelJob, ModelStatus>();

  constructor(private readonly opts: ModelHubOptions) {
    env.cacheDir = opts.cacheDir;
    env.allowLocalModels = false;
    for (const job of Object.keys(MODEL_IDS) as ModelJob[]) {
      this.status.set(job, { job, id: MODEL_IDS[job], state: 'off', error: null, loadMs: null });
    }
  }

  private get sessionOptions() {
    return {
      intraOpNumThreads: this.opts.threads,
      interOpNumThreads: 1,
      graphOptimizationLevel: 'all' as const,
    };
  }

  statuses(): ModelStatus[] {
    return [...this.status.values()];
  }

  ready(job: ModelJob): boolean {
    return this.status.get(job)?.state === 'ready';
  }

  private set(job: ModelJob, patch: Partial<ModelStatus>): void {
    const cur = this.status.get(job)!;
    this.status.set(job, { ...cur, ...patch });
  }

  async load(jobs: ModelJob[]): Promise<void> {
    for (const job of jobs) {
      if (this.ready(job)) continue;
      const t0 = Date.now();
      this.set(job, { state: 'loading', error: null });
      try {
        const dtype = this.opts.dtype ?? 'q8';
        const id = MODEL_IDS[job];
        if (job === 'embed') {
          const p = await pipeline('feature-extraction', id, { dtype, session_options: this.sessionOptions });
          this.embedder = p as unknown as FeatureExtractor;
        } else if (job === 'rerank') {
          const tokenizer = await AutoTokenizer.from_pretrained(id);
          const model = await AutoModelForSequenceClassification.from_pretrained(id, { dtype, session_options: this.sessionOptions });
          this.reranker = { tokenizer, model };
        } else if (job === 'qa') {
          const tokenizer = await AutoTokenizer.from_pretrained(id);
          const model = await AutoModelForQuestionAnswering.from_pretrained(id, { dtype, session_options: this.sessionOptions });
          this.qaPair = { tokenizer, model };
        } else if (job === 'stt') {
          const p = await pipeline('automatic-speech-recognition', id, {
            dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' },
            session_options: this.sessionOptions,
          });
          this.stt = p as unknown as Transcriber;
        }
        this.set(job, { state: 'ready', loadMs: Date.now() - t0 });
      } catch (err) {
        const msg = (err as Error).message ?? String(err);
        this.set(job, { state: 'failed', error: msg.slice(0, 300), loadMs: Date.now() - t0 });
        this.opts.onEvent?.('model_load_failed', `${job} (${MODEL_IDS[job]}): ${msg.slice(0, 300)}`);
      }
    }
  }

  /** Normalised embeddings, one Float32Array per text. */
  async embed(texts: string[], kind: 'query' | 'passage'): Promise<Float32Array[]> {
    if (!this.embedder) throw new Error('embedding model not loaded');
    if (!texts.length) return [];
    const input = kind === 'query' ? texts.map((t) => QUERY_PREFIX + t) : texts;
    // Groups of 8 texts of similar length: attention memory grows with batch × length², so one batch of 32 long
    // passages made the reader's memory peak at about 2.4 GB (RUN-REPORT, B2 item 9), and similar lengths pad less.
    const order = input.map((_, i) => i).sort((a, b) => input[a]!.length - input[b]!.length);
    const res: Float32Array[] = new Array(texts.length);
    for (let g = 0; g < order.length; g += EMBED_GROUP) {
      const idx = order.slice(g, g + EMBED_GROUP);
      const out = await this.embedder(idx.map((i) => input[i]!), { pooling: 'cls', normalize: true });
      const data = out.data as Float32Array;
      const dim = out.dims[out.dims.length - 1] ?? EMBED_DIM;
      idx.forEach((i, k) => (res[i] = data.slice(k * dim, (k + 1) * dim)));
    }
    return res;
  }

  /** Cross-encoder relevance logits (higher is better), one per passage. */
  async rerank(query: string, passages: string[], maxLength = 256): Promise<number[]> {
    if (!this.reranker) throw new Error('re-ranker not loaded');
    if (!passages.length) return [];
    const { tokenizer, model } = this.reranker;
    // Batches of similar length: each batch is padded only to its own longest passage.
    const order = passages.map((_, i) => i).sort((a, b) => passages[a]!.length - passages[b]!.length);
    const scores = new Array<number>(passages.length).fill(-99);
    for (let start = 0; start < order.length; start += RERANK_BATCH) {
      const idx = order.slice(start, start + RERANK_BATCH);
      const inputs = tokenizer(new Array<string>(idx.length).fill(query), {
        text_pair: idx.map((i) => passages[i]!),
        padding: true,
        truncation: true,
        max_length: maxLength,
      });
      const out = (await model(inputs)) as { logits: Tensor };
      const data = out.logits.data as Float32Array;
      idx.forEach((i, k) => (scores[i] = data[k]!));
    }
    return scores;
  }

  /** Extractive QA: the most likely answer span in each context. */
  async pinpoint(question: string, contexts: string[], maxLength = 384): Promise<SpanResult[]> {
    if (!this.qaPair) throw new Error('QA model not loaded');
    const { tokenizer, model } = this.qaPair;
    const results: SpanResult[] = [];
    if (!contexts.length) return results;
    const inputs = tokenizer(new Array<string>(contexts.length).fill(question), {
      text_pair: contexts,
      padding: true,
      truncation: true,
      max_length: maxLength,
    });
    const out = (await model(inputs)) as { start_logits: Tensor; end_logits: Tensor };
    const ids = inputs.input_ids as Tensor;
    const seqLen = ids.dims[1] ?? 0;
    const idData = ids.data as BigInt64Array;
    const startData = out.start_logits.data as Float32Array;
    const endData = out.end_logits.data as Float32Array;
    const sepId = BigInt(tokenizer.sep_token_id ?? 102);
    const padId = BigInt(tokenizer.pad_token_id ?? 0);
    for (let b = 0; b < contexts.length; b++) {
      const off = b * seqLen;
      // Context tokens sit between the first and the last [SEP].
      let firstSep = -1;
      let lastSep = -1;
      for (let i = 0; i < seqLen; i++) {
        const id = idData[off + i]!;
        if (id === sepId) {
          if (firstSep < 0) firstSep = i;
          lastSep = i;
        }
        if (id === padId && i > 0) break;
      }
      if (firstSep < 0 || lastSep <= firstSep + 1) continue;
      const cs = firstSep + 1;
      const ce = lastSep - 1;
      // Softmax over the context positions for a probability-like score.
      let maxS = -Infinity;
      let maxE = -Infinity;
      for (let i = cs; i <= ce; i++) {
        maxS = Math.max(maxS, startData[off + i]!);
        maxE = Math.max(maxE, endData[off + i]!);
      }
      let sumS = 0;
      let sumE = 0;
      for (let i = cs; i <= ce; i++) {
        sumS += Math.exp(startData[off + i]! - maxS);
        sumE += Math.exp(endData[off + i]! - maxE);
      }
      let best = -Infinity;
      let bi = cs;
      let bj = cs;
      for (let i = cs; i <= ce; i++) {
        const si = startData[off + i]!;
        for (let j = i; j <= Math.min(ce, i + 40); j++) {
          const s = si + endData[off + j]!;
          if (s > best) {
            best = s;
            bi = i;
            bj = j;
          }
        }
      }
      const prob = (Math.exp(startData[off + bi]! - maxS) / sumS) * (Math.exp(endData[off + bj]! - maxE) / sumE);
      const tokenIds: number[] = [];
      for (let k = bi; k <= bj; k++) tokenIds.push(Number(idData[off + k]!));
      const answer = tokenizer.decode(tokenIds, { skip_special_tokens: true }).trim();
      const loc = locate(contexts[b]!, answer);
      if (!answer || !loc) continue;
      results.push({ context: b, text: contexts[b]!.slice(loc[0], loc[1]), start: loc[0], end: loc[1], score: prob });
    }
    return results;
  }

  /** Releases every model session. Call before the process exits: onnxruntime aborts if sessions are still alive. */
  async dispose(): Promise<void> {
    const all: { dispose?: () => Promise<unknown> }[] = [
      this.embedder as unknown as { dispose?: () => Promise<unknown> },
      this.reranker?.model as unknown as { dispose?: () => Promise<unknown> },
      this.qaPair?.model as unknown as { dispose?: () => Promise<unknown> },
      this.stt as unknown as { dispose?: () => Promise<unknown> },
    ];
    for (const m of all) await m?.dispose?.().catch(() => undefined);
    this.embedder = null;
    this.reranker = null;
    this.qaPair = null;
    this.stt = null;
    for (const job of this.status.keys()) this.set(job, { state: 'off' });
  }

  async transcribe(audio: Float32Array): Promise<string> {
    if (!this.stt) throw new Error('speech model not loaded');
    const out = await this.stt(audio, { chunk_length_s: 30 });
    const r = Array.isArray(out) ? out[0] : out;
    return (r?.text ?? '').trim();
  }
}

/**
 * Finds `needle` (as decoded by a tokenizer: spacing may differ) inside `hay`.
 * Compares with whitespace removed and case folded, then maps back to original offsets.
 */
export function locate(hay: string, needle: string): [number, number] | null {
  const n = needle.replace(/\s+/g, '').toLowerCase();
  if (!n) return null;
  const map: number[] = [];
  let compact = '';
  for (let i = 0; i < hay.length; i++) {
    const ch = hay[i]!;
    if (/\s/.test(ch)) continue;
    compact += ch.toLowerCase();
    map.push(i);
  }
  const at = compact.indexOf(n);
  if (at < 0) return null;
  const start = map[at]!;
  const end = map[at + n.length - 1]! + 1;
  return [start, end];
}
