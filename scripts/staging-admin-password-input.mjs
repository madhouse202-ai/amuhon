/** Read one terminal line without switching between readline and raw stdin modes. */
export function readTerminalLine({ input, output, prompt, echo = false }) {
  if (!input?.isTTY || !output?.isTTY || typeof input.setRawMode !== "function") {
    return Promise.reject(new Error("interactive_terminal_required"));
  }

  return new Promise((resolve, reject) => {
    const characters = [];
    const wasRaw = Boolean(input.isRaw);
    let settled = false;

    const cleanup = (error) => {
      if (settled) return;
      settled = true;
      input.off("data", onData);
      input.off("end", onEnd);
      input.off("close", onClose);
      input.off("error", onError);
      try {
        input.setRawMode(wasRaw);
      } catch {
        // The stream may already be closed; still settle the pending prompt.
      }
      try {
        input.pause();
      } catch {
        // The stream may already be closed; still settle the pending prompt.
      }
      output.write("\r\n");

      if (error) {
        characters.fill("");
        characters.length = 0;
        reject(error);
        return;
      }

      const value = characters.join("");
      characters.fill("");
      characters.length = 0;
      resolve(value);
    };

    const onData = (chunk) => {
      for (const character of String(chunk)) {
        if (character === "\u0003") return cleanup(new Error("cancelled"));
        if (character === "\r" || character === "\n") return cleanup(null);
        if (character === "\u007f" || character === "\b") {
          if (characters.length > 0) {
            characters.pop();
            if (echo) output.write("\b \b");
          }
          continue;
        }
        if (character === "\u0015") {
          if (echo && characters.length > 0) output.write("\b \b".repeat(characters.length));
          characters.fill("");
          characters.length = 0;
          continue;
        }
        if (character >= " ") {
          characters.push(character);
          if (echo) output.write(character);
        }
      }
    };
    const onEnd = () => cleanup(new Error("input_ended"));
    const onClose = () => cleanup(new Error("input_closed"));
    const onError = () => cleanup(new Error("input_error"));

    try {
      input.setEncoding("utf8");
      input.setRawMode(true);
      output.write(prompt);
      input.on("data", onData);
      input.once("end", onEnd);
      input.once("close", onClose);
      input.once("error", onError);
      // Attach listeners before resume so input is not lost between prompts.
      input.resume();
    } catch (error) {
      cleanup(error);
    }
  });
}
