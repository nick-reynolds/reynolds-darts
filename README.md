# Reynolds Darts

X01 scoring for phone and iPad, with every match, turn and dart kept for long-term stats.

## Run it locally

Needs Node 22.13 or newer. There is nothing to install.

```bash
npm start
```

Open http://localhost:3180. The terminal also prints the address to use from a phone or iPad on the same wifi.
Data is saved in `data/darts.db`. Run the tests with `npm test`.

Over plain http on your local network, the screen can still go to sleep and the app won't reopen without the
server, because browsers only allow those features over HTTPS. Both work once it is hosted.

## How stats are counted

- **Three-dart average:** points divided by darts, times three. A bust scores 0 and counts as three darts.
- **First nine average:** the same, over each player's first three turns of a leg.
- **Checkout %:** double-out games only. A dart counts as thrown at a double when 2 to 40 (even) was left. On 50 it
  counts only if it was the last dart or it hit the 25 or bull. Typed turns with an unknown count are left out.
- **Matches in progress** join the stats when they finish or are ended early. Ended-early matches have no winner.
- **One-player matches** are practice. They count towards averages, not wins.
- **Legs** rotate who throws first. Players 1 to 8. Best of is for two players, with an odd number of legs.

## Layout

| Path | What it does |
|---|---|
| `public/js/engine.js` | Rules, busts, checkouts, suggestions. Used by browser and server |
| `public/js/stats.js` | Averages and totals. Used by browser and server |
| `public/js/{setup,game,records}.js` | Screens |
| `public/js/store.js` | Saving, offline queue, settings |
| `server.js`, `db.js` | HTTP API and SQLite storage |
| `deploy/` | Service file, HTTPS proxy, backup script |

## Host it on an AWS instance

These steps assume Ubuntu, a domain pointing at the instance, and ports 80 and 443 open in its security group.
They have not been run against a real instance yet.

1. Install Node 22.13 or newer and [Caddy](https://caddyserver.com/docs/install).
2. Copy the project to `/opt/reynolds-darts`, then create the user and data folder:
   ```bash
   sudo useradd --system darts; sudo mkdir -p /opt/reynolds-darts/data; sudo chown darts /opt/reynolds-darts/data
   ```
3. Copy `.env.example` to `.env`. Anyone with the URL can use the app. To ask for a passcode, set `APP_PASSCODE`.
   ```bash
   sudo chown darts .env; sudo chmod 600 .env
   ```
4. Start the app:
   ```bash
   sudo cp deploy/reynolds-darts.service /etc/systemd/system/; sudo systemctl enable --now reynolds-darts
   ```
5. Put your domain in `deploy/Caddyfile`, add it to `/etc/caddy/Caddyfile`, then `sudo systemctl reload caddy`.
6. Back up every night (`sudo crontab -u darts -e`):
   ```
   0 4 * * * /usr/bin/env node /opt/reynolds-darts/deploy/backup.js
   ```

### Under a path on an existing nginx site

To serve it at an address like `example.com/darts`, skip Caddy. Copy `deploy/nginx-darts.conf` to
`/etc/nginx/snippets/`, add `include snippets/nginx-darts.conf;` inside the site's HTTPS `server` block, then run
`sudo nginx -t && sudo systemctl reload nginx`.

To move local data across, stop both servers and copy `data/darts.db` over.
