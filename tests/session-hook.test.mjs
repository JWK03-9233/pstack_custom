// Claude Code's shipped SessionStart command, run for real: the mandate is
// injected unless the model sheet or PSTACK_SESSION_HOOK turns it off.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { agentSkills } from "../tools/generate.mjs";

const pluginRoot = fileURLToPath(new URL("../plugins/pstack/", import.meta.url));
const mandate = readFileSync(join(pluginRoot, "hooks/session-start-context.md"), "utf8");
const { roles: modelRoles } = JSON.parse(readFileSync(join(pluginRoot, "models.json"), "utf8"));
// Claude Code loads hooks/hooks.json by convention.
const sessionStart = JSON.parse(readFileSync(join(pluginRoot, "hooks/hooks.json"), "utf8")).hooks.SessionStart[0];
const { command } = sessionStart.hooks[0];

const UNREADABLE = Symbol("unreadable sheet");
const NO_READ_PERMISSION = Symbol("sheet without read permission");

// chmod cannot deny a read on Windows, or to root.
const chmodDeniesReads = process.platform !== "win32" && process.getuid?.() !== 0;

// The off-switch grammar. The sheet is UTF-8, or UTF-16 LE when it starts with
// that byte-order mark, which is what Windows PowerShell 5.1's `>` writes. A
// leading byte-order mark is dropped, lines end at LF, and one CR before the LF
// is dropped; any other CR is part of the line, and so is a NUL. Only a line
// that is then exactly `session hook: off` turns the hook off. A sheet that
// cannot be read as a file, or that starts with the UTF-16 LE byte-order mark
// but is not valid UTF-16 LE, leaves the hook on, as a missing sheet does.
const sheetCases = [
  { name: "no session hook line", sheet: "bug-fix: configured-model\n", off: false },
  { name: "on", sheet: "bug-fix: configured-model\nsession hook: on\n", off: false },
  { name: "off", sheet: "bug-fix: configured-model\nsession hook: off\n", off: true },
  { name: "off without a trailing newline", sheet: "session hook: off", off: true },
  { name: "off with CRLF endings", sheet: "bug-fix: configured-model\r\nsession hook: off\r\n", off: true },
  { name: "off after a byte-order mark", sheet: "\ufeffsession hook: off\n", off: true },
  { name: "off in UTF-16 LE after a byte-order mark", sheet: Buffer.from("\ufeffsession hook: off\r\n", "utf16le"), off: true },
  { name: "off in UTF-16 LE with an odd byte count", sheet: Buffer.concat([Buffer.from("\ufeffsession hook: off\n", "utf16le"), Buffer.from([0x0a])]), off: false },
  { name: "off in UTF-16 LE after an unpaired surrogate", sheet: Buffer.from("\ufeff\ud800\nsession hook: off\n", "utf16le"), off: false },
  { name: "off in UTF-16 LE after two byte-order marks", sheet: Buffer.from("\ufeff\ufeffsession hook: off\n", "utf16le"), off: false },
  { name: "off in UTF-16 LE without a byte-order mark", sheet: Buffer.from("session hook: off\n", "utf16le"), off: false },
  { name: "a NUL inside off", sheet: "session hook: o\u0000ff\n", off: false },
  { name: "off after a line holding a NUL", sheet: "bug-fix: m\u0000\nsession hook: off\n", off: true },
  { name: "off after a byte that is not UTF-8", sheet: Buffer.concat([Buffer.from("note: caf"), Buffer.from([0xe9]), Buffer.from("\nsession hook: off\n")]), off: true },
  { name: "a CR before the LF and another after off", sheet: "session hook: off\r\r\n", off: false },
  { name: "a CR at EOF without a newline", sheet: "session hook: off\r", off: false },
  { name: "a NUL before the LF after off", sheet: "session hook: off\u0000\n", off: false },
  { name: "a \\x02 byte before the LF after off", sheet: "session hook: off\u0002\n", off: false },
  { name: "a \\x03 byte before the LF after off", sheet: "session hook: off\u0003\n", off: false },
  { name: "lone CRs around off", sheet: "a\rsession hook: off\r", off: false },
  { name: "a CR inside off", sheet: "session hook: o\rff\n", off: false },
  { name: "capitalised key", sheet: "Session hook: off\n", off: false },
  { name: "uppercase value", sheet: "session hook: OFF\n", off: false },
  { name: "leading space", sheet: " session hook: off\n", off: false },
  { name: "trailing space", sheet: "session hook: off \n", off: false },
  { name: "longer value", sheet: "session hook: offline\n", off: false },
  { name: "two byte-order marks before off", sheet: "\ufeff\ufeffsession hook: off\n", off: false },
  { name: "a zero-width space before off", sheet: "\u200bsession hook: off\n", off: false },
  { name: "a directory in place of the file", sheet: UNREADABLE, off: false },
  ...(chmodDeniesReads ? [{ name: "no read permission on the file", sheet: NO_READ_PERMISSION, off: false }] : []),
];

