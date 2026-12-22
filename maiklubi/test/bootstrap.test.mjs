import test from "node:test";
import assert from "node:assert/strict";
import { retryBootstrap } from "../bootstrap.mjs";

test("sign-in is retried with growing gaps until it works, then reported once", async () => {
  const waits = [];
  let tries = 0, ready = 0;
  await retryBootstrap({ bootstrap: async () => ++tries === 6, onReady: () => { ready++; }, wait: async (ms) => { waits.push(ms / 60000); } });
  assert.deepEqual(waits, [1, 5, 15, 60, 60]);
  assert.equal(ready, 1);
});

test("no waiting when it works at once, or when there is nothing to sign in with", async () => {
  let waits = 0;
  const wait = async () => { waits++; };
  assert.equal(await retryBootstrap({ bootstrap: async () => true, wait }), true);
  assert.equal(await retryBootstrap({ bootstrap: async () => null, wait }), false);
  assert.equal(waits, 0);
});
