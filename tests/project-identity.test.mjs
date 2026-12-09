// tests/project-identity.test.mjs — every place this project names itself
// says the same thing.
//
// The project is described and located in several manifests, one per way of
// installing it: package.json, the Claude Code plugin and marketplace
// (.claude-plugin/), the Codex plugin (.codex-plugin/) and the Antigravity
// directory plugin (antigravity-directory/). A description or repository URL
// is read by people, not by code, so drift produces no error and lasted for
// months upstream. These assertions compare the files to EACH OTHER (and to the
// one repository they must all name), so a change to one must change them all.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (p) => readFileSync(join(ROOT, p), 'utf-8');

test('every short blurb describes the same project in the same words', () => {
  const pkg = JSON.parse(read('package.json'));
  const marketplace = JSON.parse(read('.claude-plugin/marketplace.json'));

  // package.json is the reference only because npm publishes it; it carries no
  // more authority than the others. What matters is that they agree.
  const blurbs = [
    ['package.json', pkg.description],
    ['.claude-plugin/plugin.json', JSON.parse(read('.claude-plugin/plugin.json')).description],
    ['.codex-plugin/plugin.json', JSON.parse(read('.codex-plugin/plugin.json')).description],
    // antigravity-directory/plugin.json is left out on purpose: its description is the
    // Antigravity marketplace listing, worded for that page.
    ['.claude-plugin/marketplace.json metadata', marketplace.metadata?.description],
    // Enumerated from the file, not from a count kept here: a marketplace with a
    // second plugin one day should widen this automatically.
    ...(marketplace.plugins ?? []).map((pl, i) => [`.claude-plugin/marketplace.json plugins[${i}]`, pl.description]),
  ];

  for (const [where, blurb] of blurbs) {
    assert.ok(blurb, `${where} must carry a description`);
  }
  for (const [where, blurb] of blurbs.slice(1)) {
    assert.equal(
      blurb,
      pkg.description,
      `${where} drifted from package.json: these are the same sentence for the same ` +
      'audience, so if one changes, change them all in the same commit',
    );
  }
});

const REPO = 'cyhsu/career-fetch';
const slug = (u) => String(u ?? '').match(/github\.com[/:]([^/]+\/[^/.#]+)/)?.[1];

test('every install manifest names this repository and the same project name', () => {
  const pkg = JSON.parse(read('package.json'));
  const manifests = [
    ['package.json', pkg.name, pkg.repository?.url],
    ['.claude-plugin/plugin.json', ...(({ name, repository }) => [name, repository])(JSON.parse(read('.claude-plugin/plugin.json')))],
    ['.codex-plugin/plugin.json', ...(({ name, repository }) => [name, repository])(JSON.parse(read('.codex-plugin/plugin.json')))],
    ['antigravity-directory/plugin.json', ...(({ name, repository }) => [name, repository])(JSON.parse(read('antigravity-directory/plugin.json')))],
  ];
  for (const [where, name, repo] of manifests) {
    assert.equal(name, 'career-fetch', `${where} names the project ${JSON.stringify(name)}`);
    assert.equal(slug(repo), REPO, `${where} points at ${repo}, not github.com/${REPO}`);
  }
  const marketplace = JSON.parse(read('.claude-plugin/marketplace.json'));
  assert.equal(marketplace.name, 'career-fetch');
  assert.deepEqual(marketplace.plugins.map((p) => p.name), ['career-fetch']);
  assert.equal(slug(pkg.homepage), REPO, 'package.json homepage is this repository');
});

test('the versions every manifest carries agree with package.json', () => {
  const { version } = JSON.parse(read('package.json'));
  const marketplace = JSON.parse(read('.claude-plugin/marketplace.json'));
  for (const [where, v] of [
    ['.claude-plugin/plugin.json', JSON.parse(read('.claude-plugin/plugin.json')).version],
    ['.codex-plugin/plugin.json', JSON.parse(read('.codex-plugin/plugin.json')).version],
    ['antigravity-directory/plugin.json', JSON.parse(read('antigravity-directory/plugin.json')).version],
    ['.claude-plugin/marketplace.json metadata', marketplace.metadata.version],
    ...marketplace.plugins.map((p, i) => [`.claude-plugin/marketplace.json plugins[${i}]`, p.version]),
    ['VERSION', read('VERSION').trim().split(/\s/)[0]],
  ]) {
    assert.equal(v, version, `${where} carries ${v}, package.json ${version}`);
  }
});
