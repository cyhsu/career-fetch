#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { getDataRoot } from './path-resolver.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { scheduledPreflight } from './lib/automation/preflight.mjs';
import { readTracking, tickDue, trackingAction, trackingSettings } from './lib/tracking.mjs';

const usage = `Usage: node tracking-sync.mjs <command>
  configure google|microsoft ACCOUNT manual|HH:MM   Save opt-in settings, no network
  status                                            Show settings without account details
  sync                                              Read the configured account once
  tick                                              Daily check for an OS scheduler
  disconnect                                        Remove local settings and cached events
Authenticate separately. See docs/TRACKING_PROVIDERS.md. No message is sent.`;

function notify({ replies, followups, interviews }) {
  const body = `${replies} replies to review · ${followups} follow-ups · ${interviews} upcoming interviews`;
  const options = { timeout: 10_000, windowsHide: true, stdio: 'ignore' };
  try {
    if (process.platform === 'darwin') {
      execFileSync('/usr/bin/osascript', ['-e', `display notification "${body}" with title "Career Fetch"`], options);
    } else {
      execFileSync('notify-send', ['Career Fetch', body], options);
    }
  } catch {
    throw new Error('Local notification failed. Check osascript (macOS) or notify-send (Linux).');
  }
}

async function readProvider(options) {
  const provider = await import('./integrations/tracking/providers.mjs');
  return provider.readProvider(options);
}

export function webSettings(root) {
  return trackingSettings(readTracking(root));
}

export async function webTracking(root, command) {
  const { action, revision, provider, account, daily } = command;
  await trackingAction({
    root, action, web: true, revision, settings: { provider, account, daily }, notify,
    readProvider: options => {
      const check = scheduledPreflight();
      if (check.dataRoot !== root) throw new Error('Data root changed during preflight.');
      return readProvider(options);
    },
  });
  return webSettings(root);
}

export async function webTick(root) {
  const state = readTracking(root);
  if (!state.webSchedule || !tickDue(state, new Date())) return;
  await webTracking(root, { action: 'tick', revision: trackingSettings(state).revision });
}

async function main(args) {
  const [action, provider, account, time] = args;
  if (args.length === 1 && ['--help', '-h'].includes(action)) return console.log(usage);
  if (action === 'configure' ? args.length !== 4 :
    args.length !== 1 || !['status', 'sync', 'tick', 'disconnect'].includes(action)) throw new Error(usage);
  const root = getDataRoot();
  if (action === 'status') {
    const state = readTracking(root);
    return console.log(JSON.stringify({
      provider: state.provider ?? null, daily: state.daily ?? null, lastSync: state.lastSync ?? null,
      failed: Boolean(state.failed), events: state.events.length,
    }));
  }
  if (action === 'tick' && !readTracking(root).daily) return;
  if (action !== 'disconnect') {
    const check = scheduledPreflight();
    if (check.dataRoot !== root) throw new Error('Data root changed during preflight.');
    if (check.warning) console.warn(check.warning);
  }
  const result = await trackingAction({
    root, action, settings: { provider, account, daily: time === 'manual' ? null : time }, notify, readProvider,
  });
  if (!result.skipped) console.log(JSON.stringify(result));
}

if (isMainModule(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof SyntaxError ? 'Invalid local tracking data. Check the JSON files.' : error.message);
    process.exitCode = 1;
  });
}
