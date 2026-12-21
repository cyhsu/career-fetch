import { fork } from 'node:child_process';
import { startJob } from '../../lib/automation/worker.mjs';

let job, cli, unsubscribe;
let launches = 0;
let writes = 0;

function send(type, data) {
  if (process.connected) process.send({ type, data });
}

function evaluate({ signal, progress }) {
  return new Promise((resolve, reject) => {
    launches++;
    cli = fork(new URL('./automation-worker-cli.mjs', import.meta.url), ['Fixture Engineer'], {
      env: {}, execArgv: [],
    });
    signal.addEventListener('abort', () => cli.kill(), { once: true });
    let result;
    cli.on('message', message => {
      if (message === 'started') progress('cli-started');
      else result = message;
    });
    cli.once('error', reject);
    cli.once('close', code => {
      if (code === 0 && result) resolve(result);
      else reject(new Error('Fixture CLI stopped'));
    });
  });
}

// The test supervisor owns the IPC channel. HTTP subscribers come and go.
process.on('message', ({ type, id }) => {
  if (type === 'submit') {
    if (job) throw new Error('Unexpected second submission');
    job = startJob(evaluate, result => {
      writes++;
      return result;
    });
    send('accepted', job.id);
    job.done.then(state => send('done', { state, launches, writes }));
  } else if (job && job.id === id) {
    if (type === 'subscribe') {
      unsubscribe = job.subscribe(state => send('progress', state));
    } else if (type === 'unsubscribe') {
      unsubscribe();
      send('unsubscribed', id);
    } else if (type === 'release') {
      cli.send('finish');
    } else if (type === 'cancel') {
      job.cancel();
    }
  }
});

process.once('disconnect', () => job?.cancel());
