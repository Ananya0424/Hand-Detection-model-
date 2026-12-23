# Holobox Drone Reveal

A hand-controlled drone for a Holobox. The drone floats in the centre, gently moving up and down:

| Visitor | Drone |
|---|---|
| palms **completely joined** | original position: closed, facing front |
| hands **a little apart** | opens a little; the wider the hands, the more it opens (follows the hands as fast as they move) |
| hands **fully apart** (arms open) | fully open (exploded) |
| **left or right hand raised above your head, then moved sideways** | the drone closes and turns with the hand, like dragging on a touch screen: slow hand → slow turn, fast hand → fast turn, hand still → drone still. The other hand is ignored while one is raised. |
| hands down, or out of sight for 1 s | back to the closed (original) form |
| nobody there for 3 s | back to the original position |

Hand height doesn't matter: above or below the shoulders works the same. A new hand state must hold for a moment (0.2 s open / 0.15 s close), and gaps between "open" and "closed" change nothing, so fast or jerky movements don't make it flicker. It reacts both ways at any moment.

- Portrait 1080×1920, white background (or black, see below), Three.js with studio lighting
- MediaPipe Pose + Hand Landmarker in background workers
- Runs fully offline: libraries and models are in this folder

---

## Run it

Requirements: **Node.js 18+** and **Google Chrome** (or Edge).

```bash
npm start
```

Then open **http://localhost:5180** in Chrome and allow the camera.

That's all. There's no build step and no internet needed. `node_modules` is only used to refresh libraries (see *Maintenance*).

| Key | Action |
|---|---|
| **D** | Toggle the debug view: camera feed, skeleton, wrist points, hand distance graph, state, FPS |
| **Space** / mouse click | Open / close the drone without a camera |
| **← / →** | Turn 45° left / right |
| **Backspace** / **Esc** | Close the drone and turn it back to the front |

Add `?debug` to the URL to start with the debug view open: `http://localhost:5180/?debug`.

**The screen shows only the drone by default.** The debug view (D and `?debug`), the hint text, the shadow and the dust are switched off in `config.js` → `display.allowDebug`, `display.showHint`, `display.contactShadow` and `idle.dustCount`. Set `allowDebug: true` again when you need to check the camera.

To use another port: `PORT=9000 npm start` (in PowerShell: `$env:PORT=9000; npm start`).

---

## Interactive mode settings

All in `config.js` → `interactive`:

- **Thresholds:** `joinThreshold` / `apartThreshold` are the palm gaps (in shoulder widths) for closed and open. Between them, nothing changes.
- **Hold times:** `openHoldMs` / `closeHoldMs` set how long a hand state must last before the drone follows. Higher values are calmer; lower values react faster.
- **Touch-screen control:** the drone opens in step with the gap between the hands: `gapClosed` (closed, original position) to `gapOpen` (fully open), in shoulder widths. `dragGain` is the degrees of turn per shoulder width the raised hand moves. `followTime` sets how tightly the drone follows (smaller = faster). `aboveHeadMargin` sets how high the hand must be raised.
- **Smoothness:** hand results drive the updates (about 20 per second on this PC, both detectors on the CPU so the graphics card stays free for the drone), and the drone glides between them. When moving hands blur and are lost for a moment, the opening follows the body model's wrists (`wristToHandA/B`).
- **Still hand = still drone:** the detector's wobble on a resting hand is ignored (`dragDeadband`, `gapDeadband`); real movement is followed 1:1, so a fast hand turns or opens it fast.
- **Fast shutter:** `camera.fastShutterMs` (8 ms) shortens the webcam's exposure for less blur on fast hands, if the camera allows manual exposure. Press **F** (with debug allowed) to switch between fast and the camera's auto exposure; the camera view shows which is on.
- **Online (Vercel):** camera recordings for diagnostics are only made on localhost, never on the hosted site.
- **Other people in view:** a raised hand only counts if one of the visitor's own elbows is raised next to it (`raiseElbowDist`). Hands much smaller than the visitor's (people farther back) are ignored (`minHandSizeRatio`).
- **Floating:** `bobAmplitude` / `bobPeriod` set the up/down movement. `rotationSpeed` makes it turn (0 = no turning).
- **Nobody there:** `lostMs` sets how long before it rebuilds.
- **Old timed show:** set `mode: 'show'` (tricks, step-by-step assembly etc., see *The show* below).

**Camera view (to see what it detects):** open `http://localhost:5180/?debug`, or press **D**. This needs `display.allowDebug: true`; set it back to `false` for the event. The camera image (mirrored, like a mirror) shows:
- circles on detected hands: blue = seen, orange = the hand that turns the drone, yellow = palms joined
- the dashed body-centre line, and the orange TURN LEFT / TURN RIGHT zones (lit up when the hand is inside one)

