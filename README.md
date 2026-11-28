# r-coin

A family chore board. Parents add kids, put chores on the board with their own
r-coin value, and approve a job when it is really finished — only then are the
coins paid into the kid's wallet. Coins are spent on rewards the parents decide,
and a redemption is handed over (or declined) by a parent.

Runs on Cloudflare Workers with a D1 database.

## What it does

- **Kids** — name and colour, with a wallet balance built from an append-only
  coin ledger (never a mutable counter, so the total can always be explained).
- **Chores** — title, optional note, a custom r-coin value per chore (1–500),
  and either a specific kid or "anyone".
- **Approval** — a chore marked done becomes a pending request. Approving it
  writes the ledgers, declining it pays nothing. A request can only be settled
  once.
- **Rewards** — a shelf you fill with your own rewards and prices (1–5000
  r-coins). A kid asks for one; approving it spends the coins, and it is
  refused if the wallet no longer covers the price.
- **Schedules** — a chore repeats daily, weekly, monthly, quarterly or yearly
  (or is a one-off, or unlimited). Each kid can earn it once per period: the
  board shows "Back in 3 days" until the next approval is allowed, and the
  server refuses an early claim rather than trusting the button. A new board
  starts loaded with starter chores covering every schedule.
- **Timed chores** — a chore can carry a timer (1–240 minutes). The kid starts
  it, watches it count down in the kid view, and only when it has run can the
  chore be claimed. The start time lives in D1, so a reload or a closed tablet
  does not cheat the clock, and the Worker refuses an early claim.
- **The safe** — coins a kid puts away stop being spendable and grow at a daily
  percentage a parent sets ("2% a day"), compounding once per day for as long as
  they stay in. Each deposit keeps the rate it went in at, so changing the rate
  never rewrites what is already saved. A grown-up opens the safe for a named
  occasion (vacation, a birthday) and the coins plus their growth come back to
  the wallet. Growth is rounded down to whole r-coins when it lands.
- **Money, not just rewards** — on their board a kid has a **Redeem for money**
  button. It shows the active exchange rate a parent set ("1 r-coin = $1.20 ·
  Vacation") and what their wallet is worth at it. Asking sends the whole wallet
  at that rate to the parent's approvals list; handing it over spends exactly
  those r-coins and records `Money: $24.00` in the ledger.
- **Exchange rates** — named rates such as "Everyday" or "Vacation", each a
  number of currency units per r-coin (1.00, 1.20, 0.10…). One is in use at a
  time, and it is shown in one place only: the kid's **Redeem for money** panel,
  where the rate and what the wallet is worth in cash belong. Everywhere else the
  board speaks in r-coins, so a rate change never rewrites the shelves.
- **On the home screen** — the board installs as an app (web app manifest,
  icons, standalone window) and works with no network: a service worker keeps
  the shell and hashed assets, and a claim a kid makes while offline is held on
  the device and replayed when the connection returns. Each queued claim carries
  an id made on the device and the Worker stores one row per id, so a replay is
  never recorded twice and never pays twice. iOS has no Background Sync, so the
  replay happens the next time the app is open and online.
- **Kid view** — `#kid/<id>` is a full-screen board to hand to a child: their
  balance, their jobs with a big "I did it!" button, the reward shelf, and their
  own coin history.
- **Saving goals** — each kid can pin one thing they are saving for; the board
  shows a progress bar against their wallet. A kid picks a reward from the
  shelf, a parent can type any target. A goal picked from the shelf remembers
  that reward, so once the wallet covers it the goal grows an **Ask for it**
  button: the request lands on the parent's approvals list, notifies them, and
  their "Hand it over" is the acknowledgement that spends the coins.
- **Nudges** — a grown-up can let the board send a device notification when a
  job is waiting or an approval landed. The permission is optional and asked for
  once, in **House rules → Access**, which always says what the device decided.
  A refused permission is an ordinary answer, not an error: there is no crash,
  no repeated prompt and no console noise, and the in-page notes behave exactly
  as before. A browser without notifications says so in one line.
- **Fridge link** — one read-only link per household showing first names,
  wallets, streaks, the jobs on the board and how many things wait for a
  grown-up. It needs no sign-in, cannot claim, approve or spend, stores only a
  hash of the token, and can be switched off (which kills it immediately).
- **Coin corrections** — a grown-up can add or take r-coins for a reason that is
  not a chore ("bonus for the car wash", "put back a mistake"). It is a ledger
  row like any other, refused if it would take a wallet below zero.
- **A fair share of "anyone" jobs** — the house can cap how many shared jobs one
  kid may take up to per day, so nobody sweeps the whole board before breakfast.
- **Backup and restore** — every row the board owns downloads as one JSON file,
  and putting it back replaces the board. Logins and passkeys are never in it.
  A restore must be confirmed first, because it throws the current board away.
- **Devices** — a parent can list the signed-in sessions for the account and end
  any one of them from the tablet that is still trusted.
- **Starter list** — the chores tab offers a ready-made list (bed, table, pet,
  reading with a timer, bins, the car…) that a parent drops on the board with
  one tap, for a kid or for "anyone".
- **Reachable by keyboard** — a skip link, visible focus rings on every control
  and a reduced-motion preference that turns animation off.
- **Streaks and breaks** — the kid board counts days in a row with an approval,
  and a parent can pause a kid's chores for a week (a holiday should not break
  the streak or pile up overdue jobs).
