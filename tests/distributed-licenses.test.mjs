// tests/distributed-licenses.test.mjs — artifacts we redistribute must carry
// the license text their licenses require (#4886).
//
// Two shapes of the same omission:
//   - fonts/ ships OFL 1.1 font binaries (embedded in every rendered CV via
//     templates/resume-template.html). OFL 1.1 requires the license to
//     accompany redistribution, so every family in fonts/ needs an OFL file.
//   - this repository started as a fork of career-fetch (MIT). MIT requires the
//     original copyright and permission notice to stay with every copy, so the
//     root LICENSE keeps it, and NOTICE says where the code came from. The
//     plugin directory that ships a copy of the skill carries the same text.

import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { ROOT, pass, fail } from './helpers.mjs';

console.log('\nDistributed license files (#4886)');

const FONTS = join(ROOT, 'fonts');
const families = new Set(
  readdirSync(FONTS)
    .filter(f => f.endsWith('.woff2'))
    .map(f => f.replace(/-latin(-ext)?\.woff2$/, '')),
);
for (const family of families) {
  const license = join(FONTS, `${family}-OFL.txt`);
  if (existsSync(license) && /SIL Open Font License, Version 1\.1/.test(readFileSync(license, 'utf8'))) {
    pass(`fonts/${family}-OFL.txt accompanies the ${family} font files`);
  } else {
    fail(`fonts/ ships ${family} without fonts/${family}-OFL.txt (OFL 1.1 requires the license with redistribution)`);
  }
}
if (existsSync(join(FONTS, 'README.md'))) pass('fonts/README.md names the upstream font sources');
else fail('fonts/README.md is missing — it should name the upstream source of each font family');

const rootLicense = readFileSync(join(ROOT, 'LICENSE'), 'utf8');
if (/^MIT License/.test(rootLicense) && rootLicense.includes('Copyright (c) 2026 Santiago Fernández de Valderrama')) {
  pass('LICENSE keeps the upstream MIT copyright and permission notice');
} else {
  fail('LICENSE dropped the upstream MIT notice — MIT requires it in every copy');
}
const notice = existsSync(join(ROOT, 'NOTICE')) ? readFileSync(join(ROOT, 'NOTICE'), 'utf8') : '';
if (/career-fetch/.test(notice) && /MIT/.test(notice) && /CC BY 4\.0/.test(notice)) {
  pass('NOTICE credits the upstream project (MIT) and the employer registry (CC BY 4.0)');
} else {
  fail('NOTICE is missing or does not credit career-fetch (MIT) and employers/ (CC BY 4.0)');
}
const pluginLicense = join(ROOT, 'antigravity-directory', 'LICENSE');
if (existsSync(pluginLicense) && readFileSync(pluginLicense, 'utf8') === rootLicense) {
  pass('antigravity-directory/LICENSE matches the root LICENSE');
} else {
  fail('antigravity-directory/LICENSE is missing or has drifted from the root LICENSE — copy it again');
}
