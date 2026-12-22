import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

// A barrier before the timed work keeps even a slow browser shutdown
// strictly between the CLI's start and its result.
const released = once(process, 'message');
process.send('started');
await released;
await delay(100);
process.send({ report: `Evaluated ${process.argv[2]}`, usage: 1 });
process.disconnect();
