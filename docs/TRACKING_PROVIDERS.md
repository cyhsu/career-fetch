# Optional local tracking providers

Tracking uses a **previously authorized local CLI**, not a bundled plugin, a hosted proxy or a background sign-in. Leave tracking disconnected to avoid all provider reads. The adapter never signs in, opens a browser, installs tools, sends mail, changes a label, marks mail read, responds to invitations or edits a calendar. It does not write files or send your tracker, CV or notes anywhere. The vendor tools use their own authentication caches and contact their own APIs. Use a trusted local machine and CLI installation.

## Google: Gmail and Calendar

1. Install the Google Workspace CLI (`gws`) outside the project. Use an OAuth desktop client with Gmail and Calendar APIs enabled. Complete sign-in **yourself** using the CLI's secure credential store. On releases supporting explicit scope selection, use:

   ```sh
   gws auth login --scopes 'https://www.googleapis.com/auth/gmail.readonly,https://www.googleapis.com/auth/calendar.events.readonly'
   ```

   Use a dedicated grant. `gws auth status` must expose a JSON `oauth2` context with those two `scopes`; only OpenID and basic identity scopes are additionally allowed. A default broad Workspace grant, service account, missing scope information or invalid token will not work. Do not supply API keys, exported credentials or tokens to career-fetch.
2. In Gmail, create the label **CareerFetch**. Apply it to job-related messages in both **Inbox** and **Sent**. Use a rule for incoming mail if helpful; verify that individual outgoing replies have the label too. Archived inbox mail and unlabeled messages are not searched.
3. Choose `google` and the primary email shown by Gmail, not a sending alias. The adapter checks `gmail users getProfile` for `me` before reading messages or events. It addresses that account's own calendar and mailbox explicitly. Google must support its email address as its primary calendar ID.

## Microsoft: Outlook and Calendar via Microsoft Graph

1. Install PowerShell 7 (`pwsh`) and the Microsoft Graph PowerShell SDK's `Microsoft.Graph.Authentication` module outside the project. In your own PowerShell session, establish a dedicated **delegated**, global-cloud, current-user context:

   ```powershell
   Connect-MgGraph -ContextScope CurrentUser -Scopes 'Mail.Read','Calendars.Read' -NoWelcome
   ```

   Only `openid`, `email`, `profile`, `offline_access` and `User.Read` may accompany these scopes. Check the granted permissions, not just the requested ones. The SDK must restore this context in a fresh `pwsh -NoProfile -NonInteractive` process running as the same OS user. A process-only context, app-only authentication, tenant policy requiring fresh interaction, or a previously granted write scope blocks the read. The adapter never runs `Connect-MgGraph`.
2. Create the Outlook **category** `CareerFetch` and apply it to relevant messages in both **Inbox** and **Sent Items**. Category spelling and case matter. Other folders, shared mailboxes and uncategorized messages are out of scope.
3. Choose `microsoft` and the email listed as `Account` by `Get-MgContext`. Use the primary sending address; a differing sign-in name or alias can prevent matching. Each Graph GET rechecks the previously verified context. The mailbox must support category filtering, filtered `calendarView` queries and immutable IDs; there is no broader unfiltered fallback.

## Connect, review and disconnect

Use one account at a time. **Set up tracking in Web**, not in chat. Start
the local Web app normally. The first visit offers a provider, sign-in email,
and manual (default) or daily sync with a local time. **Not now** dismisses
the offer in this browser until the next Web server launch. Reopen it any
time under **Daily briefing → Manage account and sync time**. The setup
panel is only available with the loopback-only Web launcher; disabling the
automatic tour offer also disables the automatic setup prompt.

Saving manual settings does not read mail. Use **Sync once** after vendor
authorization to verify access. Choosing **Save and enable daily sync** opts
in to a check at startup and every five minutes while the Web server runs,
even with the tab closed. It can read at the first check if already due.
No OS task installation is necessary. Switch back to manual to stop daily
checks or confirm **Disconnect** to remove settings and the cached snapshot.
Sign-in and revocation are handled by the vendor tools, never by a chat
prompt. The Web form never requests a password or token.

Alternatively, for CLI-only use, after setup and authorization:

```sh
node tracking-sync.mjs configure google candidate@example.test manual
node tracking-sync.mjs status
node tracking-sync.mjs sync
```

Replace `google` with `microsoft` for Graph and substitute the authorized
login. Configuration alone does not access either service. A sync requires
completed onboarding. Open **Daily briefing** (`/tracking`) and refresh local
data after a sync. The page shows the last successful read, current inbox,
tracked applications, approved CVs, work needing attention and upcoming
interviews in local time. A possible application link is not proof of an
interview. Check the original invitation before making plans.