// PSTACK_SESSION_HOOK values as [label, value, turns the hook off]. Only the
// exact bytes `off` count.
const sessionHookValues = [
  ['"off"', "off", true],
  ['"on"', "on", false],
  ['"OFF"', "OFF", false],
  ["empty", "", false],
  ['"off" with a trailing zero-width space', "off" + String.fromCharCode(0x200b), false],
  ['"off" after a soft hyphen', String.fromCharCode(0xad) + "off", false],
];

// Write a case's sheet at path; UNREADABLE puts a directory there instead, and
// NO_READ_PERMISSION an off sheet that only a reader ignoring permissions could see.
function writeSheet(path, sheet) {
  if (sheet === UNREADABLE) mkdirSync(path);
  else if (sheet === NO_READ_PERMISSION) {
    writeFileSync(path, "session hook: off\n");
    chmodSync(path, 0o000);
  } else writeFileSync(path, sheet);
}

// CLAUDE_CONFIG_DIR is only present when the user has relocated Claude Code's
// directory. PLUGIN_ROOT is a generic name any shell profile may export, so it
// must not move the sheet.
const environments = {
  "the default config directory": { sheetDir: ".claude", env: () => ({}) },
  CLAUDE_CONFIG_DIR: { sheetDir: "claude-config", env: (sheetRoot) => ({ CLAUDE_CONFIG_DIR: sheetRoot }) },
  "PLUGIN_ROOT exported": { sheetDir: ".claude", env: () => ({ PLUGIN_ROOT: pluginRoot }) },
};

const spawnHook = (env, cwd) => {
  const r = spawnSync("sh", ["-c", command], { cwd, env: { PATH: process.env.PATH, CLAUDE_PLUGIN_ROOT: pluginRoot, ...env }, encoding: "utf8" });
  return { status: r.status, out: r.stdout, err: r.stderr };
};

