import { expect, test } from "bun:test";
import { MessageType } from "@hsn/protocol";
import { doorOpen, heartbeat, RekeyHub, SECOND } from "./support.ts";

test.each([
  ["expires between arrival and transmission", 500_000, 0],
  ["is still running at transmission", 2_500_000, 2],
] as const)("a heartbeat reply reflects a countdown that %s", async (_, atArrival, expected) => {
  const hub = await RekeyHub.create();
  const front = hub.members.sensors[0] ?? expect.unreachable("no sensor");
  expect(hub.command({ kind: "arm", sensors: [front.name], continue: true })?.ok).toBe(true);
  hub.advance(SECOND);
  const opened = doorOpen();
  if (opened.type !== MessageType.DoorChanged) return expect.unreachable("no door report");
  hub.radio(front.packet(opened));
  const countdown =
    hub.loop.state.alarm.countdowns.get(front.id) ?? expect.unreachable("no countdown");
  hub.advance(countdown.deadline - hub.now - atArrival);
  const before = front.took.length;
  hub.radio(
    front.packet(heartbeat({ flags: opened.flags, doorChangeCount: opened.doorChangeCount })),
  );
  expect(front.took.slice(before)).toHaveLength(1);
  expect(front.took.at(-1)).toMatchObject({
    type: MessageType.Reply,
    flags: { countdownStarted: expected > 0 },
    countdownRemainingSeconds: expected,
  });
});
