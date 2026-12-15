# Anonymous install counter

career-fetch sends nothing about its users. The one exception is an opt-in count: when a user agrees, the app sends one request with the body `{"event":"install"}`, once per install. This folder is the server that receives it, a Cloudflare Worker with one D1 table.

It stores only the UTC day and how many installs arrived that day. It stores no IP address, user agent or install id. Cloudflare still sees the sender's IP to deliver the request, and the consent prompt says so.

## Cost

Both run on Cloudflare's free plan, checked 2026-12-14:

- Workers Free: 100,000 requests per day.
- D1 on the Free plan: 5 million rows read and 100,000 rows written per day, 5 GB of storage.

One write per new install is far inside those limits. Past a limit, requests fail for the rest of that UTC day instead of being billed.

## Deploy (about 10 minutes, once)

1. Create a free account at https://dash.cloudflare.com/sign-up.
2. From this folder:

   ```bash
   npx wrangler login
   npx wrangler d1 create career-fetch-count
   ```

   Copy the `database_id` it prints into `wrangler.toml`.
3. Create the table and deploy:

   ```bash
   npx wrangler d1 execute career-fetch-count --remote --file=schema.sql
   npx wrangler deploy
   ```

   `deploy` prints the address, for example `https://career-fetch-count.<account>.workers.dev`.
4. Put `<address>/ping` in `COUNTER_URL` in `lib/usage-ping.mjs`, and `<address>/count` in `COUNT_URL` in `site/index.html`. Commit both.

Users who already said yes send their count the next time they start the app.

## Check it

```bash
curl https://career-fetch-count.<account>.workers.dev/count
```
