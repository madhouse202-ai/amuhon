import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { readTerminalLine } from "../scripts/staging-admin-password-input.mjs";

class SyntheticTerminal extends EventEmitter {
  constructor(chunks) {
    super();
    this.chunks = [...chunks];
    this.isTTY = true;
    this.isRaw = false;
    this.rawModeChanges = [];
    this.pauseCalls = 0;
  }

  setEncoding() {}

  setRawMode(enabled) {
    this.isRaw = enabled;
    this.rawModeChanges.push(enabled);
  }

  resume() {
    const chunk = this.chunks.shift();
    queueMicrotask(() => {
      if (chunk === undefined) this.emit("end");
      else this.emit("data", chunk);
    });
    return this;
  }

  pause() {
    this.pauseCalls += 1;
    return this;
  }
}

class SyntheticOutput {
  constructor() {
    this.isTTY = true;
    this.value = "";
  }

  write(chunk) {
    this.value += chunk;
    return true;
  }
}

test("confirmation then two hidden password entries complete using one raw-input lifecycle", async () => {
  const terminal = new SyntheticTerminal([
    "RESET-STAGING-ADMIN-PASSWORD\r",
    "Synthetic-only-Password-123\r",
    "Synthetic-only-Password-123\r",
  ]);
  const output = new SyntheticOutput();

  const confirmation = await readTerminalLine({
    input: terminal,
    output,
    prompt: "confirm: ",
    echo: true,
  });
  const password1 = await readTerminalLine({ input: terminal, output, prompt: "password: " });
  const password2 = await readTerminalLine({ input: terminal, output, prompt: "repeat: " });

  assert.equal(confirmation, "RESET-STAGING-ADMIN-PASSWORD");
  assert.equal(password1, password2);
  assert.equal(password1, "Synthetic-only-Password-123");
  assert.ok(output.value.includes(confirmation));
  assert.ok(!output.value.includes(password1));
  assert.deepEqual(terminal.rawModeChanges, [true, false, true, false, true, false]);
  assert.equal(terminal.isRaw, false);
  assert.equal(terminal.pauseCalls, 3);
});

test("closed input rejects promptly and restores terminal mode", async () => {
  const terminal = new SyntheticTerminal([]);
  const output = new SyntheticOutput();

  await assert.rejects(
    readTerminalLine({ input: terminal, output, prompt: "password: " }),
    /input_ended/u,
  );
  assert.equal(terminal.isRaw, false);
  assert.deepEqual(terminal.rawModeChanges, [true, false]);
});
