import { readFile } from "node:fs/promises";
import { createConnection } from "node:net";
const grant = JSON.parse(await readFile(process.argv[2], "utf8"));
let input = "";
for await (const part of process.stdin) {
  input += part;
  if (input.length > 65536) throw new Error("Simulator request is too long");
}
const socket = createConnection(grant.socket);
socket.setTimeout(15000, () => socket.destroy(new Error("Simulator is unavailable")));
socket.on("connect", () =>
  socket.write(`${JSON.stringify({ key: grant.key, request: JSON.parse(input) })}\n`),
);
socket.on("data", (part) => process.stdout.write(part));
socket.on("error", (e) => {
  process.stderr.write(`${e.message}\n`);
  process.exitCode = 1;
});
