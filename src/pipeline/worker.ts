// Job process entry point. The parent can terminate it (and everything it started) at any time.
import { runPipeline, PipelineError, type RunInput } from './run.ts';
import { BlockedTargetError } from '../security/address.ts';
import { redact } from '../security/redact.mjs';

const send = (message: unknown) => new Promise<void>((done) => { if (process.connected) process.send!(message, () => done()); else done(); });
process.on('disconnect', () => process.exit(1));
process.once('message', async (input: RunInput) => {
  try {
    await runPipeline(input, (type, payload) => { void send({ kind: 'event', type, payload }); });
    await send({ kind: 'done' });
    process.exit(0);
  } catch (error) {
    const known = error instanceof PipelineError || error instanceof BlockedTargetError;
    if (!known) console.error(redact(error));
    await send({ kind: 'error', code: known ? error.code : 'internal_error', message: known ? error.message : 'the analysis failed unexpectedly' });
    process.exit(1);
  }
});
