# Honey-Do List

**No more "I thought you knew."**

A shared honey-do list for two people. One partner puts a task on the list, it
lands on the other person's phone in seconds, and when it's done the asker gets
told. Tasks can carry a reward — *"if you do this, I'll do this"* (back rub,
pick the movie, favorite dinner…) — and earned rewards sit in a "Sweet rewards
owed" section until they're paid up.

- One shared list per couple, kept on the server — both phones see the same list.
- Joining is simple: one person starts the list and gets an 8-letter couple
  code; their partner opens the same web address, taps **Join**, enters the
  code and their name. No passwords, no email.
- Each phone remembers who it is, so reopening goes straight to the list.
- Updates appear within a few seconds (the page quietly checks every 3 seconds).
- Buzz notices pop up in the app when your honey adds, finishes, or nudges
  something. Real phone push notifications work too if the optional
  `web-push` package is installed (see below) — the app works fine without it.
- Big readable text, mobile-first, pastel and playful.

## What's in here

```
honey-do-app/
  server.js          the whole server (Node.js, no required dependencies)
  package.json       start script + optional web-push dependency
  public/
    index.html       the whole app page (design + logic)
    sw.js            service worker for push notifications
    manifest.json    lets phones "Add to Home Screen" like an app
    icon.svg         honeycomb heart icon
  data.json          created automatically — all the lists live here
  vapid.json         created automatically if web-push is installed — keep private
```

## Run it on this computer (to try it)

You need Node.js 18 or newer. Then:

```
cd honey-do-app
node server.js
```

Open http://localhost:3000 in a browser. To test two phones' worth of people,
open it in a second browser (or a private/incognito window), start a list in
one, and join with the code in the other.

Optional, for real push notifications:

```
npm install
node server.js
```

That's it. Without `npm install` everything still works; you just get in-app
buzz notices instead of phone push notifications.

## Put it live so two real phones can use it

The app needs to live on a computer that's always on and reachable from the
internet. That's called **hosting**. You (John) will need a hosting account —
nobody can create it for you, and it should be in your name anyway, same as
your domain.

**Recommended first step: Render (render.com)** — free tier, plain steps:

1. Go to render.com and sign up (free). You can sign up with GitHub, Google,
   or email.
2. Put this `honey-do-app` folder into a GitHub repository (JJ can walk you
   through this, or do the file part with you).
3. In Render, click **New → Web Service**, pick that repository.
4. Settings Render asks for:
   - **Build command:** `npm install`
   - **Start command:** `node server.js`
   - **Instance type:** Free
5. Click **Create Web Service**. After a minute or two Render gives you a web
   address like `https://honey-do-list.onrender.com`.
6. Open that address on your phone, start your list, and text Pam the code.
   She opens the same address, taps **Join**, enters the code and her name.
   Done — same list on both phones.
7. On each phone, use the browser menu's **Add to Home Screen** so it sits
   there like a real app.

**Free-tier fine print, plainly:** Render's free tier puts the app to sleep
when nobody's used it for a while, so the first open of the day can take
~30–60 seconds to wake up. Also, free hosts may wipe the `data.json` file
when the app restarts or redeploys — meaning lists could be lost. Fine for
testing with Pam and Madison; before real customers rely on it, move to a
paid tier with a persistent disk (Render paid is about $7/month) or a small
VPS, and set `DATA_FILE` to a path on that disk.

Other hosts that work the same way: Railway, Fly.io, or any cheap VPS
(a small rented server, ~$5/month) where you run `node server.js` behind
HTTPS. Push notifications require HTTPS, which Render/Railway/Fly provide
automatically.

**Cost summary:** $0 to test on Render's free tier. About $5–7/month when you
want it awake all the time with data that can't be wiped. No other accounts
or services needed.

Later, if it takes off, you could point a domain you own (for example a
subdomain like `honeydo.hometradesiowa.com`, or its own domain) at the host —
that's a setting at Porkbun plus one setting at the host. Not needed to start.

## Settings (environment variables)

| Variable | What it does | Default |
|---|---|---|
| `PORT` | Port the server listens on. Hosts set this for you. | `3000` |
| `DATA_FILE` | Where lists are stored. Point it at a persistent disk in production. | `./data.json` |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | Push-notification keys. If not set and `web-push` is installed, the server makes its own and saves them in `vapid.json`. On hosts that wipe files, set these so phones stay subscribed. | auto-generated |
| `VAPID_SUBJECT` | Contact address sent with push notifications, like `mailto:you@example.com`. | placeholder |

## How the joining/security works

- The couple code is 8 characters from a 31-character alphabet (no confusing
  0/O/1/I/L) — about 850 billion possibilities. The code **is** the key:
  anyone with it can join that list, so share it like a house key.
- A list holds exactly two people. Joining again with the same name returns
  that person's seat (handy for a new phone); a third different name is refused.
- Failed code guesses are rate-limited (20 per 10 minutes per internet address).
- Only names, tasks, notes, and rewards are stored — no email, no passwords,
  no location. Everything typed is length-limited and displayed safely
  (no script injection).
- Backing up = copying `data.json`. That's the whole database.

## The honest limits of this version

- Updates arrive by checking every 3 seconds — plenty fast for a honey-do
  list, and much simpler than live sockets.
- Push notifications need the optional `web-push` package and HTTPS, and on
  iPhones they only work after "Add to Home Screen." In-app buzzes always work.
- One JSON file is perfect for couples testing it. Hundreds of couples would
  want a real database — that's a later, bigger build, same as app-store versions.
