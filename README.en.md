<p align="center">
  <a href="README.md"><img src="https://img.shields.io/badge/%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-ab1b2b?style=for-the-badge" alt="简体中文"></a>
  <a href="README.en.md"><img src="https://img.shields.io/badge/English-2da44e?style=for-the-badge" alt="English"></a>
</p>

# Daspatial SpatialMind Auto Check-in Plugin

A [Magpie](https://usemagpie.ai) / [OpenCode](https://opencode.ai) provider plugin that signs in to
[SpatialMind](https://www.daspatial.com/products/SpatialMind/) (a local geospatial AI desktop app, cloud at
`spatial-mind.daspatial.com`) so Magpie can:

- **Daily check-in**: with the Daily check-in switch on (Settings → Usage → Plugins), Magpie presses
  SpatialMind's check-in once a Beijing day per account, and the result shows on the account's Usage card.
  The Settings button ("Check in now") asks right away.
- **Credit balance**: the account's credit balance appears as a wallet window on the Usage card, from
  `GET /api/billing/credits/balance`.

It serves **no chat models** — SpatialMind has none of its own to give; this package is only the sign-in,
check-in and balance. (Unofficial.)

## Install

```sh
magpie plugin add spatialmind-auth
```

Or from this repository:

```sh
magpie plugin add github:xxlovewei/spatialmind-magpie
```

In the app, Plugins › Discover lists it; install, then sign in:

```sh
magpie plugin login spatialmind
```

## How it signs in

Browser OAuth (PKCE) against SpatialMind's admin (`https://spatial-mind.daspatial.com/api/admin`), using the
same `spatialmind-desktop` client the desktop app uses, with a loopback redirect on `http://127.0.0.1:<port>/callback`.
Magpie (the host) keeps the tokens; this package writes nothing to disk.

## Endpoints

The desktop app's local gateway proxies these to the admin with the user's JWT; holding the access token, this
plugin calls the admin paths directly. Responses are a `{success, code, data}` envelope; the plugin unwraps `.data`.

| Action | Endpoint | Result |
|---|---|---|
| Check-in status | `GET /api/billing/rewards/checkin/status` | `{enabled, checkedIn, todayCredits, streakDays, …}` |
| Check in | `POST /api/billing/rewards/checkin` | `{alreadyCheckedIn, credits, streakDays, …}` |
| Credit balance | `GET /api/billing/credits/balance` | `{availableBalanceCredits, …}` |

## Check-in outcomes

`claimed` (checked in now), `done` (already today), `inactive` (no check-in event on the platform now),
`failed`. Only `failed` is retried the day.

## Notes

- Unofficial: the check-in contract was read off the desktop app's own traffic and its admin API. A
  "press the platform's daily activity button" automation like this may be against SpatialMind's terms —
  check their terms before using it.
- MIT licensed.