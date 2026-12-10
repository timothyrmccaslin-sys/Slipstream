// Tiny shared state between the Music layer and the WebGL track glow.
// `bass` is a glow multiplier offset in [0, 0.20]: 0 when music is off or
// the effect is down, 0.10 at the default slider (the original +10%), up
// to +20% at 2×. `pulse` is the envelope times the pulse slider (0–2),
// used for the width swell and core lift. `ripple` / `rippleAmp` drive a
// one-shot wave that leaves the start/finish line on a strong beat.
// `jump` is a signed spring displacement in peak-units (1 = this beat's
// crest, a small negative is the landing overshoot). `jumpAmt` (0–2)
// scales the world-metre hop; 1 is the original v59 height. `squash`
// (0–1) is a brief glow-width spread at the landing. `jitter` is the
// current rail-shake amplitude in slider×envelope units (0–2). Written
// by music.js, read by glscene.js and trackview.js.
export const glowFx = {
  bass: 0, pulse: 0, ripple: 0, rippleAmp: 0,
  jump: 0, jumpAmt: 1, squash: 0, jitter: 0,
  // Tilt-shift strength (0–2, 0 = off). A view effect, not audio-driven:
  // it is set from the Visualizer slider and read by glscene.js.
  tilt: 0,
  // Glow light spill (0–2, 0 = off): where the neon would sink into terrain or
  // buildings it fades softly and lights their surface instead. A look
  // setting, not audio-driven, so it applies with or without music.
  spill: 1,
};

/** World-Z lift in metres for the current camera, scaled so a full jump
 *  at jumpAmt = 1 is about 1.4% of the framebuffer height (clearly
 *  visible at full-track zoom but not jarring). The 12–40 m clamp is
 *  multiplied by jumpAmt so 2× stays a straight doubling. */
export function jumpMeters(T) {
  const j = glowFx.jump || 0;
  const amt = glowFx.jumpAmt || 0;
  if (!j || !amt || !T) return 0;
  const lift = Math.max(1e-6, T.lift || 1);
  const peak = Math.min(40, Math.max(12, (0.014 * (T.h || 800)) / lift)) * amt;
  return j * peak;
}

/** Rail-only shake in metres. At slider×envelope = 1 this is about 0.5%
 *  of the framebuffer height, a modest tremble next to the jump. */
export function jitterMeters(T) {
  const a = glowFx.jitter || 0;
  if (!a || !T) return 0;
  const lift = Math.max(1e-6, T.lift || 1);
  const peak = Math.min(16, Math.max(4, (0.005 * (T.h || 800)) / lift));
  return a * peak;
}

// Car display settings from the Visualizer panel, read by trackview.js.
// `selScale` is the selected car's size multiplier (1.5, 2 or 4).
export const carFx = { selScale: 2 };
