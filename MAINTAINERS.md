# Maintainers

This file lists who maintains career-fetch and how contributors grow into review and maintenance roles.

## Current maintainers

| Role | Who | Areas |
|------|-----|-------|
| Lead maintainer | [@cyhsu](https://github.com/cyhsu) | All areas; final say on architecture, scoring, the data contract and the batch worker's permissions |

`.github/CODEOWNERS` routes every owner-reviewed path and every area (`tests/`, `dashboard/`, `providers/`) to the lead maintainer today. When a second person joins, the "Area owners" block at the bottom of `CODEOWNERS` moves to them first.

## The contributor ladder

How each rung is earned lives in [GOVERNANCE.md](GOVERNANCE.md#contributor-ladder), so there is only one version of it. Good first contributions: a new open-API scanner provider (`providers/`), a translation, a docs fix, or a [good first issue](https://github.com/cyhsu/career-fetch/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22). See [CONTRIBUTING.md](CONTRIBUTING.md).

## Trust & access

Because career-fetch handles people's personal career data, access is granted carefully:

- **Generous with credit, careful with access.** Thanks are public; merge and admin rights are earned.
- **Identity is verified** before granting review or maintainer access (account history, a real-identity footprint).
- The code stays MIT and the data contract (system vs. user layer) is never weakened for convenience.
- Branch protection requires an approval on every PR, the lead maintainer's own included, once a second reviewer exists.

## Decision-making

- Day-to-day: the maintainer reviews and merges.
- Significant or breaking changes: an issue first, labelled `rfc`, open for at least a week.
- Architecture, scoring rules, the data contract and the headless permissions: the lead maintainer decides, informed by that discussion.

## Want to help maintain?

Start by contributing and reviewing others' PRs. If you're consistently shipping quality work and want to take on more, say so in a discussion.
