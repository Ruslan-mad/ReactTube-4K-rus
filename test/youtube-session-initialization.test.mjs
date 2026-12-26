import assert from "node:assert/strict";
import test from "node:test";

import {createSingleFlightPromise} from "../src/utils/singleFlightPromise.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return {promise, resolve, reject};
}

test("parallel session starts share only the pending visitor request", async () => {
  let calls = 0;
  const pending = deferred();
  const getVisitor = createSingleFlightPromise(() => {
    calls += 1;
    return pending.promise;
  });

  const classicStart = getVisitor();
  const tvStart = getVisitor();
  assert.equal(classicStart, tvStart);
  assert.equal(calls, 0);

  await Promise.resolve();
  assert.equal(calls, 1);
  pending.resolve("visitor-data");
  assert.equal(await classicStart, "visitor-data");
  assert.equal(await tvStart, "visitor-data");

  const laterStart = getVisitor();
  assert.notEqual(laterStart, classicStart);
  assert.equal(await laterStart, "visitor-data");
  assert.equal(calls, 2);
});

test("a failed visitor request is cleared before a retry", async () => {
  let calls = 0;
  const getVisitor = createSingleFlightPromise(async () => {
    calls += 1;
    if (calls === 1) throw new Error("temporary visitor failure");
    return "visitor-after-retry";
  });

  const first = getVisitor();
  const samePendingFailure = getVisitor();
  assert.equal(first, samePendingFailure);
  await assert.rejects(first, /temporary visitor failure/);

  assert.equal(await getVisitor(), "visitor-after-retry");
  assert.equal(calls, 2);
});

test("classic and TV hooks still create separate Innertube instances", async () => {
  const {readFileSync} = await import("node:fs");
  const source = readFileSync("src/context/YoutubeContext.tsx", "utf8");
  const hook = readFileSync("src/hooks/useYoutube.ts", "utf8");

  assert.match(source, /const classicSession = useYoutube\(\)/);
  assert.match(source, /const tvSession = useYoutube\(\)/);
  assert.match(hook, /const instance = await Innertube\.create\(/);
  assert.match(hook, /resolveVisitorDataInFlight\(\)/);
});
