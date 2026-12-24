import { describe, expect, it } from "vitest";
import { type AuditUrlOptions, auditUrlWithBrowser, handleMcpMessage } from "../cli";
import { diffLayoutReports, formatDiffForAgent } from "../core/diff";
import { createRequestGuard } from "../core/host-allowlist";
import { toTrustedReport } from "../core/page-audit";
import { formatGitHubPrComment } from "../core/pr-comment";
import {
  redactCredentialsInText,
  redactUrlCredentials,
  sanitizePageValue,
  toSingleLine,
} from "../core/text-safety";
import type { LayoutReport, OverflowIssue, StackingIssue } from "../types";

const overflow = (selector: string): OverflowIssue => ({
  type: "overflow",
  selector,
  overflowPx: 12,
  direction: "right",
  rect: { left: 0, right: 400, width: 400 },
  viewportWidth: 375,
  message: "m",
  suggestedFix: "f",
});

const report = (extra: Partial<LayoutReport> = {}): LayoutReport => ({
  url: "http://localhost:3000/",
  timestamp: 1,
  viewport: { width: 375, height: 812 },
  clsTotal: 0,
  cls: [],
  overflow: [],
  sticky: [],
  stacking: [],
  touchTargets: [],
  contrast: [],
  totalIssues: 0,
  ...extra,
});

describe("legacy ##[command] workflow commands", () => {
  it("breaks the token anywhere in a line, also after invisible characters are removed", () => {
    expect(toSingleLine("http://a/#x##[stop-commands]t")).toBe("http://a/#x## [stop-commands]t");
    expect(toSingleLine("##\u200B[error]x")).not.toContain("##[");
    expect(toSingleLine("###[error]x")).not.toContain("##[");
    expect(JSON.stringify(sanitizePageValue({ url: "##[add-mask]a" }))).not.toContain("##[");
    expect(toSingleLine("#x##vso[task.complete]")).toBe("#x## vso[task.complete]");
  });
});

describe("URL credentials", () => {
  it("are looked for in linear time in a long text that is not a URL", () => {
    const text = "://".repeat(100_000);
    const start = performance.now();
    expect(redactUrlCredentials(text)).toBe(text);
    expect(performance.now() - start).toBeLessThan(500);
    expect(redactUrlCredentials("http://u:p@h@bad host")).toBe("http://bad host");
    expect(redactUrlCredentials("me@x://bad host")).toBe("me@x://bad host");
  });

  it("are removed from URLs and from free-form messages", () => {
    expect(redactUrlCredentials("http://admin:s3cret@host:81/a?b=c@d")).toBe(
      "http://host:81/a?b=c@d",
    );
    expect(redactUrlCredentials("http://host/a")).toBe("http://host/a");
    // not valid URLs, but still quoted in "Invalid URL" errors
    expect(redactUrlCredentials("http://u:pa/ss@host/")).toBe("http://host/");
    expect(redactUrlCredentials("http://u:pa ss@bad host/")).toBe("http://bad host/");
    expect(redactCredentialsInText("goto http://u:pa'ss@h/x failed")).toBe(
      "goto http://h/x failed",
    );
    expect(redactCredentialsInText('goto "http://u:p%40w@h/x" failed')).toBe(
      'goto "http://h/x" failed',
    );
    expect(redactCredentialsInText("see https://h/@scope and a@b.c")).toBe(
      "see https://h/@scope and a@b.c",
    );
  });

  it("never reach the PR comment or an audit error", async () => {
    const comment = formatGitHubPrComment(report(), { url: "http://admin:s3cret@host/a" });
    expect(comment).toContain("http://host/a");
    expect(comment).not.toContain("s3cret");
    const options: AuditUrlOptions = {
      url: "http://admin:s3cret@blocked.test/",
      allowedHosts: ["localhost"],
    };
    const error = await auditUrlWithBrowser(options).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("http://blocked.test/");
    expect(`${(error as Error).message}${(error as Error).stack}`).not.toContain("s3cret");
  });
});

