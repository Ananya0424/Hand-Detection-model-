// ─────────────────────────────────────────────────────────────────────────────
//  Holobox Drone Reveal: every threshold, timing and look setting lives here.
//  Edit and reload the page (F5). No build step.
// ─────────────────────────────────────────────────────────────────────────────
export default {
  // shown in the camera view (D). Change it with every update: open pages reload themselves to the new version
  version: '2026-12-24 v10.5 (sharp drone, soft background)',
  autoUpdate: true,        // check for a new version every minute; reload when nobody is in front of the camera
  // 'interactive': hands control the drone live (see `interactive` below).
  // 'show': one gesture plays a timed show (see `timeline`).
  mode: 'interactive',

  // ── Interactive mode ──────────────────────────────────────────────────────
  //  hands down → drone floats in the back, moving gently up and down
  //  both hands raised above the shoulders and joined → drone comes to the centre
  //  hands move apart → drone explodes · hands join → parts come back together
  //  hands down again (or the person leaves) → drone goes back
  //  Heights are in shoulder widths below the shoulder line (0 = shoulder line).
  interactive: {
    // The drone floats in the centre. Hands open → it explodes; hands close (palms together) → it
    // rebuilds. Works at any height. Distances are in shoulder widths, so near or far doesn't matter.
    joinThreshold: 0.65,     // palms closer than this = closed
    apartThreshold: 1.1,     // palms farther than this = open (in between: no change)
    openHoldMs: 200,         // hands must stay open this long before the drone opens
    closeHoldMs: 150,        // hands must stay closed this long before the drone closes
    blobCenter: 0.45,        // ONE detected hand this close to the body's centre = palms together ...
    blobWristMax: 1.5,       // ... and (if the body model sees both wrists) both wrists this close to it
    blobWristVisibility: 0.5,
    blobHoldMs: 300,         // ... held still this long ...
    blobAfterSwipeMs: 1500,  // ... and not right after a swipe
    blobMaxSpeed: 0.8,       // ... and moving slower than this (net, shoulder widths/s); a moving lone hand is a swipe
    minHandSizeRatio: 0.65,  // hands smaller than this share of the biggest hand belong to someone farther back
    minHandVsBody: 0.4,      // ... or smaller than this share of the size expected from the person's shoulders
    reachX: 2.6,             // hands farther than this from the person's centre (shoulder widths) belong to someone else
    palmToShoulder: 0.4,     // palm length ÷ shoulder width (hands are the ruler when visible)
    poseAfterHandMs: 1500,   // ... and only if no hand was detected for this long
    poseOnlyVisibility: 0.75,// with no hands detected, use body wrists only if they are this clearly visible
    elbowUpLine: 0.35,       // other arm's elbow above this (raised, out to the side) = arms open
    minAgreement: 0.6,       // a new hand state must show up in this share of frames while it is held
    lostMs: 3000,            // nobody seen this long → drone rebuilds
    dropoutMs: 300,          // ride over detection gaps shorter than this
    smoothingMs: 30,         // smoothing of the hand gap
    wristVisibility: 0.5,    // pose wrists below this visibility count as not seen
    chestLine: 0.5,          // (used only to accept wrists that leave the frame at the sides)
    // Turning (the drone opens to turn): raise ONE hand above your head → full turns that way
    // (left hand → left, right hand → right) for as long as it stays up. Lower it: it finishes the
    // turn and stops facing the front. Hands together → back to the original position.
    aboveHeadMargin: 0.35,   // the hand must be this far above the nose (shoulder widths)
    raiseHoldMs: 150,        // raised this long before moving it turns the drone
    lowerHoldMs: 300,        // hands clearly seen DOWN this long before turning mode ends (blurred frames don't end it)
    raiseKeepMs: 1500,       // turning mode also ends if nothing at all is seen for this long
    raiseWristVisibility: 0.5,
    raiseElbowDist: 1.5,     // the raised hand must be this close to one of the visitor's elbows (shoulder widths) — ignores bystanders' hands
    raiseElbowBelowShoulder: 0.6, // ... and that elbow at most this far below the shoulders
    swipeGapMs: 400, lowHandGap: 0.8,
    handsOnlyMs: 2000,       // keep using hands this long after the body was lost
    // Touch-screen style control (the drone follows the hands directly)
    gapClosed: 0.5,          // hand gap (shoulder widths) at or below which the drone is closed (original)
    gapOpen: 2.2,            // sideways gap at which it is fully open; in between it opens step by step
    joinGap: 0.35,
    wristGapVisibility: 0.6, // when moving hands blur, follow the body model's wrists (both at least this visible)
    stomachLine: 1.1,        // hands lower than this (shoulder widths below the shoulders) are ignored: hands at the lower body = original
    stomachFrac: 0.7,        // ... or, when the hips are seen, this far from the shoulders down to the hips
    wristToHandA: 1.65, wristToHandB: -0.77,  // wrist gap → hand gap (fitted on real recordings)           // sideways gap at or below which the palms count as joined → original position
    dragGain: 120,           // degrees of turn per shoulder width the raised hand moves sideways (lower = calmer)
    maxYawSpeed: 300,        // the drone never turns faster than this (degrees / s): no sudden jumps
    yawFollowTime: 0.1,      // softness of the turn (s): rounds off jerks in the hand detection
    followTime: 0.03,        // how closely the drone follows the hands (s); smaller = faster, more jitter
    dragDeadband: 0.06,      // raised-hand wobble below this (shoulder widths) is ignored: a still hand keeps the drone still
    gapDeadband: 0.08,       // the same for the gap between the hands (opening)
    filterMinCutoff: 1.0,    // smoothing of slow hand movement (Hz, lower = smoother but later)
    filterBeta: 3.0,         // how quickly smoothing drops away as the hand speeds up (fast hand = no lag)
    restMs: 300,             // a hand with no net movement for this long is resting: the drone locks still
    outBacklash: 0.015,      // tiny backward twitches during a slow move are swallowed (≈3° of turn)
    keepOpenGap: 1.5,        // hands that vanish at least this far apart left the picture wide open → the drone stays open
    gapHoldMs: 1000,         // no hands and no wrists this long → the drone closes to its original form (blur during fast moves lasts < 0.5 s)
    spinDuration: 1.4,       // seconds for one full turn
    spinCooldownMs: 100,     // pause between full turns
    reverseCooldownMs: 0,    // (not needed with position turning)
    homeTime: 0.5,           // how quickly it turns back to the front when the hands join
    maxHomeSpeed: 240,       // how quickly it turns back to the front (degrees / s at most)
    bobAmplitude: 0.05,      // up/down movement (drone sizes)
    bobPeriod: 2.8,          // seconds per up/down cycle
    rotationSpeed: 0,        // degrees/second (0 = no turning)
    explodeSpeed: 1.8,       // exploded_view playback speed (1 = original)
    blend: 0.25,             // blend time between hover and exploded_view
    burstOnExplode: false,   // light burst from the hands when it explodes
    // left from the earlier "raise your hands" version (not used now)
    raiseLine: 0.0, downLine: 0.9, apartHoldMs: 250, maxFallSpeed: 99, returnDelayMs: 1500,
    parkPosition: { x: 0, y: 0, z: 0 },
    hints: { idle: '', center: '', exploded: '' },
  },

  // Diagnostics: record what the camera detects to logs/ (for tuning). Turn off for the event.
  diagnostics: { record: true, thumbsPerSecond: 2 },

  // ── Display ───────────────────────────────────────────────────────────────
  display: {
    aspect: 9 / 16,          // portrait 1080x1920; letterboxed in black on other windows
    pixelRatio: 'auto',      // 'auto' = sharp: at least minRenderScale× the screen pixels, or a number like 1
    minRenderScale: 2,       // render the drone at 2× and scale down (supersampling): sharp edges and details
    maxRenderPixels: 9e6,    // ... but never more pixels than this (protects slower graphics cards)
    background: 0xeeeeee,    // soft light grey (pure white 0xffffff was too harsh). Use 0x000000 for a black hologram look
    theme: 'auto',           // 'auto' picks light/dark from the background; or force 'light' / 'dark'
    contactShadow: false,    // soft shadow under the drone (light theme only)
    showHint: false,         // the hand icon + "Raise your hands…" text under the drone
    allowDebug: true,        // true = D key / ?debug open the camera + numbers overlay
    toneMappingExposure: 0.95,
    bloom: { strength: 0.32, radius: 0.5, threshold: 1.0 }, // threshold 1 = only HDR light (burst) glows
  },

  // ── Model ─────────────────────────────────────────────────────────────────
  model: {
    url: 'drone/model.glb',
    clips: { hover: 'hover', explode: 'exploded_view', assembly: 'step_by_step' },
    // Optional orientation fix applied to the model (radians).
    rotation: { x: 0, y: 0, z: 0 },
  },

  // ── Framing (the camera auto-fits the drone so nothing is ever cut off) ──
  framing: {
    fov: 28,                 // vertical field of view in degrees
    elevationDeg: 18,        // camera looks slightly down on the drone
    margin: 1.0,             // 1.0 = widest point just touches the screen edges (never cut off); larger = more air
    verticalBias: 0.0,       // shift the drone up (+) or down (-), fraction of screen height
    lookAhead: 0.7,          // seconds the camera zoom anticipates the exploded parts
    smoothing: 0.45,         // seconds; camera zoom easing time
    boundsSamples: 80,       // samples of exploded_view used to measure the parts' extent
  },

  // ── Camera input ──────────────────────────────────────────────────────────
  camera: {
    // Automatic camera choice. Cameras are scored by name; the best one wins.
    // Run with ?debug and press D to see every camera's name and score.
    preferredLabels: [],     // name fragments in priority order, e.g. ['Logitech BRIO', 'C920']
    avoidLabels: ['virtual', 'obs', 'manycam', 'xsplit', 'snap camera', 'nvidia broadcast',
                  'ir camera', 'infrared', 'windows hello', 'depth', 'meta quest', 'oculus'],
    preferExternal: true,    // prefer a USB camera over a built-in "integrated" one
    facing: 'front',         // Android/tablets: 'front' (faces the visitor), 'back', or '' (don't care)
    switchOnPlug: true,      // if a better camera is plugged in later, switch to it
    width: 1280,
    height: 720,
    frameRate: 30,
    fastShutterMs: 8,        // shorter exposure = less blur on fast hands (camera's auto was ~15.6 ms). 0 = camera auto. Key F toggles
    fastShutterBrightness: 20, // brighten the picture a little to make up for the shorter exposure
    mirror: true,            // the user sees themselves mirrored (natural left/right)
    restartDelayMs: 1500,    // retry delay if the camera disconnects
  },

  // ── MediaPipe ─────────────────────────────────────────────────────────────
  vision: {
    useWorker: true,         // run detection off the render thread (keeps 60fps)
    parallelWorkers: true,   // pose and hand models in separate workers, each at its own pace (faster)
    handMaxAgeMs: 160,       // combine a pose frame with hand results at most this old
    handDelegate: 'CPU',     // measured in the running app: CPU is fastest, the graphics card stays free for the drone
    handMaxFps: 30,          // hand model rate (pose is the main signal; hands refine it)
    delegate: 'CPU',         // body model: 'CPU' (fastest here, see handDelegate) or 'GPU'
    poseMaxAgeMs: 400,       // hand results use the latest body result at most this old
    poseModel: 'models/pose_landmarker_lite.task', // or models/pose_landmarker_full.task (more accurate, slower)
    handModel: 'models/hand_landmarker.task',
    wasmPath: 'vendor/mediapipe/wasm',
    numPoses: 2,             // track up to N people, then use the nearest
    numHands: 2,             // 2 = fastest (more makes the detector search for new hands on every frame)
    minPoseDetectionConfidence: 0.5,
    minPosePresenceConfidence: 0.5,
    minPoseTrackingConfidence: 0.5,
    minHandDetectionConfidence: 0.3,
    minHandPresenceConfidence: 0.3,
    minHandTrackingConfidence: 0.3,
    maxFps: 30,              // detection rate cap
  },

  // ── Gesture ("hands together → open") ─────────────────────────────────────
  //  Distances are measured in SHOULDER WIDTHS, so they work near and far.
  gesture: {
    togetherThreshold: 0.55, // palms closer than this count as "together"
    apartThreshold: 1.05,    // palms farther than this count as "separated" → trigger
    togetherHoldMs: 220,     // how long hands must stay together to arm
    separationWindowMs: 1400,// after leaving "together", must reach apart within this time
    smoothingMs: 45,         // low-pass time constant for the distance signal
    minShoulderWidth: 0.04,  // people narrower than this share of the image width are ignored (full body at a distance ≈ 0.06–0.10)
    minWristVisibility: 0.35,// pose wrist visibility needed to trust pose wrists
    handMatchRadius: 0.9,    // a detected hand belongs to the person if within this many shoulder widths of their pose wrist
    lostTrackingMs: 700,     // no person for this long → disarm (must join hands again)
    // separation speed (shoulder widths / second) mapped to burst strength 0..1
    speedForMinBurst: 1.5,
    speedForMaxBurst: 9.0,
  },

  // ── Show timeline (seconds) ───────────────────────────────────────────────
  timeline: {
    // Segments played after the gesture, in order. Remove or reorder freely:
    //   'spin' (fast turn), 'tricks' (flight tricks), 'explode' (exploded_view), 'assembly' (step_by_step)
    sequence: ['spin', 'tricks', 'explode', 'assembly'],
    segmentGap: 0.7,         // hover pause between segments
    tricks: {
      list: ['flip', 'roll', 'riseSpin'],
      durations: { flip: 1.5, roll: 1.4, riseSpin: 2.2 },
      gap: 0.35,             // pause between tricks
      lift: 0.32,            // how high tricks climb, in drone-sizes
      inflate: 1.06,         // camera eases back this much during tricks (tilted silhouette)
    },
    assembly: {
      start: 2.0,            // step_by_step section to play (seconds in the original clip)
      end: 96.7,
      timeScale: 5.5,        // playback speed (5.5x → about 17 s)
      crossFade: 1.3,        // parts fly from the drone to the layout
      holdLayout: 0.4,       // pause on the layout before building
      crossFadeOut: 1.0,
      layoutXMin: -0.3,      // the layout table: parts starting left of this x ...
      layoutYMax: -0.35,     // ... and below this y wait on the table (hidden until they move)
      popIn: 0.3,            // seconds for a part to pop in when it leaves the table
    },
    burstLead: 0.18,         // burst starts, then the drone reacts
    spinDuration: 1.6,       // (drone always visible) fast spin when the gesture fires
    spinTurns: 1,
    spinLift: 0.06,          // small rise during the spin, in drone-sizes
    showRotationSpeed: 8,    // turntable speed during the show, degrees/second
    // only used when idle.showDrone is false (drone hidden while idle):
    flyInDuration: 2.1,
    flyInSpins: 1.25,        // full turns while flying in
    flyInDepth: 8,           // the drone emerges from the burst, this many drone-sizes behind it
    hoverAfterFlyIn: 1.0,    // hover after the spin / fly-in, before exploding
    crossFade: 0.55,         // blend time between hover and exploded_view
    explodeTimeScale: 0.85,  // playback speed of exploded_view (1 = original 6.5s)
    explodePauseAt: 0.45,    // fraction of the clip where the parts are fully exploded
    explodePause: 0.6,       // extra hold at full explosion (0 = none)
    hoverAfterAssemble: 1.1,
    flyOutDuration: 1.5,
    flyOutSpins: 0.75,
    flyOutTo: { x: 0, y: 1.6, z: -7 },
    idleReturnDelay: 0.5,    // pause before the hint comes back
  },

  // ── Light burst ───────────────────────────────────────────────────────────
  burst: {
    minParticles: 600,
    maxParticles: 2400,
    minSpeed: 0.5,           // in drone-sizes per second
    maxSpeed: 1.8,
    life: [0.9, 2.2],        // seconds [min, max]
    size: [0.008, 0.024],    // fraction of drone size
    homingFraction: 0.32,    // share of particles that stream into the drone as it arrives
    colors: ['#ffffff', '#bfefff', '#6fd3ff', '#3b82ff', '#ffd9a0'],      // dark theme (emitted light)
    lightColors: ['#0a5cff', '#1e88ff', '#00a6e6', '#5aa9ff', '#0040c0'], // light theme (blue sparks)
    intensity: 2.6,          // HDR brightness (feeds bloom)
    flash: 3,                // peak point-light intensity at the burst (lights the drone)
    shockwave: true,
    testStrength: 0.75,      // strength used by the Space key test
    // Where the hands are on screen: camera coordinates are squeezed toward the centre by this
    originRange: 0.7,
  },

  // ── Idle ambience & hint ─────────────────────────────────────────────────
  idle: {
    showDrone: true,         // drone visible and rotating while idle; false = hidden until the gesture
    rotationSpeed: 20,       // idle rotation, degrees/second
    hintText: 'Join your hands, then open them',
    armedText: 'Now open them',
    dustCount: 0,            // floating dust specks (0 = none)
    dustOpacity: 0.35,
  },

  // ── Studio lighting ───────────────────────────────────────────────────────
  lighting: {
    environmentIntensity: 0.45,
    key:  { color: '#fff4e6', intensity: 1.8, pos: [ 3.0, 4.0, 4.0] },
    fill: { color: '#cfe0ff', intensity: 0.5, pos: [-4.0, 1.0, 3.0] },
    rimL: { color: '#8fc8ff', intensity: 2.6, pos: [-3.5, 2.0, -4.0] },
    rimR: { color: '#ffffff', intensity: 2.0, pos: [ 3.5, 2.5, -4.0] },
    top:  { color: '#ffffff', intensity: 0.5, pos: [ 0.0, 6.0, 0.5] },
  },

  // ── Keys ──────────────────────────────────────────────────────────────────
  keys: { debug: 'KeyD', test: 'Space', clickToTest: true }, // clickToTest: a mouse click/tap also plays the show
};
