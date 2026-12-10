import assert from "node:assert/strict";
import test from "node:test";
import {
  formatBytes,
  parseMaintenanceRequest,
} from "../../desktop-ui/src/features/storage/chat.ts";
test("maintenance chat routes storage and overnight schedule without external calls", () => {
  assert.deepEqual(parseMaintenanceRequest("앱 저장 공간 용량 확인해 줘"), { kind: "storage" });
  assert.deepEqual(parseMaintenanceRequest("매일 23시부터 다음 날 7시까지 깨워 둬"), {
    kind: "sleep",
    window: { start: 1380, end: 420 },
  });
  assert.deepEqual(parseMaintenanceRequest("Keep Mac awake from 22:30 to 06:45"), {
    kind: "sleep",
    window: { start: 1350, end: 405 },
  });
  assert.deepEqual(parseMaintenanceRequest("매일 25시부터 7시까지 깨워줘"), { kind: "sleep" });
  assert.equal(parseMaintenanceRequest("change my project from 3 to 5"), null);
  assert.equal(formatBytes(2_400_000_000), "2.4 GB");
});
