# Pursuit - Cyber room dashboard

A welcome page with **two lobbies**, the room leaderboard for each (`public/`), and the service that receives
"funds seized" entries from players' phones and passes them to the right lobby.

## How it works
- Open the dashboard address and enter **one code**. The code decides the lobby.
- **A code already in use** opens that lobby (capitals and spaces don't matter).
- **A new code** asks "Start a new session with it?" first, so a typo can't take a lobby. Starting one needs 4 or more
  characters and a free lobby. Each lobby has its own seizure account number, timer and teams.
- The code box is a normal password field, so the browser can offer to remember it.
- Wrong or unknown codes are rate limited (12 a minute per network).
- Phones need no code: the seizure account number on the room screen sends their result to the right lobby.
- **Room screen controls:** the toolbar shows only the volume number and a three-dot menu (every control is in the menu,
  with its key beside it).

  | Key | Does |
  |---|---|
  | **Space** | starts the game, or resumes a paused clock. **Tap twice quickly** to end the game (asks first: Enter = yes, Esc = no) |
  | **H** | shows or hides the bio |
  | **I** / **O** | takes a minute off / adds a minute |
  | **-** / **+** | volume, 10 steps (music, effects, win video); remembered in that browser |
  | **F** | full screen |
  | **Shift+A** | admin mode (reset, remove teams) |

  Keys are ignored while typing in a box. Pause is in the menu; the clock shows PAUSED when it is paused.
- **Close lobby** (admin mode, Shift+A) frees it. A lobby nobody has had open for 3 hours frees itself.

## Railway
Add a service from this repo with **Root Directory** `dashboard`, then generate a domain. No variables are needed.
Optional variable `FACILITATOR_KEY` (12+ characters): the **owner key**, which frees a lobby whose code was
forgotten (Owner options on the welcome page). Keep it to **one replica**: lobbies are held in memory. The room
screen re-opens its lobby with the same code and account number if the service restarts.
Set `DATA_FILE` to a path on a volume to keep lobbies across restarts.

The game's `LIVE_SERVICE` in `../js/casefile.js` is this service's address.

## On this Mac
    node test.js            # checks
    node test-locally.js    # game + dashboard, iPhone on the same Wi-Fi

`makeCode` in `../js/casefile.js` must match `decodeResultCode` in `public/index.html`.
