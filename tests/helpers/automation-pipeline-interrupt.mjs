// Stop inside the publication fence, after the real writer has acknowledged
// the report and before spawning a merger. No catch/finally runs in this owner.
import { spawn } from 'node:child_process';
import { basename } from 'node:path';
import { runOffer } from '../../web/scripts/automation-worker.mjs';

process.once('message', async request => {
  const result = await runOffer({
    ...request,
    onStart: () => process.stdout.write('started\n'),
    spawnFn(command, args, options) {
      if (basename(args[0]) === 'merge-tracker.mjs') process.kill(process.pid, 'SIGKILL');
      return spawn(command, args, options);
    },
  });
  process.send(result);
  process.disconnect();
});