- **Anyone jobs** — a chore with no kid assigned shows up under "Anyone can take
  these", so siblings can claim it first.
- **History and CSV** — the parent's History tab filters the ledger by kid, kind
  and date, exports it as CSV, and can undo a payout. An undo is a compensating
  `adjust` entry, never an edit of history.
- **Weekly recap** — the same tab prints a one-page "this week" summary per kid
  (jobs, earned, spent, wallet) for the fridge or the other parent.
- **Reward limits** — a reward can be capped per kid per month, so "film night"
  cannot be claimed five times.
- **House clock** — the household picks a timezone and the day its week starts.
  Daily chores return at local midnight and weekly ones on that weekday, instead
  of a rolling 24 hours from the last approval.
- **Co-parents** — a parent can invite the other grown-up onto the same board;
  they get a one-time password and choose their own at first sign-in. Both are
  listed under House rules, where either can hand out a new one-time password,
  lock the other out or remove them — never their own account. Each grown-up
  changes their own password under Setup → Access.
- **The fridge link** — a read-only page at `/view/<token>` for the fridge or a
  grandparent's phone: no login, just first names, wallets, the jobs on the
  board and how many things wait for a grown-up. Switching it off kills it.
- **Photo proof** — when a file bucket is bound as `FILES`, a kid can attach a
  photo (shrunk in the browser before it is sent) to a claim, and the parent sees
  a link to it in the approvals list. Without the binding the button is hidden.

## Accounts

Three kinds of account, one sign-in form:

- **App admin** — not a database row. It is whoever matches `ADMIN_LOGIN`
  (default `admin`) and `ADMIN_PASSWORD_HASH` in the Worker environment. Set
  `ADMIN_PASSWORD_HASH` to a bcrypt hash, never the password itself:

  ```sh
  node -e "import('bcryptjs').then(async m => console.log(await m.default.hash(process.argv[1], 10)))" 'your admin password'
  ```

  On Cloudflare put both in the Worker's variables (or secrets). Locally they go
  in `.dev.vars`, which is ignored by git.
- **Parents** — invited by the admin: household name, parent name and a login.
  The admin is shown a one-time password once; the parent's first sign-in lands
  on "Choose your password" and nothing else opens until they replace it.
- **Kids** — a parent sets a login and a short password (4–32 letters or
  numbers) per kid in **Setup → Access**. That is what a kid types on their own
  device.

**Switching to parent view needs the parent PIN.** A kid's session can only read
its own board and claim its own chores; the "Grown-ups" button asks for the PIN
set in Setup → Access, and "Back to kid" returns to the kid's board.

Passwords are bcrypt hashes (cost 10). Sessions are random 32-byte tokens; only
their SHA-256 is stored, in an HttpOnly, SameSite=Lax cookie that is marked
Secure over HTTPS. Five wrong tries lock a login or PIN for 15 minutes, changing
a password signs every other device out, and a kid's card and PIN are always
re-checked in the Worker, never in the page.