function withTemp(body) {
  const dir = mkdtempSync(join(tmpdir(), "pstack-hook-"));
  try {
    return body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Run the hook under a fresh HOME that holds `sheet`, or no sheet for null.
const runHook = (sheet, extraEnv = {}, { sheetDir, env } = environments["the default config directory"]) =>
  withTemp((home) => {
    const sheetRoot = join(home, sheetDir);
    if (sheet !== null) {
      mkdirSync(sheetRoot, { recursive: true });
      writeSheet(join(sheetRoot, "pstack-models.md"), sheet);
    }
    return spawnHook({ HOME: home, ...env(sheetRoot), ...extraEnv });
  });

const injects = (out) => ({ status: 0, out, err: "" });

describe("SessionStart hook", () => {
  // `resume`, `clear`, and `compact` keep the mandate present after the session's context is rebuilt.
  test("declares every session source and a status message", () => {
    expect(sessionStart.matcher).toBe("startup|resume|clear|compact");
    expect(sessionStart.hooks[0].statusMessage).toBe("Loading pstack routing");
  });

  test("the mandate names only skills that exist", () => {
    const named = [...mandate.matchAll(/(?:pstack:|`\/)([a-z0-9-]+)/g)].map((m) => m[1]);
    const skills = new Set(agentSkills(join(pluginRoot, "skills")).map(({ name }) => name));
    expect(named).toContain("poteto-mode");
    expect(named.filter((name) => !skills.has(name))).toEqual([]);
  });

  for (const [label, environment] of Object.entries(environments)) {
    describe(`with ${label}`, () => {
      test("injects the mandate when no sheet exists", () => {
        expect(runHook(null, {}, environment)).toEqual(injects(mandate));
      });

      for (const { name, sheet, off } of sheetCases) {
        test(`${off ? "leaves out the mandate" : "injects the mandate"} when the sheet has ${name}`, () => {
          expect(runHook(sheet, {}, environment)).toEqual(injects(off ? "" : mandate));
        });
      }

      // A cloud session starts with an empty home, so no user sheet survives it.
      for (const [valueLabel, value, off] of sessionHookValues) {
        test(`${off ? "injects nothing" : "injects the mandate"} when PSTACK_SESSION_HOOK is ${valueLabel} and no sheet exists`, () => {
          expect(runHook(null, { PSTACK_SESSION_HOOK: value }, environment)).toEqual(injects(off ? "" : mandate));
        });
      }

      for (const [value, sheet] of [["off", "session hook: on\n"], ["on", "session hook: off\n"]]) {
        test(`injects nothing when PSTACK_SESSION_HOOK is "${value}" and the sheet has "${sheet.trim()}"`, () => {
          expect(runHook(sheet, { PSTACK_SESSION_HOOK: value }, environment)).toEqual(injects(""));
        });
      }
    });
  }

  // The user's CLAUDE.md loads the role lines, so the hook takes nothing but the switch from the sheet.
  test("a sheet naming every role injects the mandate alone with the hook on, and nothing with it off", () => {
    const sheet = modelRoles.map(({ role }) => `${role}: opus\n`).join("");
    expect(runHook(`${sheet}session hook: on\n`)).toEqual(injects(mandate));
    expect(runHook(`${sheet}session hook: off\n`)).toEqual(injects(""));
  });

  test("a project's own sheet replaces the user's sheet", () =>
    withTemp((home) => {
      const project = join(home, "project");
      const sheet = (dir, text) => {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "pstack-models.md"), text);
      };
      const run = (projectDir) => spawnHook({ HOME: home, CLAUDE_PROJECT_DIR: projectDir }).out;
      mkdirSync(project);
      sheet(join(home, ".claude"), "session hook: off\n");
      expect(run(project)).toBe("");
      sheet(join(project, ".claude"), "session hook: on\n");
      expect(run(project)).toBe(mandate);
      expect(run(undefined)).toBe("");
      sheet(join(project, ".claude"), "session hook: off\n");
      rmSync(join(home, ".claude"), { recursive: true });
      expect(run(project)).toBe("");
    }));

  // Claude Code sets CLAUDE_PROJECT_DIR to the directory it starts in, which
  // can be below the repository root that holds the committed sheet.
  test("a session started in a subdirectory reads the repository's sheet", () =>
    withTemp((home) => {
      const repo = join(home, "repo");
      mkdirSync(join(repo, ".claude"), { recursive: true });
      mkdirSync(join(repo, "sub", "deep"), { recursive: true });
      writeFileSync(join(repo, ".claude", "pstack-models.md"), "session hook: off\n");
      expect(spawnSync("git", ["init", repo]).status).toBe(0);
      expect(spawnHook({ HOME: home, CLAUDE_PROJECT_DIR: join(repo, "sub", "deep") })).toEqual(injects(""));
    }));

  test("runs the plugin's own reader and mandate from an install path with spaces, started in another directory", () =>
    withTemp((tmp) => {
      const root = join(tmp, "plugin cache", "pstack 0.9");
      const home = join(tmp, "home");
      for (const sub of ["hooks", "skills/setup-pstack/scripts"]) cpSync(join(pluginRoot, sub), join(root, sub), { recursive: true });
      writeFileSync(join(root, "hooks/session-start-context.md"), "mandate from the copy\n");
      mkdirSync(join(home, ".claude"), { recursive: true });
      writeFileSync(join(home, ".claude", "pstack-models.md"), "session hook: on\n");
      const run = () => spawnHook({ HOME: home, CLAUDE_PLUGIN_ROOT: root }, home);
      expect(run()).toEqual(injects("mandate from the copy\n"));
      // A reader that turns the hook off proves the hook ran the copy's reader.
      writeFileSync(join(root, "skills/setup-pstack/scripts/read-sheet.sh"), "#!/bin/sh\necho 'session hook: off'\n");
      expect(run()).toEqual(injects(""));
    }));
});
