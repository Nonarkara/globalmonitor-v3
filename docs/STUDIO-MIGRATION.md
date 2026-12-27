# Moving this codebase to the Studio

Written 2026-12-27, updated 2026-12-28. Everything committed or uncommitted on the laptop is on GitHub.

## Clone (run inside an empty `conflict-tracker` folder)

```sh
git clone https://github.com/Nonarkara/globalmonitor-v3.git v3-classic
git clone https://github.com/Nonarkara/globalmonitor.git v3-global
git -C v3-global worktree add ../v3-middleeast middleeast
git clone https://github.com/nonarkara/mem-by-non.git v2-standalone
git clone https://github.com/nonarkara/middleeast-monitor.git v1-basic
```

| Folder | Live site | Cloudflare Pages project | Deploy |
|---|---|---|---|
| `v3-classic` (flagship, `main`) | globalmonitor.nonarkara.org | `globalmonitor` | by hand: `npm run deploy:pages` |
| `v3-global` (`main`) | asia.nonarkara.org | `asiawatch` | push to `main` |
| `v3-middleeast` (`middleeast`) | global.nonarkara.org | `globalmonitor-me` | push to `middleeast` |
| `v2-standalone` (`main`) | mem.nonarkara.org | `mem-by-non` | `wrangler pages deploy . --project-name mem-by-non --branch=main` |
| `v1-basic` (`main`) | conflict.nonarkara.org | `middleeast-monitor` | `wrangler pages deploy . --project-name middleeast-monitor --branch=main` |

## Set up once

- Node 26 and npm 11 were used on the laptop. In each app: `npm ci`, then `npx playwright install chromium`.
- `gh auth login` and `wrangler login`.
- The Cloudflare login has more than one account, so set `CLOUDFLARE_ACCOUNT_ID` before any `wrangler` deploy or it stops with an error.
- Copy `v3-global/.env.local` from the laptop by hand (AirDrop). It is ignored by git and must stay out of these public repos.
- Cloudflare Pages secrets live in Cloudflare and need no move.
- Git hooks do not travel with a clone.

## Branches holding unreviewed work (nothing here is merged)

| Branch | Repo | What it is |
|---|---|---|
| `studio/wip-v3-classic` | globalmonitor-v3 | uncommitted edits from the flagship checkout |
| `studio/wip-v3-middleeast` | globalmonitor | uncommitted edits from the World Console checkout |
| `studio/wip-v3-global-audit-docs` | globalmonitor | seven audit notes that were never committed |
| `studio/stash-2026-10-10-identity-audit` | globalmonitor | the October stash, with its untracked files |
| `studio/wip-mem` | mem-by-non | uncommitted `app.js` refactor and check scripts |
| `studio/wip-war-monitor` | middleeast-monitor | local editor and host settings |
| `studio/war-monitor-off-fly` | middleeast-monitor | the dead-news-proxy fix, now also on `main` |

The `classic` branch in `globalmonitor` is retired: its five stranded commits are now on the
flagship's `main`. Do not deploy from it.

## Open items

- **Ships.** The only ship source, aisstream.io, ends on 31 December 2026 and on 28 December delivered northern Europe only: no ships in the Gulf or Asia. The flagship reads the World Console's capture, so a push to `middleeast` refreshes it; it stops drawing a capture after 24 hours. Axiom answers 403. A new ship source has to be chosen.
- **World Console date slider.** It does not change the map and sits mostly under the ticker on phones. Kept until the owner says to remove it.
- **War Monitor.** Aircraft now come from adsb.lol through `/api/aircraft`, and `.wrangler/` is untracked. Old commits in that public repo still hold the Cloudflare account email. Some upstream news and weather requests still fail at times.
- **Keys that only the owner can add:** ACLED (conflict events are sample data) and NASA FIRMS for the flagship and World Console (Asia and MEM already show fires).
- Flagship deploys fail in CI: the repo has no `CLOUDFLARE_API_TOKEN` or `CLOUDFLARE_ACCOUNT_ID` secret. Deploy by hand.
- JAXA aerosol: JAXA redirects to a service-status page. The map says "unavailable".
- Asia phone map is below its 60% floor at 320×568 with text at 200% (53%).
- Held for review: eslint 10, vite 8, lucide-react 1, `@vitejs/plugin-react` 6, `eslint-plugin-react-hooks` 7.1.
- Open pull requests (none closed): flagship #3, #5, #8, #9, #12, #14; `globalmonitor` #5, #10, #35, #37, #49; MEM #3. What was useful in them is largely in the branches already.
