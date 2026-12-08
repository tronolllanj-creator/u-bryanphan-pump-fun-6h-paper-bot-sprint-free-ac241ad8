import { runBot } from './vendor/makefun-bot.ts';
import { onBatch, summarize } from './strategy.ts';

await runBot({
  onBatch,
  onDone(state) {
    console.error(summarize(state));
  }
});
