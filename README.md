# Jeopardy for Discord streams

A static web app, with no server of its own. You host from your PC and share the board window on Discord. Players buzz in from their phones over WebRTC (PeerJS).

| Page | Who | What |
|---|---|---|
| `host.html` | you, off-stream | control panel: answers, arming, judging, scores, undo |
| `board.html` | you, on stream | the board players see; opened from the host panel |
| `play.html` | players | buzzer, Daily Double / Final wagers, Final Jeopardy response |
| `edit.html` | you | build games with image/video/audio clues; import/export `.zip` |

## Put it online (GitHub Pages)

1. Create a repo and push this folder's contents to it (`index.html` at the root).
2. Repo Settings > Pages > Source: "Deploy from a branch", branch `main`, folder `/ (root)`.
3. Open `https://<user>.github.io/<repo>/`. That URL is what players use.

Any static host works (Netlify, Cloudflare Pages). For a quick local test: `python -m http.server 8080` and open `http://localhost:8080`. Players on other devices need a URL they can reach, such as the GitHub Pages one or your LAN IP.

## Running a game

1. Open **Host**, then pick a game (or "Add demo game" to try it).
2. Click **Open board**, click the board once to enable sound, and press F11. The board starts on a home screen with the room code and a QR code; press **Enter** (or Start) on the host panel to go to round 1. The **Home screen** button brings it back between rounds. Home screen music (a looping track set in the editor's Home screen tab, stored as `lobbyMusic` in `game.json`) fades out when a round starts, and the host panel has a button to show or hide the QR code.
3. In Discord, Go Live and share **the board window** (not your screen) with sound on.
4. Send players the join link or room code. They keep their score if they reconnect with the same browser.
5. For each clue: read it aloud, then press **Space** to arm the buzzers. Judge with **C** / **X**.

Keys: `Space` arm, `C` correct, `V` correct with the alternate answer, `X` incorrect, `R` reveal answer, `B`/`Esc` back to board, `Enter` next step, `Z` undo, `P` play/pause media.

### Fairness

Stream delay differs per viewer, so the buzzers stay closed until you arm them. Players who tap before that are locked out for 250 ms, as on the show. By default the winner is whoever had the fastest *reaction time*: each phone measures the time from receiving "armed" to the tap, so network latency doesn't decide who gets in. You can switch to plain arrival order in Settings.

The reaction time is self-reported by the phone, so a determined cheater could fake it. That's fine among friends.

## Game file format

A game `.zip` holds `game.json` and `media/`:

```json
{
  "title": "My game",
  "rounds": [
    { "name": "Jeopardy!", "categories": [
      { "name": "Science", "image": null, "clues": [
        { "value": 200, "clue": "This planet...", "answer": "Mars",
          "altAnswer": "", "altMult": 1.5, "dd": false, "allplay": false,
          "media": { "file": "pic.png", "type": "image", "loop": false },
          "music": null, "answerMedia": null }
      ]}
    ]}
  ],
  "final": { "category": "Inventions", "clue": "...", "answer": "...", "media": null, "music": null, "answerMedia": null,
             "responseType": "text", "scoring": "wager", "time": 0 }
}
```

`type` is `image`, `video` or `audio`. A category's optional `image` (same shape, type `image`) replaces its name on the board. `altAnswer` is a second accepted answer worth `altMult` times the value (or the wager, for Daily Doubles and Final Jeopardy); on the host panel it gets its own button (key `V`). Wrong answers always cost the normal value.

`allplay: true` makes an **Everyone plays** clue: each player secretly wagers $0 up to the clue's value (or sits out), sees the clue, types a response on their phone, and you judge each one (right adds the wager, wrong subtracts it). It uses the Final Jeopardy writing time from Settings. With `apForceMax: true` there is no wager step: everyone plays for the full value and taps **I'm ready** on their phone (you see who is ready) before you show the clue. `loop` makes a video or audio clue repeat.

- `music`: an audio track that plays together with the clue's media (a song over a silent video). Play/Pause/Restart on the host panel control both.
- `answerMedia`: an image, video or audio shown when you reveal the correct response.
- Final Jeopardy: `responseType` `"image"` has players send a picture from their phone (shrunk to 1600 px before sending); `scoring` `"points"` skips wagers, lets everyone play, and you type the points for each player; `time` overrides the writing time in seconds. The reveal shows your correct response first, then each player's response next to it. You can have any number of rounds, categories and rows. Games are stored in the browser (IndexedDB), so export a `.zip` to back one up or move it to another PC.

## Networking notes

- Signaling uses the free public PeerJS server (`0.peerjs.com`). After two devices connect, traffic goes directly between them.
- Some networks (mobile data, ISPs that share one public address among many customers, players in other countries) can't connect directly. Those players stay stuck on "Connecting". Fix it with a relay (TURN) server: make a free account at dashboard.metered.ca (20 GB/month free; a buzzer game uses a few MB), create a TURN credential, then in host **Settings > Relay server** click "Fill in Metered free-plan URLs" and paste the username and password. The join link then carries the relay settings, so stuck players must reopen the **new** link. Anyone with the link can see those credentials, so only share it with people you trust.
- To self-host signaling: run `npx -p peer peerjs --port 9000` and add `?peerHost=your.host&peerPort=9000&peerPath=/&peerSecure=1` to the URLs. Join links the host panel copies keep these parameters.
- If the host page reloads, click **Resume**. Phones reconnect on their own within a few seconds.

Libraries are in `vendor/`: PeerJS 1.5.5 (MIT) and JSZip 3.10.2 (MIT). The board loads the Anton and Libre Baskerville fonts from Google Fonts and falls back to system fonts when offline.
