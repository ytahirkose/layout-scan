import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (file: string): string => fs.readFileSync(path.join(root, file), "utf8");

describe("Dockerfile", () => {
  it("installs the build tools and copies every local file the build config imports", () => {
    const dockerfile = read("Dockerfile");
    expect(dockerfile).toMatch(/npm ci --include=dev/);
    const copied = [...dockerfile.matchAll(/^COPY (.+) \S+$/gm)].flatMap((m) =>
      (m[1] ?? "").split(/\s+/),
    );
    const imports = [...read("tsdown.config.ts").matchAll(/from "\.\/([^"]+)"/g)].map((m) => m[1]);
    expect(imports.length).toBeGreaterThan(0);
    for (const file of imports) {
      expect(
        copied.some((entry) => file === entry || file?.startsWith(`${entry}/`)),
        file,
      ).toBe(true);
    }
  });
});
