// Streamer Mode: a toggle next to the Live button, shown only to signed-in users. While it is on, the page
// hides account identity (name, email, avatar), the chat panel, and extra chrome, so it is safe to screen-capture.
// The preference lives in localStorage (prefs.js); signing out turns it off.
import { auth } from "./auth.js";
import { loadStreamer, streamerOn, setStreamer, onStreamerChange, streamerActive } from "./prefs.js";

const btn = document.getElementById("streamer-btn");
const note = document.getElementById("streamer-status");
const root = document.documentElement;

function apply() {
  const signed = !!auth.user;
  const on = streamerActive(streamerOn(), auth.user);
  if (btn) {
    btn.hidden = !signed;
    btn.setAttribute("aria-pressed", String(on));
    btn.title = on
      ? "Streamer Mode is on. Your name, email, avatar and chat are hidden. Tap to turn off."
      : "Streamer Mode: hide your name, email, avatar and chat, and trim the screen for capture";
  }
  if (on) root.dataset.streamer = "on";
  else delete root.dataset.streamer;
  return on;
}

let announced = null;
function sync() {
  const on = apply();
  if (note && announced !== null && announced !== on) note.textContent = on ? "Streamer Mode on" : "Streamer Mode off";
  announced = on;
}

loadStreamer();
// auth.js restores a saved session synchronously on import, so a missing user here means signed out
// (or an expired session): never carry Streamer Mode across to the next sign-in.
if (!auth.user) setStreamer(false);
btn?.addEventListener("click", () => setStreamer(!streamerOn()));
onStreamerChange(sync);
auth.onChange((user) => {
  if (!user && streamerOn()) setStreamer(false); // emits, which runs sync()
  else sync();
});
sync();
