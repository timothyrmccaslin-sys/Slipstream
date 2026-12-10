import { test } from "node:test";
import assert from "node:assert/strict";
import {
  timingKind, fmtLapTime, parseLapStr, segmentTimes, qualifyStatus,
  boardFromTiming, boardFromLaps, qualiCutoffs, raceGapsFromTiming, lapsDown, timingValue, isRaceInfo,
} from "./timingboard.js";

test("timingKind classifies practice, quali, sprint quali, race and sprint", () => {
  assert.equal(timingKind({ type: "Practice", name: "Practice 3" }), "practice");
  assert.equal(timingKind({ type: "Qualifying", name: "Qualifying" }), "quali");
  assert.equal(timingKind({ type: "Qualifying", name: "Sprint Qualifying" }), "quali");
  assert.equal(timingKind({ type: "Sprint", name: "Sprint Shootout" }), "quali");
  assert.equal(timingKind({ type: "Race", name: "Race" }), "race");
  assert.equal(timingKind({ type: "Race", name: "Sprint" }), "race");
  assert.equal(timingKind({ title: "Abu Dhabi Grand Prix · Practice 1" }), "practice");
  assert.equal(timingKind({ session: "Race", sceneRace: true }), "race");
  // official Race fields beat a leftover Qualifying title (live session change, or stale heading)
  assert.equal(timingKind({ type: "Race", name: "Race", title: "Abu Dhabi Grand Prix · Qualifying" }), "race");
  // pack session type wins; meeting name is not passed as `name`
  assert.equal(timingKind({ session: "Race", title: "2024 British Grand Prix · Race", sceneRace: true }), "race");
  assert.equal(timingKind({ session: "Qualifying", name: "Qualifying", title: "2026 Abu Dhabi Grand Prix · Qualifying" }), "quali");
  // ?sim / live SessionInfo
  assert.equal(timingKind({ type: "Race", name: "Race", sceneRace: true }), "race");
});

test("fmtLapTime and parseLapStr round-trip", () => {
  assert.equal(fmtLapTime(83.334), "1:23.334");
  assert.equal(fmtLapTime(82.207), "1:22.207");
  assert.equal(parseLapStr("1:22.207"), 82.207);
  assert.ok(Math.abs(parseLapStr("+0.004") - 0.004) < 1e-9);
  assert.equal(fmtLapTime(0), "—");
  assert.equal(fmtLapTime(NaN), "—");
});

test("practice board ranks by best lap and computes gap to P1", () => {
  const S = {
    SessionInfo: { Type: "Practice", Name: "Practice 3" },
    TimingData: { Lines: {
      63: { Position: "1", BestLapTime: { Value: "1:23.334" } },
      4:  { Position: "2", BestLapTime: { Value: "1:23.338" } },
      1:  { Position: "3", BestLapTime: { Value: "1:23.458" } },
      22: { Position: "20", BestLapTime: { Value: "1:24.693" } },
      44: { Position: "18", BestLapTime: { Value: "" } },
    } },
  };
  const b = boardFromTiming(S);
  assert.equal(b.kind, "practice");
  assert.equal(b.byN.get(63).pos, 1);
  assert.equal(b.byN.get(63).bestStr, "1:23.334");
  assert.equal(b.byN.get(63).gapS, 0);
  assert.ok(Math.abs(b.byN.get(4).gapS - 0.004) < 1e-9);
  assert.ok(Math.abs(b.byN.get(1).gapS - 0.124) < 1e-9);
  assert.equal(b.byN.get(44).pos, 0);
  assert.equal(b.byN.get(44).bestStr, "—");
});

test("qualifying board uses grid order, Q3 time, and OUT tags; Q3 no-time is not OUT", () => {
  const line = (pos, times, knocked) => ({
    Position: String(pos),
    KnockedOut: !!knocked,
    BestLapTime: { Value: times.filter(Boolean).at(-1) ? fmtLapTime(times.filter(Boolean).at(-1)) : "" },
    BestLapTimes: times.map((t) => (t ? { Value: fmtLapTime(t) } : { Value: "" })),
  });
  const S = {
    SessionInfo: { Type: "Qualifying", Name: "Qualifying" },
    SessionStatus: { Status: "Finalised" },
    TimingData: {
      SessionPart: 3,
      NoEntries: { 1: 20, 2: 15, 3: 10 },
      Lines: {
        1:  line(1,  [82.877, 82.752, 82.207], false),
        4:  line(2,  [83.178, 82.804, 82.408], false),
        22: line(10, [83.386, 83.034, null], false), // reached Q3, no time
        87: line(11, [83.254, 83.041, null], true),
        44: line(16, [83.394, null, null], true),
      },
    },
  };
  const b = boardFromTiming(S);
  assert.equal(b.kind, "quali");
  assert.equal(b.byN.get(1).qLabel, "Q3");
  assert.equal(b.byN.get(1).qOut, "");
  assert.equal(b.byN.get(1).bestStr, "1:22.207");
  assert.equal(b.byN.get(4).bestStr, "1:22.408");
  assert.ok(Math.abs(b.byN.get(4).gapS - 0.201) < 1e-9);
  assert.equal(b.byN.get(22).pos, 10);
  assert.equal(b.byN.get(22).qOut, "");
  assert.equal(b.byN.get(22).qLabel, "Q3");
  assert.equal(b.byN.get(22).bestStr, "—");
  assert.equal(b.byN.get(87).qOut, "Q2");
  assert.equal(b.byN.get(87).qLabel, "Q2");
  assert.equal(b.byN.get(87).bestStr, "1:23.041");
  assert.equal(b.byN.get(44).qOut, "Q1");
  assert.equal(b.byN.get(44).bestStr, "1:23.394");
});

