// scan:full applies portals.yml's salary_filter, workplace_filter and
// company_filter (scheduled scans write them from each job's settings). A
// posting that states no salary or workplace is kept, as in scan.mjs.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pass, fail, ROOT } from './helpers.mjs';

const full = await import(pathToFileURL(join(ROOT, 'scan-ats-full.mjs')).href);
const { buildPostingGate, buildCompanyFilter, passesFilters, filterFingerprints, changedFilterKeys } = full;

function check(label, ok, detail = '') {
  if (ok) pass(label); else fail(`${label}${detail ? `: ${detail}` : ''}`);
}

{
  const gate = buildPostingGate({
    salary_filter: { min: 150000, currency: 'USD' },
    workplace_filter: { allow: ['remote', 'hybrid'] },
    company_filter: { exclude: ['Initech'] },
  });
  check('an overlapping USD range and an allowed workplace pass',
    gate.keeps({ company: 'Stripe', salary: { min: 140000, max: 190000, currency: 'USD' }, workplaceType: 'remote' }));
  check('a range wholly under the floor is dropped', !gate.keeps({ company: 'Stripe', salary: { min: 90000, max: 120000, currency: 'USD' } }));
  check('an onsite posting is dropped', !gate.keeps({ company: 'Stripe', workplaceType: 'onsite' }));
  check('no salary and no workplace stated is kept', gate.keeps({ company: 'Stripe' }));
  check('an excluded company is dropped, whatever its corporate form', !gate.keeps({ company: 'Initech, LLC' }));
  check('drops are counted per filter', JSON.stringify(gate.dropped) === JSON.stringify({ salary: 1, workplace: 1, company: 1 }), JSON.stringify(gate.dropped));
}

{
  const only = buildCompanyFilter({ only: ['stripe'] });
  check('only: same name in any case passes', only('Stripe') && only('STRIPE') && only('Stripe, Inc.'));
  check('only: a longer name is a different company', !only('Stripe Climate'));
  check('no company_filter keeps every company', buildCompanyFilter(undefined)('Anyone') && buildCompanyFilter({})('Anyone'));
}

{
  const f = { titleFilter: () => true, locationFilter: () => true, contentFilter: null, titleFilterConfig: {}, companySlug: 'x' };
  const postingGate = buildPostingGate({ company_filter: { exclude: ['Acme'] } });
  check('passesFilters applies the posting gate', !passesFilters({ title: 'Engineer', company: 'Acme' }, { ...f, postingGate }));
  check('passesFilters without a gate is unchanged', passesFilters({ title: 'Engineer', company: 'Acme' }, f));
}

{
  const none = { title_filter: { positive: ['a'] } };
  const fpNone = filterFingerprints(none);
  const legacy = { ...fpNone };
  delete legacy.salary_filter; delete legacy.workplace_filter; delete legacy.company_filter;
  check('a checkpoint from before these keys resumes when portals.yml has none of them',
    changedFilterKeys({ filters: legacy }, fpNone).length === 0);
  check('adding a salary filter refuses the old checkpoint',
    changedFilterKeys({ filters: legacy }, filterFingerprints({ ...none, salary_filter: { min: 1 } })).join() === 'salary_filter');
}
