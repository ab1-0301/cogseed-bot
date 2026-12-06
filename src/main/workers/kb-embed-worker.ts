import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { EmbeddingModel, FlagEmbedding } from 'fastembed';
import { z } from 'zod';
import { toErrorEnvelope } from '../infra/errors';

const request = z.discriminatedUnion('type', [z.object({ type: z.literal('ping'), id: z.number().int() }),
z.object({ type: z.literal('embed'), id: z.number().int(), texts: z.string().array().min(1).max(64) })]);

async function main() {
  const port = process.parentPort;
  const send = (reply: unknown) => port ? port.postMessage(reply) : process.stdout.write(JSON.stringify(reply) + '\n');
  const cache = z.string().min(1).parse(process.argv[2] ?? process.env.COGSEED_EMBED_MODEL_DIR);
  const model = (async () => {
    await access(join(cache, EmbeddingModel.BGESmallZH, 'model_optimized.onnx'));
    return FlagEmbedding.init({ model: EmbeddingModel.BGESmallZH, cacheDir: cache, showDownloadProgress: false });
  })();
  async function handle(raw: unknown) {
    let id: number | null = null;
    try {
      const req = request.parse(raw);
      id = req.id;
      if (req.type === 'ping') {
        send({ type: 'pong', id });
        return;
      }
      const vectors: number[][] = [];
      for await (const batch of (await model).embed(req.texts, 32)) vectors.push(...batch.map(vector => Array.from(vector)));
      if (vectors.length !== req.texts.length) throw new Error('Unexpected embedding count');
      send({ type: 'vectors', id, vectors });
    } catch (err) { send({ type: 'error', id, ...toErrorEnvelope(err) }); }
  }
  let queue = Promise.resolve();
  if (port) port.on('message', ({ data }) => { queue = queue.then(() => handle(data)); });
  await model;
  send({ type: 'ready' });
  if (!port) for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) await handle(JSON.parse(line));
}
void main().catch(err => {
  const failure = { type: 'fatal', ...toErrorEnvelope(err) };
  if (process.parentPort) process.parentPort.postMessage(failure);
  else process.stdout.write(JSON.stringify(failure) + '\n');
  process.exitCode = 1;
});
