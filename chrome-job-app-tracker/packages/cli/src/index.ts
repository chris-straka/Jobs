import { existsSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  allResumes,
  buildResumes,
  loadLibrary,
  setProjectExcluded,
  writePrep,
  readPrep,
} from "@jat/core";
import { AppStatus } from "@jat/shared";
import { addCommand } from "./add.js";
import { extensionCommand } from "./extension-cmd.js";
import { installHostCommand } from "./install-host-cmd.js";
import { listCommand } from "./list-cmd.js";
import { statusCommand } from "./status-cmd.js";
import { shareCommand } from "./share-cmd.js";
import { serverCommand } from "./server-cmd.js";
import { probeCommand } from "./probe-cmd.js";
import { die } from "./prompt.js";
import pkg from "../package.json" with { type: "json" };

const COMMANDS = [
  "add",
  "build",
  "projects",
  "prep",
  "list",
  "status",
  "share",
  "server",
  "probe",
  "extension",
  "install-host",
] as const;

function sparse(root: string): string {
  const manual = existsSync(path.join(root, "chrome-job-app-tracker", "README.md"))
    ? path.join(root, "chrome-job-app-tracker", "README.md")
    : path.join(root, "README.md");
  return `
  add       Create a new job application
  build     compile resumes (default: all)
  projects  list projects or exclude one from future drafts
  prep      view or refresh a private interview guide
  list      tracker table + drift warnings
  status    move an application (csv + job.md)
  share     update the public progress page
  server    start the local capture server
  probe     verify the model wiring
  extension rebuild the extension in place
  install-host enable one-click server Start/Stop
  help      full flags and defaults

${path.join(root, "applications")}
${manual}
`;
}

function help(): string {
  return `ja v${(pkg as { version: string }).version} — one CLI for the Jobs repo

Usage: ja [--root DIR] <command> [args]   (default root: $REPO_ROOT, cwd, or the installed checkout)

  add [url] [-c company] [-R role] [-t swe|csa] [-a us|ca|uk] [-d file|-]
      scaffold applications/YYYY-MM-DD_company_role/ (missing flags are prompted)
  build [targets...]
      compile resumes, fail on >1 page or TODO bullets (default: all)
  projects [id exclude|include] [--json]
      list projects or leave one out of future drafts
  prep <folder> | --all
      refresh and show an interview guide or generate guides for all saved applications
  list [--status stage] [clipboard]
      tracker table with pdf state and csv/job.md drift warnings
  status <folder> <draft|applied|interviewing|offer|rejected|withdrawn>
      move csv + job.md together
  share
      update the public progress page
  server [--port N]
      start the local capture server, loopback only (default port: $PORT or 8765)
  probe
      verify the model wiring with a tiny completion
  extension [--out DIR] [--watch]
      rebuild the extension in place (--out copies it to DIR)
  install-host [--id ID] [--browser brave|chrome|chromium]
      install the native host for one-click server Start/Stop

Runs from any folder. ja <command> --help for detail.`;
}

/** The checkout install.sh compiled ja from; unset when run from source. */
declare const JA_CHECKOUT_ROOT: string | undefined;

function defaultRoot(): string {
  if (process.env.REPO_ROOT) return process.env.REPO_ROOT;
  const cwd = process.cwd();
  if (existsSync(path.join(cwd, "applications"))) return cwd;
  const baked = typeof JA_CHECKOUT_ROOT === "string" ? JA_CHECKOUT_ROOT : null;
  return baked && existsSync(baked) ? baked : cwd;
}

function rootFrom(argv: string[]): { root: string; rest: string[] } {
  const idx = argv.indexOf("--root");
  if (idx !== -1) {
    const root = argv[idx + 1];
    if (!root) die("--root needs a value");
    return { root: path.resolve(root), rest: [...argv.slice(0, idx), ...argv.slice(idx + 2)] };
  }
  return { root: defaultRoot(), rest: argv };
}

