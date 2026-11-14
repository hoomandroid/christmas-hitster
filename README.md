# Christmas Hitster – Stage 2 (host + big screen + phones)

## One-time Spotify setup
1. developer.spotify.com/dashboard → Create app, tick **Web API** and **Web Playback SDK**.
2. Redirect URI, exactly: `http://127.0.0.1:8888/callback`
3. Copy the Client ID into `.env` (copy `.env.example`). Never share or commit it.

## Run
```
npm install
npm start
```
On the **host laptop** open **http://127.0.0.1:8888** in Chrome or Edge (not `localhost`) and allow popups.
Players do **not** use that address: they scan the QR code on the big screen. On first run, allow Node.js through the firewall for **private networks**.

## Running a game
1. **Login with Spotify**, wait for "Player ready ✔".
2. **Lobby:** click **Open Big Screen**. It shows a QR code, the join address and the Wi-Fi name. Put the window on the projector (click it or press F for fullscreen). Players scan, type a name and appear in the lobby. Use ✕ next to a name to remove someone.
3. **Check Connection** (green / amber / red) shows the join address, whether the server is reachable, and a green tick once a phone has loaded the player page. If a phone can't load the page, the venue Wi-Fi may block device-to-device traffic: switch the laptop and phones to your phone hotspot.
4. **Prepare songs**, then pick 4 easy, 3 medium and 3 hard (or **Auto-pick**). The number beside each song is its clip start in seconds. Press ▶ to hear 6 seconds from there and adjust. You can also search Spotify and add songs.
5. **Start Game.** Each round: **Play** → players' phones show their choices and the big screen shows them too → **Replay** or **+3 Seconds** if needed → **Reveal**. The song then plays on until **Stop music** or **Next Round**.

## Questions and scoring
| Difficulty | Clip | Phone choices | Base points |
|---|---|---|---|
| Easy | 5s | 4 song titles | 1000 |
| Medium | 3s (from the chorus) | 4 song titles | 2000 |
| Hard | 1s (from the chorus) | 4 song titles | 3000 |

- Speed bonus: up to +500, shrinking to 0 over 30 seconds after the clip first plays.
- Extra time: each extra second you give before a player answers costs that player 10% of the base points (never below 50%). One **+3 Seconds** press is 30%.
- Streak: +10% per consecutive correct answer, up to +30%.
- One answer per player per round. Players who join mid-round start from the next round. Reconnecting phones keep their score.
- Answers are scored on the server and never sent to phones or the big screen before Reveal.

## Files you may edit
- `songs.json` – built-in songs. `startSeconds` for medium/hard are **estimated chorus times**: check each with ▶ in the picker (edits are saved in `start-overrides.json`).
- `custom-songs.json` – songs you added through search (created automatically).
