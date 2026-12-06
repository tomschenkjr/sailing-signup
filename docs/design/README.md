# Design reference: "Yacht Club" redesign (#13)

These are the target screens for the redesign. The source of truth is the design canvas
(https://claude.ai/artifact/U8SG4w5T4NjFBXHWWpR3V4, pages **Future app**, **Desktop** and
**Emails & texts**). This folder is a snapshot of it, so agents can work without opening the canvas.

- `mobile/*.png`: phone screens at 390 px wide (rendered at 2×)
- `desktop/*.png`: desktop screens at 1280 px wide (2×)
- `email/*.png`: one email per alert type, and the text-message thread
- `source/*.dc.html`: the canvas source for each screen. Plain HTML with inline styles: read
  it for exact spacing, sizes and colours. `{{name}}` and `<sc-for>` are the canvas's
  templating; the sample data is in the `renderVals()` script at the bottom of each file.

The screenshots are a local render. Fonts and colours are right, but small spacing can differ
from the canvas. When they disagree, `source/` wins.

## The screens also show future features

The mock-ups show where the app is going, not just today's app. **Restyle what exists; do not
build features in a redesign PR.** Leave these out (or keep today's version) until their issue is
done:

| On the mock-up | Issue |
|---|---|
| Meeting spot, map, "Getting there" | #22, #28 |
| Separate What to wear / Event sections with header image, FAQ links | #28 |
| FAQ editing, FAQ images | #18, #31 |
| Captains bringing guests in held seats | #27 |
| Text-message reminders, "Reply OUT", reminder settings | #16 |
| Sail playlist card, Tidal/Spotify buttons | #29 (music in Profile is #14 / PR #32) |
| Import from SailTime/Embark | #12 |
| Change email | #30 |
| "Message everyone", reminder time setting | not filed yet |

Section **order** on the sail page does apply now, for the sections that exist:
status → your guests → boat chat → on the water → (getting there / wear / event) → what to bring →
who's going → playlist.

## Design tokens

Use these names as CSS custom properties in `web/src/styles.css`. Never hard-code a hex value in a component.

| Token | Value | Use |
|---|---|---|
| `--navy` | `#15324A` | Primary: text, headings, captain seats, top bar, selected chips, the "next sail" card |
| `--harbor` | `#2C5A7E` | Secondary: passenger seats, links on dark, secondary accents |
| `--mustard` | `#E9A71A` | Action: primary buttons, toggles (on), held-seat outline, "you" seat, send button |
| `--mustard-ink` | `#8A5A00` | Mustard as **text** on light backgrounds (white-on-mustard and mustard-on-white fail contrast) |
| `--canvas` | `#F6F1E6` | Page background |
| `--sand` | `#DED5C0` | Borders, dividers, guest seats on the navy card |
| `--card` | `#FFFFFF` | Cards |
| `--line-soft` | `#ECE5D6` | Row dividers inside cards |
| `--muted` | `#5E6B73` | Secondary text |
| `--ink-2` | `#3E4C56` | Body text a step lighter than navy |
| `--guest` | `#9FBBD2` | Guest seats, guest avatar ring |
| `--seat-open` | `#CFC4AE` | Open-seat outline |
| `--good` / `--good-bg` | `#2F5A22` / `#E3EEDB` | Good sailing, "you're on the boat" |
| `--calm` / `--calm-bg` | `#6B4700` / `#FBF3DE` | Held-seat notice, captain chat message, heads-up |
| `--warn` / `--warn-bg` | `#A23A1D` / `#FBE3DD` | Cancelled, errors, destructive actions |

Rules:
- **Text on mustard is navy** (`--navy`), never white.
- Body text, headings and numbers are all **Newsreader** (Google Fonts, or self-host with
  `@fontsource-variable/newsreader`). Fallback `Georgia, serif`. Headings weight 600; body 400.
  Small text is one step larger than you'd use with a sans (minimum 13 px).
- Emails: most clients ignore web fonts, so use `'Newsreader', Georgia, serif` and expect Georgia.
- **Special events are plain text**, never a coloured tag: "**Boatmakase:** Fresh sushi."
- **Seat strip**: 12 seats; captain = navy, passenger = harbor, guest = `--guest`, held = mustard
  outline, open = `--seat-open` outline. On the navy card, captain = white, passenger = `--guest`, guest = sand.
- Who's going = **two-column roster** (option B). Avatars are initials in a circle: captains navy,
  passengers light blue, guests white with a `--guest` ring, "you" green.
- Tab bar (phone): line icons, Sails · News · FAQ · Captains (captains only) · Profile. No weather icon.
- Desktop (≥ 1024 px): top bar with the same sections; content max 1200 px; sail page in two
  columns (main 1fr, side 380 px); captain roster as a table.
- Tap targets ≥ 44 px; text contrast passes the standard (WCAG AA) check; radius 18 px cards,
  12 px buttons, 999 px chips.

## Screen map

| Reference | App file(s) | Sub-issue |
|---|---|---|
| mobile/01-sails, desktop/01-sails | `pages/SailList.tsx` | passenger screens |
| mobile/02-sail-detail, desktop/02-sail-detail | `pages/SailDetail.tsx`, `plan.tsx`, `components.tsx` (weather) | passenger screens |
| mobile/03-sign-up-with-guests | `pages/SailDetail.tsx` (join flow) | passenger screens |
| mobile/04-profile | `pages/Profile.tsx` | passenger screens |
| mobile/10-captain-manage-sail, desktop/10-captain-manage-sail | `pages/SailDetail.tsx` (captain view) | captain screens |
| mobile/11-captain-new-sail | `pages/SailForm.tsx` | captain screens |
| mobile/12-captains-menu | `pages/Captains.tsx` | captain screens |
| mobile/05-faq | `pages/Faq.tsx` | other screens |
| (no mock-up; follow the system) | `pages/News.tsx`, `Login.tsx`, `Pending.tsx` | other screens |
| email/emails | `supabase/functions/send-notifications/`, Supabase auth email templates | emails |

## Historical v0.5.0 branching plan

The redesign used the following branching plan. See [CONTRIBUTING.md](../../CONTRIBUTING.md) for current development.

```
main ─────────────────────────────────────────────────────────●  (v0.5.0 release)
  └─ redesign ──●────────────●──────●──────●──────●──────────┘
                ↑            ↑      ↑      ↑      ↑
     redesign/foundation     │      │      │      │
                  redesign/passenger │      │      │
                         redesign/captain   │      │
                                redesign/other     │
                                       redesign/emails
```

- `redesign` is the integration branch, cut from `main`. Nothing lands on `main` until the whole
  redesign is done, because `main` deploys.
- One branch per sub-issue, named `redesign/<area>`, cut from the **latest** `redesign`, with PRs
  **into `redesign`** (not `main`). Run each agent in its own git worktree.
- **Order:** `redesign/foundation` first, alone. Merge it. Then passenger, captain, other and emails
  can run **in parallel**, each branched from `redesign` after the foundation merge.
- Keep branches current with `git fetch && git rebase origin/redesign` before pushing, and again
  before the PR is merged. Resolve conflicts in favour of what's on `redesign` for shared files.
- If `main` gets a fix or feature while the redesign is in progress, a human merges `main` into
  `redesign` (merge commit, not rebase) and the open branches rebase onto it.
- Merge sub-PRs with **squash**. When all sub-issues are closed, open `redesign → main` as the
  v0.5.0 release PR and merge it with a **merge commit**.

## Favicon

The live favicon scheme is **navy-on-mustard**. The icon files for all three schemes
(`navy-on-mustard`, `mustard-on-navy`, `cream-on-navy`) are in `web/public/icons/`, named
`<scheme>-<file>`. `favicon-options.png` in this folder compares them.

To switch, change the `<scheme>-` prefix in the four icon `<link>` tags in `web/index.html`.
