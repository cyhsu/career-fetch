# career-ops-plugin-{{NAME}}

A community plugin for [career-fetch](https://github.com/cyhsu/career-fetch).

## What it does

TODO: one paragraph.

## Install

```bash
# Once it's in the career-fetch registry:
node plugins.mjs add {{NAME}}

# Before listing (install directly from your repo at a pinned commit):
node plugins.mjs add <your-github-user>/career-ops-plugin-{{NAME}} --sha <40-hex-commit>
```

Then enable + consent:

```bash
node plugins.mjs enable {{NAME}}            # shows the capability card
node plugins.mjs enable {{NAME}} --confirm  # grants it
```

## Configure

- Secrets go in your `.env` (the names are in `manifest.json` → `requiredEnv`).
- Non-secret options go in `config/plugins.yml` under `plugins.{{NAME}}`.

## Get it listed as approved

Open a registry PR against career-fetch (see
[docs/PLUGINS.md](https://github.com/cyhsu/career-fetch/blob/main/docs/PLUGINS.md)).

## License

MIT
