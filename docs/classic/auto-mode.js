// Auto mode for the Chat Race: after the results screen has been up for a while, open a fresh lobby and start the
// countdown by itself. Pure state machine (no DOM), so it can be unit-tested.
//
// States: "off" | "idle" (on, nothing pending) | "results" (counting down to the next lobby) | "lobby" (fresh lobby,
// countdown started by auto)
export const AUTO_RESULTS_S = 15;

export class AutoMode {
  constructor({ enabled = false, resultsS = AUTO_RESULTS_S } = {}) {
    this.enabled = !!enabled;
    this.resultsS = resultsS;
    this.state = this.enabled ? "idle" : "off";
    this.left = 0;
  }

  /** Streamer flips the toggle. Returns an action: "startCountdown" if a lobby is open with no countdown running. */
  setEnabled(on, { phase = "idle", cdRunning = false } = {}) {
    this.enabled = !!on;
    if (!on) { this.state = "off"; this.left = 0; return null; }
    if (this.state === "off") this.state = "idle";
    if (phase === "lobby" && !cdRunning) return "startCountdown";
    if (phase === "results" && this.state !== "results") { this.state = "results"; this.left = this.resultsS; }
    return null;
  }

  /** A results screen (winner, or the no-race notice) just appeared. */
  onResults() {
    if (!this.enabled) return;
    this.state = "results";
    this.left = this.resultsS;
  }

  /** One second passed on the results screen. Returns "newLobby" when it runs out. */
  tickResults() {
    if (!this.enabled || this.state !== "results") return null;
    this.left -= 1;
    if (this.left <= 0) { this.state = "lobby"; this.left = 0; return "newLobby"; }
    return null;
  }

  /** Streamer presses Skip on the results screen. */
  skipResults() {
    if (!this.enabled || this.state !== "results") return null;
    this.state = "lobby"; this.left = 0;
    return "newLobby";
  }

  /** The streamer opened a lobby by hand, or the game ended (End race, Streamer Mode off, sign-out, Live takeover). */
  reset() {
    this.left = 0;
    this.state = this.enabled ? "idle" : "off";
  }

  get pending() { return this.state === "results"; }
}