test("live Q1 does not mark the slowest cars OUT until they are knocked out", () => {
  const S = {
    SessionInfo: { Type: "Qualifying", Name: "Qualifying" },
    SessionStatus: { Status: "Started" },
    TimingData: {
      SessionPart: 1,
      Lines: {
        1: { Position: "1", KnockedOut: false, BestLapTime: { Value: "1:22.877" }, BestLapTimes: [{ Value: "1:22.877" }] },
        43: { Position: "20", KnockedOut: false, BestLapTime: { Value: "1:23.890" }, BestLapTimes: [{ Value: "1:23.890" }] },
      },
    },
  };
  const b = boardFromTiming(S);
  assert.equal(b.byN.get(43).qOut, "");
  assert.equal(b.byN.get(43).qLabel, "Q1");
  assert.equal(b.byN.get(1).qLabel, "Q1");
});

test("boardFromLaps ranks personal bests at the playhead and skips later or in-lap pits", () => {
  const laps = new Map([
    [63, [[1, 1000, 90, 1], [2, 2000, 83.334, 0], [3, 9000, 82.0, 0]]],
    [4,  [[1, 1500, 83.338, 0]]],
    [1,  [[1, 1800, 83.458, 0]]],
  ]);
  const early = boardFromLaps(laps, 3000, [{ n: 63 }, { n: 4 }, { n: 1 }], "practice");
  assert.equal(early.byN.get(63).pos, 1);
  assert.equal(early.byN.get(63).bestStr, "1:23.334");
  assert.ok(Math.abs(early.byN.get(4).gapS - 0.004) < 1e-9);
  const later = boardFromLaps(laps, 10000, [{ n: 63 }, { n: 4 }, { n: 1 }], "practice");
  assert.equal(later.byN.get(63).bestStr, "1:22.000");
});

test("segmentTimes reads array or numbered object shapes", () => {
  assert.deepEqual(
    segmentTimes({ BestLapTimes: [{ Value: "1:22.000" }, { Value: "1:21.500" }] }).map((x) => Number.isFinite(x) ? +x.toFixed(3) : x),
    [82, 81.5, NaN],
  );
  const o = segmentTimes({ BestLapTimes: { 0: { Value: "1:23.000" }, 2: { Value: "1:22.000" } } });
  assert.equal(o[0], 83);
  assert.ok(Number.isNaN(o[1]));
  assert.equal(o[2], 82);
});

test("qualiCutoffs default and NoEntries", () => {
  assert.deepEqual(qualiCutoffs({}, 20), { q1: 20, q2: 15, q3: 10 });
  assert.deepEqual(qualiCutoffs({ NoEntries: { 1: 22, 2: 17, 3: 12 } }, 22), { q1: 22, q2: 17, q3: 12 });
});

test("qualifyStatus during Q3 keeps a no-time Q3 driver in Q3", () => {
  const q = qualifyStatus(
    { Position: "10", KnockedOut: false, BestLapTimes: [{ Value: "1:23.386" }, { Value: "1:23.034" }, { Value: "" }] },
    { part: 3, finished: true, cutoffs: { q1: 20, q2: 15, q3: 10 } },
  );
  assert.equal(q.out, 0);
  assert.equal(q.qLabel, "Q3");
  assert.ok(Number.isNaN(q.bestS));
});

test("timingKind follows the shown session, not a mixed stale source", () => {
  // historical race pack (state.session after swap) even if a title lagged
  assert.equal(timingKind({ session: "Race", type: "Race" }), "race");
  // off-air latest-session loop stays quali
  assert.equal(timingKind({ session: "Qualifying", type: "Qualifying" }), "quali");
  // live race must not stay quali just because the previous title said so
  assert.equal(timingKind({ type: "Race", name: "Race", title: "Qualifying ended. Up next: Race" }), "race");
});

