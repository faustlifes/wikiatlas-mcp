import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SERVER_VERSION } from "../src/client/config.js";

const DIST_INDEX = resolve("dist/index.js");
const EXPECTED_BANNER = `wikiatlas-mcp v${SERVER_VERSION} running on stdio`;

function startAndVerifyBanner(entryPath: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [entryPath], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`Timed out waiting for startup banner from ${entryPath}. stderr="${stderr}"`));
    }, 5_000);

    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      if (stderr.includes("wikiatlas-mcp v")) {
        clearTimeout(timer);
        child.kill("SIGTERM");
        resolvePromise(stderr);
      }
    });

    child.on("exit", (code) => {
      if (!stderr.includes("wikiatlas-mcp v")) {
        clearTimeout(timer);
        reject(new Error(`Process exited early with code ${code}. stderr="${stderr}"`));
      }
    });
  });
}

describe("CLI bin entrypoint", () => {
  it("starts cleanly when invoked directly, via symlink, and from a path with spaces", async () => {
    if (!existsSync(DIST_INDEX)) {
      throw new Error("dist/index.js not built — run `npm run build` before `npm test`.");
    }

    // 1. Direct invocation
    const directBanner = await startAndVerifyBanner(DIST_INDEX);
    expect(directBanner).toContain(EXPECTED_BANNER);

    const tmpRoot = mkdtempSync(join(tmpdir(), "wikiatlas test "));
    try {
      // 2. Symlink invocation (simulating node_modules/.bin/wikiatlas-mcp / npx)
      const linkPath = join(tmpRoot, "wikiatlas-mcp-link.js");
      symlinkSync(DIST_INDEX, linkPath);
      const symlinkBanner = await startAndVerifyBanner(linkPath);
      expect(symlinkBanner).toContain(EXPECTED_BANNER);

      // 3. Copied dist under a directory with spaces
      const spacedDir = join(tmpRoot, "dir with space");
      const spacedDist = join(spacedDir, "dist");
      cpSync(resolve("dist"), spacedDist, { recursive: true });
      cpSync(resolve("package.json"), join(spacedDir, "package.json"));
      const nodeModulesLink = join(spacedDir, "node_modules");
      symlinkSync(resolve("node_modules"), nodeModulesLink);
      const spacedBanner = await startAndVerifyBanner(join(spacedDist, "index.js"));
      expect(spacedBanner).toContain(EXPECTED_BANNER);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