## Passkeys

A parent can add a passkey — Face ID, Touch ID, Windows Hello, or a phone's
screen lock — and sign in with it instead of typing. Everything here is additive:
the password always still works, and the kid→parent PIN boundary is untouched.

- **Enrolment** is in **Setup → Access → Passkeys**, and starts with the parent's
  password. A passkey is another way into the same account, so only someone who
  can already sign in may add one. Each passkey has a device label and a Remove
  button, which also asks for the password.
- **The server stores public keys only** (`credential_id`, `public_key`, sign
  counter, transports, label, backup flag) in `passkeys`. Private keys never
  leave the authenticator.
- **Challenges** live in `webauthn_challenges`, are bound to their purpose
  (`register` or `login`), expire after five minutes, and are spent with a
  single conditional `UPDATE`, so a replay cannot be verified twice.
- **Verification** runs in the Worker via `@simplewebauthn/server`, which is
  exercised under workerd by the test suite, not only in Node. Registration and
  sign-in both check the challenge, the expected origin, the relying-party ID,
  the credential's account and a required user-verification flag.
- **Failure is deliberately vague**: unknown credentials, a wrong origin, a
  missing user-verification flag and a bad signature all answer with the same
  message, and repeated failures are throttled per client address.
- **Sessions**: a successful passkey sign-in issues an ordinary session through
  the existing `createSession` / `sessionCookie` helpers, so unlocking with the
  parent PIN, sign-out and revocation all behave exactly as they do for passwords.

### Relying-party ID and HTTPS

A passkey is bound to one origin. When `APP_ORIGIN` is set it is authoritative,
and the relying-party ID is its hostname. When it is not — a plain
`wrangler deploy` sets no variables, and neither does the Sites preview — the app
uses the `https` address the request arrived on, so passkeys work on those
deployments without extra configuration. A loopback dev server may use its own
origin, which is what makes testing on `127.0.0.1` work; any other `http`
address is refused outright rather than half-working. Consequences worth knowing:

- Moving the app to a different hostname invalidates existing passkeys. The
  password still gets the parent in, and they can enrol again.
- `http://` addresses other than loopback cannot use passkeys at all; the UI says
  so rather than failing silently.
- Sub-domains do not share passkeys with their parent domain here, because the
  relying-party ID is exactly the configured hostname.

### Recovery policy

This is a deliberate split, not a side effect:

| Action | Sessions | Passkeys |
| --- | --- | --- |
| Parent changes their password | other devices signed out | kept |
| Admin resets a forgotten password | all signed out | **kept** — a forgotten password should not cost the parent their enrolled device |
| Admin disables the account | all signed out | **removed** — a lockout must not keep a key that can sign in |
| Parent removes a passkey | untouched | that one is deleted |
| Parent loses a device | password sign-in, then remove it | the lost one is deleted |

So the shortest way back in is always the password; if that is gone too, the
admin resets it, and the passkey still works afterwards. If the *device* is gone,
the passkey can be removed once the parent is back in.

## Start and check

```sh
bun install
bun run dev
bun test
bun run typecheck
bun run build
```

Open the URL printed by Vite. The server binds to `0.0.0.0` for Cloud previews
and runs the Worker with a local D1 database. With no auth configuration on a
loopback origin, one clearly labelled local preview identity is used. This
fallback never applies on a hosted origin or to incomplete sign-in config.

## Where things live

- `src/client/main.tsx` — the app shell, session handling and tabs.
- `src/client/views.tsx` — board, reward shelf, kids and the kid view.
- `src/client/extras.tsx` — goals, streaks, breaks, history/CSV, the weekly
  recap, the house clock, co-parent invites, photo shrinking, the device-nudge
  panel and the session list.
- `src/client/panels.tsx` — backup/restore, the fridge link, the shared-job
  limit, the starter chore list, coin corrections and the public fridge page.
- `src/client/notify.ts` — notification permission and sending, written so a
  refusal or an unsupported browser returns `false` instead of throwing.
- `public/sw.js` — the shell/asset cache, the offline claim queue and the
  `push` listener kept for a future push service.