test("raceGapsFromTiming uses interval, gap to leader, lapped cars and pit flags", () => {
  const S = {
    SessionInfo: { Type: "Race", Name: "Race" },
    TimingData: { Lines: {
      63: { Position: "1", GapToLeader: "", IntervalToPositionAhead: { Value: "" }, NumberOfLaps: 4 },
      44: { Position: "2", GapToLeader: "+0.847", IntervalToPositionAhead: { Value: "+0.847" }, NumberOfLaps: 4 },
      1:  { Position: "3", GapToLeader: "+2.110", IntervalToPositionAhead: { Value: "+1.263" }, NumberOfLaps: 4 },
      4:  { Position: "4", GapToLeader: "+1 LAP", IntervalToPositionAhead: { Value: "+8.400" }, NumberOfLaps: 3 },
      16: { Position: "5", GapToLeader: "+12.010", IntervalToPositionAhead: { Value: "" }, NumberOfLaps: 4, InPit: true },
      81: { Position: "6", GapToLeader: { Value: "+14.500" }, IntervalToPositionAhead: "+2.490", NumberOfLaps: 4 },
    } },
  };
  const b = raceGapsFromTiming(S);
  assert.equal(b.kind, "race");
  const p1 = b.byN.get(63);
  assert.equal(p1.pos, 1);
  assert.equal(p1.gapS, 0);
  assert.equal(p1.intS, 0);
  assert.equal(p1.down, 0);
  const p2 = b.byN.get(44);
  assert.ok(Math.abs(p2.intS - 0.847) < 1e-9);
  assert.ok(Math.abs(p2.gapS - 0.847) < 1e-9);
  const p3 = b.byN.get(1);
  assert.ok(Math.abs(p3.intS - 1.263) < 1e-9);
  assert.ok(Math.abs(p3.gapS - 2.110) < 1e-9);
  const lapped = b.byN.get(4);
  assert.equal(lapped.down, 1);
  assert.ok(Number.isNaN(lapped.gapS)); // "+1 LAP" is not a time
  assert.ok(Math.abs(lapped.intS - 8.4) < 1e-9);
  const pit = b.byN.get(16);
  assert.equal(pit.pit, true);
  // missing interval is derived from gaps to the car ahead on the lead lap
  assert.ok(Math.abs(pit.intS - (12.010 - 2.110)) < 1e-9);
  const obj = b.byN.get(81);
  assert.ok(Math.abs(obj.gapS - 14.5) < 1e-9);
  assert.ok(Math.abs(obj.intS - 2.49) < 1e-9);
  assert.equal(lapsDown("+2 L"), 2);
  assert.equal(lapsDown("+1 LAP"), 1);
  assert.equal(timingValue({ Value: "+0.5" }), "+0.5");
});

test("raceGapsFromTiming formation/start has positions but empty gaps", () => {
  const S = {
    SessionInfo: { Type: "Race", Name: "Race" },
    TimingData: { Lines: {
      4:  { Position: "1", GapToLeader: "", IntervalToPositionAhead: { Value: "" }, NumberOfLaps: 0 },
      44: { Position: "2", GapToLeader: "", IntervalToPositionAhead: { Value: "" }, NumberOfLaps: 0 },
    } },
  };
  const b = raceGapsFromTiming(S);
  assert.equal(b.byN.get(4).pos, 1);
  assert.equal(b.byN.get(4).intS, 0);
  assert.equal(b.byN.get(44).pos, 2);
  assert.ok(Number.isNaN(b.byN.get(44).intS));
  assert.ok(Number.isNaN(b.byN.get(44).gapS));
});

test("isRaceInfo follows live SessionInfo for a race, not a leftover quali name on Type Race", () => {
  assert.equal(isRaceInfo({ Type: "Race", Name: "Race" }), true);
  assert.equal(isRaceInfo({ Type: "Race", Name: "Sprint" }), true);
  assert.equal(isRaceInfo({ Type: "Qualifying", Name: "Qualifying" }), false);
  assert.equal(isRaceInfo({ Type: "Sprint", Name: "Sprint Qualifying" }), false);
  assert.equal(isRaceInfo({ Type: "Sprint", Name: "Sprint Shootout" }), false);
  assert.equal(isRaceInfo({ Type: "Practice", Name: "Practice 3" }), false);
  // formation / start of a Grand Prix: still a Race
  assert.equal(isRaceInfo({ Type: "Race", Name: "Race", Meeting: { Name: "Abu Dhabi Grand Prix" } }), true);
});
