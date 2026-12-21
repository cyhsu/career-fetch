#!/usr/bin/env node
import { getDataRoot } from './path-resolver.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import {
  authorizeSchedule, configureBudget, MODEL_STEPS, readBudget, revokeSchedule,
} from './lib/automation/budget.mjs';

const help = `Usage: node automation-budget.mjs <command>
  status [--json]                                 Show settings and today's usage
  limits DAILY_CALLS [SLOTS]                      Shared calls/day and concurrency (1–20)
  enable SCHEDULE_ID STEPS ROUND_CAP --accept-costs
                                                  Allow ONLY these steps for one schedule
  disable SCHEDULE_ID                             Revoke paid launches
  pause | resume                                  Stop or resume new model launches
STEPS is a comma-separated list of ${MODEL_STEPS.join(', ')}.
ROUND_CAP limits distinct evaluations per run. Model calls can incur charges;
limits are not consent. This command never launches a model or starts a schedule.`;

function number(value) {
  if (!/^[1-9]\d*$/.test(value)) throw new Error('Expected a positive integer');
  return Number(value);
}

async function main(args) {
  const [command, first, second, third, confirm] = args;
  if (args.length === 1 && ['--help', '-h'].includes(command)) return console.log(help);
  const dataRoot = getDataRoot();
  if (command === 'enable' && args.length === 5 && confirm === '--accept-costs') {
    await authorizeSchedule({
      dataRoot, schedule_id: first, steps: second.split(','), round_cap: number(third), accept_costs: true,
    });
    console.log(`Paid steps enabled for ${first}: ${second} (up to ${third} evaluations per run).`);
  } else if (command === 'disable' && args.length === 2) {
    await revokeSchedule({ dataRoot, schedule_id: first });
    console.log(`Paid steps disabled for ${first}.`);
  } else if (command === 'limits' && [2, 3].includes(args.length)) {
    await configureBudget({ dataRoot, daily_cap: number(first), slots: second === undefined ? undefined : number(second) });
  } else if (['pause', 'resume'].includes(command) && args.length === 1) {
    await configureBudget({ dataRoot, paused: command === 'pause' });
  } else if (command !== 'status' || !(args.length === 1 || (args.length === 2 && first === '--json'))) {
    throw new Error('Invalid arguments. Run node automation-budget.mjs --help');
  }
  const state = readBudget({ dataRoot });
  if (command === 'status' && first === '--json') return console.log(JSON.stringify(state));
  const cost = state.cost_usd === null ? 'unknown' : `$${state.cost_usd}`;
  console.log(`${state.day} (${state.timezone})${state.paused ? ' PAUSED' : ''}: ${state.used}/${state.daily_cap ?? 'unset'} calls, ${state.active}/${state.slots} active, ${state.tokens ?? 'unknown'} tokens, cost ${cost}.`);
  if (!state.schedules.length) console.log('No schedules authorized for paid steps.');
  for (const s of state.schedules) console.log(`${s.schedule_id}: ${s.steps.join(',')} · ${s.round_cap} evaluations/run`);
}

if (isMainModule(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