Under the camera image, five lines in plain words: DRONE (open/closed, turning), HANDS (how many seen and what that means), STATE, TURN (where your hand is, whether it is in a zone and ready), and CAMERA.

## How the gesture works

1. **Nearest person**: Pose Landmarker tracks up to 3 people. The one with the widest shoulders in the image is the nearest, and only that person counts. People whose shoulders are narrower than `minShoulderWidth` are ignored.
2. **Hand distance**: when Hand Landmarker finds two hands belonging to that person, the distance is measured between the palm centres. When the palms touch, Hand Landmarker often sees only one hand (or none). In that case the **Pose wrist + index + pinky points** are used instead.
3. **Normalised**: the distance is divided by **shoulder width**, so the same thresholds work near and far.
4. **State machine**:
   - Hands closer than `togetherThreshold` for `togetherHoldMs` → **armed** (the hint changes to "Now open them").
   - Distance passes `apartThreshold` within `separationWindowMs` → **trigger**.
   - Separation speed (shoulder widths per second) sets the burst strength.
   - While the animation plays, all input is ignored. Afterwards, the hands must come **together again** before the next trigger.

All thresholds are in `config.js` → `gesture`. Use the debug view (D) to tune them. The graph shows the live distance against the yellow (together) and pink (apart) threshold lines.

## The show (`mode: 'show'`)

**Idle:** the drone hovers (`hover`) and slowly rotates, with the hint below it.

**After the gesture** (about 44 s in total), a light burst at the hands streams into the drone (bigger and faster when the hands open faster), then:

| Segment | What happens | ≈ time |
|---|---|---|
| `spin` | one fast turn with a small lift | 2 s |
| `tricks` | flight tricks: hop + front flip, barrel roll, climbing spin and dive | 6 s |
| `explode` | `exploded_view` plays once, holds when fully exploded, reassembles | 8 s |
| `assembly` | the drone's parts fly off, then `step_by_step` rebuilds it piece by piece (5.5× speed) and it lifts off | 21 s |

The drone then returns to its idle rotation, and the next visitor can start.

- **Change the order, or drop segments,** in `config.js` → `timeline.sequence`. For example, `['spin', 'tricks', 'explode']` gives a 20-second show.
- **Tricks:** `timeline.tricks` sets which tricks, their durations and how high they climb.
- **Assembly:** `timeline.assembly` sets which part of `step_by_step` plays and how fast. Parts still waiting on the clip's layout table are hidden and pop in when they start moving, so only the drone being built is visible.
- **Hidden drone:** `idle.showDrone: false` hides the drone while idle. It then flies in out of the burst and flies away at the end.
- **Rotation speed:** `idle.rotationSpeed` and `timeline.showRotationSpeed`, in degrees per second.
- The camera zooms to fit the drone at every moment (exploded parts, tricks, the build), so no part of it is cut off.

### Background: white or black

`display.background` is **white** (`0xffffff`). On transparent-LCD Holoboxes, white pixels show the lit box behind them. The look adapts automatically:

- **White:** coloured sparks, a soft contact shadow under the drone, dark hint text. Rendering skips post-processing so the white stays pure white.
- **Black** (`0x000000`): glowing light burst with bloom and light hint text. This is the classic hologram look.

Force either with `display.theme: 'light' | 'dark'`.

## Files

```
index.html            page, hint overlay, import map
config.js             ← every threshold, timing, colour and light
src/main.js           renderer, lighting, model, auto-framing, show sequence
src/gesture.js        camera, detector driver, nearest person, gesture state machine
src/vision-core.js    MediaPipe setup + detection (used by worker or main thread)
src/vision-worker.js  module worker wrapper
src/burst.js          GPU particle burst, shockwave, ambient dust
src/debug.js          debug overlay
server.js             zero-dependency local server
start-kiosk.bat       Windows kiosk launcher
drone/model.glb       converted model (metal/roughness), used by the app
drone/source/         original model, unchanged
vendor/, models/      Three.js r188, MediaPipe tasks-vision 1.5.0, .task models
```

### About the model

The original `drone/source/Flying drone_.glb` uses `KHR_materials_pbrSpecularGlossiness`, which current Three.js doesn't support. It was converted with:

```bash
npm run convert-model
# = gltf-transform metalrough "drone/source/Flying drone_.glb" drone/model.glb
#   gltf-transform dedup drone/model.glb drone/model.glb
```

`metalrough` alone produced a 169 MB file, because it wrote a separate copy of the textures for each of the 77 materials. `dedup` merges the identical copies again without loss (one material, five 2048² textures, **20.7 MB**). The original file isn't modified.