async function main(): Promise<void> {
  const { root, rest } = rootFrom(process.argv.slice(2));
  const [cmd, ...args] = rest;
  if (!cmd) {
    console.log(sparse(root));
    return;
  }
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    console.log(help());
    return;
  }
  switch (cmd) {
    case "projects": {
      const usage = "Usage: ja projects [id exclude|include] [--json]";
      const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: { json: { type: "boolean" }, help: { type: "boolean", short: "h" } },
      });
      if (values.help) {
        console.log(usage);
        return;
      }
      try {
        const [id, action] = positionals;
        if (positionals.length) {
          if (positionals.length !== 2 || !["include", "exclude"].includes(action)) die(usage);
          setProjectExcluded(root, id, action === "exclude");
        }
        const rows = loadLibrary(root)
          .filter((p) => !id || p.id === id)
          .map(({ id, name, excluded }) => ({ id, name, excluded }));
        console.log(
          values.json
            ? JSON.stringify(rows, null, 2)
            : rows
                .map((p) => p.id.padEnd(25) + p.name + (p.excluded ? " (excluded)" : ""))
                .join("\n"),
        );
      } catch (e) {
        die(String(e));
      }
      return;
    }
    case "prep": {
      const usage = "Usage: ja prep <folder> | --all";
      if (args.includes("--help") || args.includes("-h")) {
        console.log(usage);
        return;
      }
      if (args.length !== 1) die(usage);
      const all = args[0] === "--all";
      const folders = all
        ? allResumes(root).map((f) => path.dirname(f))
        : [path.relative(root, path.resolve(root, args[0]))];
      for (const folder of folders) {
        try {
          const target = writePrep(root, folder);
          if (all) console.log(target);
          else console.log(readPrep(root, folder));
        } catch (e) {
          console.error(folder, String(e));
          process.exitCode = 1;
        }
      }
      return;
    }
    case "add":
      await addCommand(root, args);
      return;
    case "build": {
      const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: { help: { type: "boolean", short: "h" } },
      });
      if (values.help) {
        console.log("Usage: ja build [resume.typ|folder]...\n\nNo args builds everything.");
        return;
      }
      const targets = positionals.length > 0 ? positionals : allResumes(root);
      if (targets.length === 0) {
        console.log("no applications yet — nothing to build");
        return;
      }
      const report = buildResumes(root, targets);
      for (const line of report.lines) console.log(line);
      if (!report.ok) process.exit(1);
      return;
    }
    case "list":
      await listCommand(root, args);
      return;
    case "status": {
      const [folder, status] = args;
      if (folder === "--help" || folder === "-h") {
        console.log(
          `Usage: ja status <folder> <stage>\n\nMoves one application to its next stage, updating applications.csv\nand the job.md header together so they cannot drift apart.\n\nstages: ${AppStatus.options.join(", ")}\n\nExample:\n  ja status applications/2026-09-02_acme_engineer applied`,
        );
        return;
      }
      if (!folder || !status) die("usage: ja status <folder> <status>");
      const parsed = AppStatus.safeParse(status);
      if (!parsed.success) die(`status must be one of: ${AppStatus.options.join(" ")}`);
      await statusCommand(root, folder, parsed.data);
      return;
    }
    case "share":
      await shareCommand(root, args);
      return;
    case "server": {
      const { values } = parseArgs({
        args,
        allowPositionals: false,
        options: { port: { type: "string" }, help: { type: "boolean", short: "h" } },
      });
      if (values.help) {
        console.log(
          "Usage: ja server [--port N]\n\nLoopback only. Default port is $PORT, or 8765 when unset.",
        );
        return;
      }
      await serverCommand(root, values.port ? Number(values.port) : undefined);
      return;
    }
    case "probe":
      await probeCommand(root);
      return;
    case "extension":
      await extensionCommand(root, args);
      return;
    case "install-host":
      await installHostCommand(root, args);
      return;
    default:
      die(`unknown command '${cmd}' (expected one of: ${COMMANDS.join(", ")})`);
  }
}

await main();
