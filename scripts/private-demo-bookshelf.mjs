import { spawn } from "node:child_process";
import { createRequire } from "node:module";

// This launcher is for one person's local computer, not a shared host or tunnel.
const require = createRequire(import.meta.url);
const next = require.resolve("next/dist/bin/next");
const port = process.env.AMUHON_PRIVATE_DEMO_PORT ?? "3000";
if (!/^\d{4,5}$/.test(port) || Number(port) > 65535) {
  console.error("非公開本棚のポート設定が不正です。");
  process.exit(1);
}
const child = spawn(process.execPath, [next, "dev", "--hostname", "127.0.0.1", "--port", port], {
  stdio: "inherit",
  env: { ...process.env, AMUHON_PRIVATE_DEMO: "1", STRIPE_MODE: "test" },
});
child.on("error", () => { console.error("非公開本棚を起動できませんでした。"); process.exitCode = 1; });
child.on("exit", (code) => { process.exitCode = code ?? 1; });