---

## Holobox kiosk setup

> The Holobox brand/model, OS and camera weren't specified, so this covers Windows (most Holobox units run a Windows PC) and Android. Tell me the exact unit and I'll tailor it.

### Windows

1. **Display**: Settings → System → Display → set the Holobox screen to **1080×1920, Portrait**, scale **100%**. If the panel is natively portrait, keep orientation at its default.
2. **Install**: Node.js LTS and Google Chrome. Copy this whole folder to the PC, for example `C:\HoloboxDrone`.
3. **Test once**: double-click `start-kiosk.bat`. Chrome opens full screen with no prompts. Press **D** to check that the camera sees the visitor. Exit kiosk mode with **Alt+F4**.
4. **Auto-start at login**: press Win+R, type `shell:startup`, and put a **shortcut** to `start-kiosk.bat` in that folder.
5. **Auto-login**: run `netplwiz`, untick "Users must enter a user name and password" (or use Windows' Assigned Access / kiosk account).
6. **Stay awake**: Settings → System → Power → Screen and sleep → **Never**. Also turn off the screen saver and notifications (Focus / Do not disturb).
7. **Windows Update**: set active hours or pause updates during events, so the PC doesn't reboot mid-show.

The launcher uses `--use-fake-ui-for-media-stream`, which auto-approves the camera for this kiosk profile. In a managed IT environment you can use the Chrome policy instead: `VideoCaptureAllowedUrls = http://localhost:5180`, set under `HKLM\SOFTWARE\Policies\Google\Chrome`.

### Android

Browsers only allow camera access from `localhost` or HTTPS, so the app must be served on the device itself:

1. Install **Termux** (from F-Droid), then `pkg install nodejs`, copy this folder over, and run `npm start` inside it.
2. Open Chrome at `http://localhost:5180`, allow the camera, and use the menu's **Add to Home screen** option.
3. Lock it full screen with a kiosk launcher (for example Fully Kiosk Browser pointed at the same URL) or with Android **screen pinning**.
4. If the device is slow, set `vision.delegate`/`poseModel` to lighter values and `display.pixelRatio: 1` in `config.js`.

### Camera placement

- Mount the camera **centred, just above or below the screen**, facing the visitor at chest height. Both hands and both shoulders must be in frame at the typical standing distance (1–3 m).
- **The camera is chosen automatically.** Each camera is scored by its name, and the best one is used:
  - names in `camera.preferredLabels` win, in that order, e.g. `['Logitech BRIO', 'C920']`
  - virtual, depth and IR (Windows Hello) cameras are never used (`avoidLabels`)
  - a USB camera beats a built-in "Integrated" one (`preferExternal`)
  - on Android, the camera facing the visitor beats the back camera (`facing: 'front'`)
  - if the preferred camera is plugged in later, or reconnects, the app switches to it (`switchOnPlug`). A disconnected camera is retried automatically.
- To pin the Holobox camera exactly, press **D**. The `cameras` line lists every camera's name and score, with ▶ marking the active one. Copy part of the right name into `preferredLabels`.
- Avoid strong backlight behind the visitor (windows, spotlights).

---

## Tuning cheatsheet (`config.js`)

| Problem | Change |
|---|---|
| Triggers too easily | raise `gesture.apartThreshold`, raise `togetherHoldMs` |
| Hard to trigger | lower `apartThreshold` (e.g. 0.9), raise `togetherThreshold` (e.g. 0.65), raise `separationWindowMs` |
| People in the background react | raise `gesture.minShoulderWidth` |
| Burst too strong / weak | `burst.maxParticles`, `burst.maxSpeed`, `gesture.speedForMaxBurst` |
| Drone too small / too close to edges | `framing.margin` (smaller = bigger drone) |
| Idle rotation too fast / slow | `idle.rotationSpeed` |
| Show too long / short | remove segments from `timeline.sequence`, or raise `timeline.assembly.timeScale` |
| Low FPS | `display.pixelRatio: 1`, lower `display.bloom.strength`, `vision.maxFps: 20` |

## Maintenance

Refresh the vendored libraries and models (needs internet):

```bash
npm install
npm run setup
```

## Troubleshooting

- **Black screen with a red message**: the model failed to load. Start the app with `npm start` and open the page through the server; opening `index.html` as a file doesn't work.
- **No reaction to hands**: press D. If "camera error" appears, another app is using the camera or permission was denied. If "people 0" appears, the camera can't see the visitor's shoulders.
- **The first gesture after startup is slow**: MediaPipe warms up its GPU models on load. Wait for the debug view to show "MediaPipe ready".
