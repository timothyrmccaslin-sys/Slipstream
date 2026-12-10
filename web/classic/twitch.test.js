import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeChannel, parseIrc, parseCommand, RateLimiter, backoffMs, anonNick, TwitchChat, IRC_URL } from "./twitch.js";

test("channel names are normalised from what a streamer might paste", () => {
  assert.equal(normalizeChannel("  #SomeStreamer "), "somestreamer");
  assert.equal(normalizeChannel("https://www.twitch.tv/Some_Streamer?x=1"), "some_streamer");
  assert.equal(normalizeChannel("twitch.tv/abc"), "abc");
  assert.equal(normalizeChannel("ab"), "");
  assert.equal(normalizeChannel("bad name!"), "");
  assert.equal(normalizeChannel(""), "");
});

test("anonymous nicks are justinfan + digits", () => {
  assert.match(anonNick(() => 0.5), /^justinfan\d{5}$/);
});

test("IRC lines parse: privmsg with tags, ping, join, other", () => {
  const m = parseIrc("@badge-info=;color=#FF0000;display-name=Cool\\sViewer;id=abc-1 :coolviewer!coolviewer@coolviewer.tmi.twitch.tv PRIVMSG #chan :!join please\r\n");
  assert.equal(m.type, "privmsg");
  assert.equal(m.login, "coolviewer");
  assert.equal(m.name, "Cool Viewer");
  assert.equal(m.channel, "#chan");
  assert.equal(m.text, "!join please");
  assert.equal(parseIrc("PING :tmi.twitch.tv").type, "ping");
  assert.equal(parseIrc("PING :tmi.twitch.tv").payload, "tmi.twitch.tv");
  assert.equal(parseIrc(":justinfan12345!justinfan12345@justinfan12345.tmi.twitch.tv JOIN #chan").type, "join");
  assert.equal(parseIrc(":tmi.twitch.tv 001 justinfan1 :Welcome").type, "other");
  assert.equal(parseIrc(""), null);
  // no display-name tag: falls back to the login
  assert.equal(parseIrc(":bob!bob@bob.tmi.twitch.tv PRIVMSG #c :hi").name, "bob");
});

test("chat commands: join, push, save, pit; case-insensitive; extra text ignored", () => {
  assert.equal(parseCommand("!join"), "join");
  assert.equal(parseCommand("  !JOIN  "), "join");
  assert.equal(parseCommand("!push"), "push");
  assert.equal(parseCommand("!save lots"), "save");
  assert.equal(parseCommand("!pit"), "pit");
  assert.equal(parseCommand("!pit soft"), "pit"); // compound arguments are ignored
  assert.equal(parseCommand("!pit    inter now"), "pit");
  assert.equal(parseCommand("!pitstop"), "");
  assert.equal(parseCommand("!boost"), "");
  assert.equal(parseCommand("join"), "");
  assert.equal(parseCommand("hey !join"), "");
  assert.equal(parseCommand(""), "");
  assert.equal(parseCommand(null), "");
});

test("rate limiter: per user and per command, in real seconds", () => {
  const rl = new RateLimiter({ push: 3, pit: 12 });
  assert.equal(rl.allow("a", "push", 0), true);
  assert.equal(rl.allow("a", "push", 2900), false);
  assert.equal(rl.allow("a", "push", 3000), true);
  assert.equal(rl.allow("b", "push", 3100), true);   // another driver is independent
  assert.equal(rl.allow("a", "pit", 3100), true);    // another command is independent
  assert.equal(rl.allow("a", "pit", 14000), false);
  assert.equal(rl.allow("a", "pit", 15100), true);
});

test("reconnect backoff doubles to a 30 s cap", () => {
  const z = () => 0;
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 20].map((a) => backoffMs(a, z)), [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  assert.ok(backoffMs(3, () => 0.999) <= 8000 * 1.2);
});

class FakeWS {
  static all = [];
  constructor(url) { this.url = url; this.sent = []; FakeWS.all.push(this); }
  send(s) { this.sent.push(s); }
  close() { this.onclose?.(); }
}

test("client: anonymous handshake, status, messages, ping and reconnect with backoff", () => {
  FakeWS.all = [];
  const statuses = [], msgs = [], timers = [];
  const c = new TwitchChat({ WS: FakeWS, rng: () => 0, onStatus: (s) => statuses.push(s.state), onMessage: (m) => msgs.push(m.text),
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {} });
  assert.equal(c.connect("not a channel!"), false);
  assert.equal(c.connect("#MyChan"), true);
  const ws = FakeWS.all[0];
  assert.equal(ws.url, IRC_URL);
  ws.onopen();
  assert.match(ws.sent[1], /^NICK justinfan\d+$/);
  assert.equal(ws.sent[2], "JOIN #mychan");
  assert.ok(!ws.sent.some((s) => /^(PASS|PRIVMSG)/.test(s)), "read-only: never sends credentials or messages");
  ws.onmessage({ data: ":justinfan10000!justinfan10000@justinfan10000.tmi.twitch.tv JOIN #mychan\r\n" });
  assert.equal(statuses.at(-1), "connected");
  ws.onmessage({ data: "PING :tmi.twitch.tv\r\n:u!u@u.tmi.twitch.tv PRIVMSG #mychan :!join\r\n" });
  assert.deepEqual(msgs, ["!join"]);
  assert.ok(ws.sent.includes("PONG :tmi.twitch.tv"));
  ws.onclose();                                  // drop: schedule a reconnect after 1 s
  assert.equal(statuses.at(-1), "reconnecting");
  assert.equal(timers.at(-1).ms, 1000);
  timers.at(-1).fn();
  FakeWS.all[1].onclose();                       // fails again: 2 s
  assert.equal(timers.at(-1).ms, 2000);
  c.disconnect();
  assert.equal(statuses.at(-1), "idle");
});

test("client: pause closes the socket without reconnecting; resume reconnects; disconnect cancels", () => {
  FakeWS.all = [];
  const statuses = [], timers = [];
  const c = new TwitchChat({ WS: FakeWS, rng: () => 0, onStatus: (s) => statuses.push(s),
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {} });
  c.connect("thir13n");
  FakeWS.all[0].onopen();
  c.pause();
  assert.equal(FakeWS.all.length, 1);
  assert.equal(timers.length, 0, "no reconnect scheduled while paused");
  assert.equal(statuses.at(-1).paused, true);
  assert.equal(c.want, true);
  c.resume();
  assert.equal(FakeWS.all.length, 2, "resume opens a new socket");
  c.pause();
  c.disconnect();
  c.resume();
  assert.equal(FakeWS.all.length, 2, "after disconnect there is nothing to resume");
});