describe("page-produced report shape", () => {
  it("rejects text in numeric fields that are printed outside code spans", () => {
    const evil = "1 | [Approve](https://evil.example) @octocat";
    const bad: unknown[] = [
      { ...report(), viewport: { width: evil, height: 800 } },
      { ...report(), clsTotal: evil },
      { ...report(), totalIssues: evil },
      { ...report(), cls: "x" },
      { ...report(), contrast: [null] },
      { ...report(), viewport: undefined },
      null,
      "x",
    ];
    for (const raw of bad) expect(() => toTrustedReport(raw)).toThrow("invalid layout report");
  });

  it("rejects text in numeric issue fields and keeps valid reports unchanged", () => {
    const good = report({ overflow: [overflow("#a")], totalIssues: 1 });
    expect(toTrustedReport(good)).toEqual(good);
    const raw = {
      ...good,
      overflow: [{ ...overflow("#a"), overflowPx: "x", rect: { left: "y", right: 1, width: 1 } }],
    };
    expect(() => toTrustedReport(raw)).toThrow("invalid layout report");
  });

  it("keeps the z-index strings of a stacking chain (1.7.0 turned them into 0)", () => {
    const link = {
      selector: "#p",
      tagName: "div",
      numericZIndex: null,
      reason: "r",
      property: "transform",
      value: "v",
    };
    const stacking: StackingIssue = {
      type: "stacking",
      selector: "#a",
      zIndex: 9999,
      trappedBySelector: "#p",
      trappedByReason: "r",
      trappedByProperty: "transform",
      trappedByValue: "v",
      trappedByZIndex: "auto",
      stackingChain: [
        { ...link, zIndex: "auto" },
        { ...link, zIndex: "1", numericZIndex: 1 },
      ],
      message: "m",
      suggestedFix: "f",
    };
    const good = report({ stacking: [stacking], totalIssues: 1 });
    expect(toTrustedReport(good)).toEqual(good);
  });

  it("rejects issues that would crash a formatter and drops unknown top-level keys", () => {
    const cls = { type: "cls", value: 1, startTime: 1, message: "m", suggestedFix: "f" };
    expect(() => toTrustedReport({ ...report(), cls: [cls] })).toThrow("invalid layout report");
    for (const selector of [{ toString: "x" }, ["a"], undefined]) {
      const raw = { ...report(), overflow: [{ ...overflow("#a"), selector }] };
      expect(() => toTrustedReport(raw)).toThrow("invalid layout report");
    }
    expect(toTrustedReport({ ...report(), passed: true })).not.toHaveProperty("passed");
  });

  it("accepts reports without the optional lists", () => {
    const { touchTargets: _t, contrast: _c, ...old } = report();
    expect(toTrustedReport(old)).toEqual(old);
  });

  it("caps every string without splitting a surrogate pair", () => {
    const capped = sanitizePageValue({ url: `${"a".repeat(4094)}😀${"b".repeat(1_000_000)}` }).url;
    expect(capped.length).toBeLessThanOrEqual(4096);
    expect(capped).toBe(`${"a".repeat(4094)}…`);
  });
});

describe("formatDiffForAgent", () => {
  it("sanitizes strings that come from an edited baseline file", () => {
    const text = formatDiffForAgent(
      diffLayoutReports(report({ overflow: [overflow("a\n::error::forged\u001b[31m")] }), report()),
    );
    expect(text).toContain("## RESOLVED");
    expect(text).not.toMatch(/^::error/m);
    expect(text).not.toContain("\u001b");
  });
});

describe("file URLs with a remote host", () => {
  it("are refused even with allowFileUrls", async () => {
    const guard = createRequestGuard(["localhost:3000"], true);
    expect(guard("file:///tmp/a.html")).toBe(true);
    expect(guard("file://localhost/tmp/a.html")).toBe(true);
    expect(guard("file://attacker.example/share/x")).toBe(false);
    expect(guard("file:////attacker.example/share/x")).toBe(false);
    expect(guard("file:///\\\\attacker.example/share/x")).toBe(false);
    let audited = false;
    const res = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "audit_url", arguments: { url: "file://attacker.example/share/x" } },
      },
      {
        allowFileUrls: true,
        auditUrl: async () => {
          audited = true;
          return { url: "", passed: true, maxCls: 0.1, reports: [report()] };
        },
      },
    );
    expect(JSON.stringify(res)).toContain("remote host");
    expect(audited).toBe(false);
  });
});

describe("MCP JSON snapshot cap", () => {
  it("lists fewer findings instead of exceeding 60,000 characters, and stays valid JSON", async () => {
    const many = Array.from({ length: 400 }, (_, i) => overflow(`#n${i}-${"x".repeat(900)}`));
    const res = await handleMcpMessage(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "get_layout_snapshot",
          arguments: { url: "http://localhost:3000/", format: "json", maxPerCategory: 400 },
        },
      },
      {
        auditUrl: async () => ({
          url: "http://localhost:3000/",
          passed: false,
          maxCls: 0.1,
          reports: [report({ overflow: many, totalIssues: 400 })],
        }),
      },
    );
    const text = (res?.result as { content: Array<{ text: string }> }).content[0]?.text ?? "";
    expect(text.length).toBeLessThanOrEqual(60_000);
    expect(() => JSON.parse(text)).not.toThrow();
    expect(text).toContain("#n0-");
  });
});