- `src/client/ui.tsx` — avatars, r-coin chips, ledger list.
- `src/client/style.css` — design tokens (warm ochre accent, Bricolage
  Grotesque + Source Sans 3) and the bento grid that reflows 12 → 6 → 2 tracks.
- `src/worker/policy.ts` — who may call each `/api/app/*` route; anything not
  listed is refused.
- `src/worker/app.ts` — the private API, validation and authorization
  (`/api/app/rates`, `/api/app/rates/:id/activate`, schedule checks).
- `src/worker/auth.ts` — Sign in with Freebuff, accounts, and the local
  preview identity.
- `src/worker/accounts.ts` — bcrypt hashing, password and PIN rules, sessions,
  login throttling and the cookie helpers.
- `src/worker/passkeys.ts` — relying-party/origin resolution, challenge storage
  and spending, and passkey rows (public keys only).
- `src/worker/db.ts` — the versioned D1 migrations, row mapping, schedule maths
  and the one-shot state read (chores, runs, timers, rates).
- `src/shared/types.ts` — API types shared by browser and server.

Every row is scoped by the household of the signed-in account. Mutations reject
foreign origins, bind all SQL parameters, and answer with the whole family state
so the UI can never drift from the database. Balances are `SUM(ledger.amount)`,
so approving a chore and paying for a reward move through the same table.

## Publish with Freebuff

When publishing is requested, use the Publish button, or Sites tools:

1. Create/inspect the site and target preview first.
2. Enable Sign in with Freebuff using `sites_enable_auth`. For local login
   testing, supply the dev server's loopback origin and use only the returned
   development configuration locally. Never invent or reuse a client ID.
3. Provision Sites database storage as `DB` using `sites_add_storage`. Photo
   proof is optional: bind an R2 bucket as `FILES` (locally and on Cloudflare)
   and the claim photo button appears; without it nothing breaks.
4. Build and deploy with `sites_deploy` and `deploy.json`. Sites injects the
   reserved `FREEBUFF_CLIENT_ID`, `FREEBUFF_ISSUER` and `APP_ORIGIN` bindings.

Read `node_modules/@freebuff/auth/AGENTS.md` before changing sign-in. Never
derive the canonical origin from a request Host. Private routes authenticate
every request, key records by `sub`, reject foreign-origin mutations and return
private/no-store responses.

## GitHub Actions and your own Cloudflare

`.github/workflows/ci.yml` runs the same checks on every push and pull request:
`bun install --frozen-lockfile`, `bun run typecheck`, `bun run test`, `bun run
build`. Nothing is deployed from it.

`.github/workflows/deploy.yml` is manual (`workflow_dispatch`) and pushes the
board to your own Cloudflare account. Add two repository secrets first:

- `CLOUDFLARE_API_TOKEN` — a token with *Edit Cloudflare Workers*, D1 and R2.
- `CLOUDFLARE_ACCOUNT_ID` — from the Cloudflare dashboard.

It builds through `wrangler.jsonc`, which also carries the `r-coin` D1 database
id. Run `wrangler d1 create r-coin` once and put that id there if you use a
different account. Photo proof stays optional: create the bucket, bind it as
`FILES`, and the app grows the button.

## Verify before publishing

`bun test` runs against a real local D1 database through Miniflare: it covers the
approval payout, double-approval protection, redemption spending, overdraft
refusal, two-family isolation, signed-out refusals, origin checks and validation,
plus the house clock, goals and breaks, undo/history/CSV, reward limits, photo
proof and co-parent invites.
It also covers coin corrections, backup/restore, the fridge link, the shared-job
cap and the v5 schema.
`tests/passkeys.test.ts` drives WebAuthn with a software authenticator that makes
real P-256 keys, so enrolment, sign-in, replay, expiry, wrong-origin,
missing-user-verification, unknown-credential, password-gated removal, disable
and reset behaviour, and the migration versions are all exercised inside workerd.
Test identities are injected into the app factory only; the shipped Worker always
uses the SDK. Also test the built Worker in workerd with its assets/bindings, and
after provisioning verify real sign-in, sign-out and two-account isolation in a
browser.
