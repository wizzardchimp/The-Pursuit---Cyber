# Pursuit - Cyber room dashboard

The facilitator's leaderboard (`public/`) plus the service that receives "funds seized" entries from players' phones.

## Railway
Add a service to the project from this repo, then set:
- **Settings > Source > Root Directory:** `dashboard`
- **Variables:** `FACILITATOR_KEY` = a long key you choose (12+ characters). Never commit it.
- **Settings > Networking:** generate a domain.

Then put that address in `LIVE_SERVICE` in `../js/casefile.js` (and bump its `?v=` tag in
`../CashHub/cashgrab-admin.html`). On the room screen open the same address, press **Connect**
and enter the key.

Keep it to **one replica**: the current session is held in memory. Optionally set `DATA_FILE`
to a path on a volume to keep it across restarts.

## On this Mac
    node test.js            # checks
    node test-locally.js    # game + dashboard, iPhone on the same Wi-Fi

`makeCode` in `../js/casefile.js` must match `decodeResultCode` in `public/index.html`.
