import assert from "node:assert/strict";
import test from "node:test";
import { appendToastItem, createToastItem, MAX_TOASTS } from "../src/lib/toast.ts";

test("createToastItem trims blank messages and sets sensible default durations", () => {
  assert.equal(createToastItem("1", "info", "   "), null);

  const err = createToastItem("2", "error", "  Permission denied  ");
  assert.deepEqual(err, {
    id: "2",
    variant: "error",
    message: "Permission denied",
    durationMs: 5500,
  });

  const ok = createToastItem("3", "success", "Saved", 2000);
  assert.equal(ok?.durationMs, 2000);
});

test("appendToastItem deduplicates identical active messages and caps queue length", () => {
  let queue = [];
  for (let i = 0; i < MAX_TOASTS + 2; i += 1) {
    const item = createToastItem(String(i), "info", `Msg ${i}`);
    if (item) queue = appendToastItem(queue, item);
  }
  assert.equal(queue.length, MAX_TOASTS);
  assert.equal(queue[0].message, "Msg 2");

  const dup = createToastItem("dup", "info", "Msg 3");
  if (dup) queue = appendToastItem(queue, dup);
  assert.equal(queue.filter((item) => item.message === "Msg 3").length, 1);
  assert.equal(queue[queue.length - 1].id, "dup");
});
