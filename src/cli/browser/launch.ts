import type { ChildProcess } from "node:child_process";
import type { Readable } from "node:stream";

/** Whether `LAYOUT_SCAN_SANDBOX=1` (or `true`/`yes`) asks to keep Chrome's sandbox on Linux. */
export function isSandboxRequested(env: Record<string, string | undefined> = process.env): boolean {
  return /^(1|true|yes)$/i.test(env.LAYOUT_SCAN_SANDBOX ?? "");
}

/**
 * Command line of the CDP-fallback browser. On Linux `--no-sandbox` is added (the sandbox often
 * cannot start in containers/CI) unless `LAYOUT_SCAN_SANDBOX=1` opts in to keeping it.
 * @internal
 */
export function buildCdpLaunchArgs(
  userDataDir: string,
  extraArgs: readonly string[],
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
): string[] {
  return [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-default-apps",
    "--disable-sync",
    "--mute-audio",
    "--disable-gpu",
    ...(platform === "linux" && !isSandboxRequested(env) ? ["--no-sandbox"] : []),
    ...extraArgs,
    "about:blank",
  ];
}

/** Waits (up to 30 s: a busy CI machine starts Chrome slowly) for the DevTools port a freshly spawned Chrome prints on stderr. */
export function waitForDevToolsPort(
  child: ChildProcess,
  stderr: Readable,
  browserBin: string,
): Promise<number> {
  const sandboxRequested = process.platform === "linux" && isSandboxRequested();
  return new Promise<number>((resolve, reject) => {
    let stderrBuf = "";
    let settled = false;

    const detach = () => {
      clearTimeout(timer);
      stderr.off("data", onData);
      child.off("error", onError);
      child.off("exit", onExit);
    };

    const onData = (chunk: Buffer) => {
      if (settled) return;
      stderrBuf += chunk.toString("utf8");
      if (stderrBuf.length > 65_536) {
        stderrBuf = stderrBuf.slice(-65_536);
      }
      const match = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (match?.[1]) {
        settled = true;
        detach();
        resolve(Number.parseInt(match[1], 10));
      }
    };

    const onError = (err: Error) => {
      if (settled) return;
      settled = true;
      detach();
      reject(err);
    };

    const onExit = (code: number | null) => {
      if (settled) return;
      settled = true;
      detach();
      reject(
        new Error(
          `Headless browser exited early (code ${String(code)}). ${stderrBuf.trim()}${
            sandboxRequested
              ? " LAYOUT_SCAN_SANDBOX=1 is set, so Chrome was started with its sandbox: if it cannot start one here (unprivileged user namespaces disabled, e.g. by AppArmor, or no SUID chrome-sandbox helper), enable it on the host or unset LAYOUT_SCAN_SANDBOX to run without the sandbox."
              : ""
          }`,
        ),
      );
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      detach();
      reject(new Error(`Timed out waiting for headless browser (${browserBin}) DevTools port.`));
    }, 30_000);

    stderr.on("data", onData);
    child.once("error", onError);
    child.once("exit", onExit);
  });
}
