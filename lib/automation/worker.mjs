import { randomUUID } from 'node:crypto';

/**
 * Own one in-memory job in the worker process, not in a request handler.
 * run({ signal, progress }) must settle after its child exits. Cancellation
 * is accepted until finish(value) starts; it cannot roll back a commit.
 * Progress and results must be structured-cloneable. Subscribers get the
 * latest snapshot immediately, even after the job has settled.
 */
export function startJob(run, finish) {
  const id = randomUUID();
  const controller = new AbortController();
  const observers = new Set();
  let state = { id, status: 'queued' };

  async function notify(observer) {
    try {
      await observer(structuredClone(state));
    } catch {
      // A broken progress connection must not fail the work.
      observers.delete(observer);
    }
  }

  function update(status, fields) {
    state = { id, status, ...structuredClone(fields) };
    const current = state;
    for (const observer of [...observers]) {
      // A subscriber may cancel synchronously, superseding this update.
      if (current !== state) break;
      if (observers.has(observer)) notify(observer);
    }
  }

  function subscribe(observer) {
    if (['queued', 'running', 'cancelling', 'finishing'].includes(state.status)) {
      observers.add(observer);
    }
    notify(observer);
    return () => observers.delete(observer);
  }

  function cancel() {
    if (state.status !== 'queued' && state.status !== 'running') return false;
    update('cancelling');
    controller.abort();
    return true;
  }

  const { signal } = controller;
  const done = Promise.resolve().then(async () => {
    try {
      signal.throwIfAborted();
      update('running');
      signal.throwIfAborted();
      const value = await run({
        signal,
        progress(detail) {
          if (state.status === 'running') update('running', { detail });
        },
      });
      // Even a CLI that exits successfully after receiving abort must stop here.
      signal.throwIfAborted();
      update('finishing');
      update('completed', { result: await finish(value) });
    } catch {
      update(signal.aborted ? 'cancelled' : 'failed');
    } finally {
      observers.clear();
    }
    return structuredClone(state);
  });

  return { id, subscribe, cancel, done };
}