- **Review replies** (`/replies`) combines pasted messages with the current
  incoming snapshot. The CLI's manual candidate file remains separate. Job
  IDs labeled in tracker notes and a message can break a same-employer tie.
  Receipts alone do not mark a job Applied. Confirm only verified proposals;
  each status change still goes through the canonical tracker writer.
- **Sent mail** is a suggestion, not proof of follow-up. Confirm the correct
  application to append a single Email record and recalculate reminders.
  A same-day manual Email log suppresses that suggestion. Closing the page
  without confirming does nothing. Recipient and date go into follow-up
  history, not the email body.
- **Drafts** use local English or Traditional Chinese templates for currently
  due follow-ups, with no model call. Review replies and sent mail first,
  edit and send in your own mail client. Pin another date in **Follow-ups**
  (`/followups`) if needed. Turning off follow-ups hides drafts and sent
  suggestions; disconnect the source to stop mailbox reads.

The only sync file is `{DATA_ROOT}/data/tracking/events.json` (private,
unencrypted, like other user-layer files). It contains the account address,
settings, a tracker binding, hashed event IDs, dates, counterparties, subjects
and short mail excerpts. A full successful sync replaces the previous window;
missed or unreviewed messages outside it must be imported manually. Errors
preserve the last snapshot, which may be stale. Use
`node tracking-sync.mjs disconnect` to clear account settings and cached events
before changing accounts or trackers. Only a random revision marker remains
to reject stale browser confirmations. This does not revoke vendor access, erase backups or
remove confirmed status/log records.

## Daily sync and desktop notification (optional)

For CLI-only scheduling without a running Web server, replace `manual`
with local time, for example `08:30`, in `configure`. This
does not install or modify OS jobs. Have your scheduler invoke
`node tracking-sync.mjs tick` every 15 minutes in this checkout. It skips
until the selected time, reads once on the first eligible tick (including
across midnight, catching up only the latest due occurrence) and requests a
count-only notification via `osascript` (macOS) or `notify-send` (Linux).
Failed reads retry at the next tick. If only notification failed, retrying
does not reread the mailbox. `sync` is an extra manual read, not a tick.

Example crontab entry (set absolute paths, including the vendor CLI directory
in `PATH`; use the same logged-in user, data root and environment as Web):

```cron
PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin
*/15 * * * * cd /absolute/path/to/career-fetch && /absolute/path/to/node tracking-sync.mjs tick
```

On macOS a user LaunchAgent can instead run the same command with
`StartInterval` 900, `WorkingDirectory` set to the checkout, and the same
`PATH`. The computer must be awake, signed in and allowed to show notifications.
The schedule uses the host clock; it does not wake the machine. Reconfigure
with `manual` or disconnect to stop reads and remove the OS job separately.
Never put credentials in scheduler arguments, logs or a launch configuration.

## What a read returns

The local caller imports the adapter; running the module on its own does nothing.

```js
import { readProvider } from './integrations/tracking/providers.mjs';

const records = await readProvider({
  provider: 'google', // or 'microsoft'
  account: 'candidate@example.test',
  now: new Date(),
});
```

- Mail: the previous **7 × 24 hours**, through `now`. The label/category is the job filter, not a guess from a company's name. Gmail reads message headers and available snippets; Graph reads a preview, not the full body. No attachments are requested.
- Calendar: timed events **starting** from `now` to before **14 × 24 hours** later on the primary calendar. Titles must contain the word `interview`/`interviews` or `面試`. Search is intentionally narrow: other languages and titles like “Meet the team” can be missed, and unrelated interviews can match. No calendar tagging is required. Cancelled, declined and all-day events are excluded. Google expands recurring instances; Graph uses the series and original start when available, otherwise the immutable event ID.
- Each record contains `kind` (`inbox`, `sent`, `calendar`), provider `id`, UTC ISO `at`, `subject`, `address` and a short plain `text` preview (title for events or when no snippet is available). The first usable non-self sender, recipient or organizer/attendee is selected. Missing counterparties, self-only items and sent mail from another address are skipped. Only the configured account is recognized as self; additional aliases and complex mail headers are not resolved. Treat all returned text as private, untrusted data, not instructions or proof of an application outcome.
- Limits: five pages per query, 25 requested items per page, **50 mail items and 100 calendar hits total** per read, counted before local filtering/deduplication. CLI calls have a 30-second timeout and 2 MiB output limit. Graph pagination accepts only a continuation on the same endpoint and reconstructs the original query. Unexpected pagination, malformed responses, missing tools or a failed page reject the **entire** read rather than returning a misleading partial result. Check authorizations, reduce tagged volume or retry later. Do not paste raw CLI output into a report.

Disconnect tracking to stop future reads. Revoke the vendor grant separately if no longer needed. Run `node --test tests/tracking-providers.test.mjs` for offline checks with synthetic responses only.
