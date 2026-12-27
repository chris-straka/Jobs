import { pushShare } from "@jat/core";
import { die } from "./prompt.js";

export function shareHelp(): string {
  return `Usage: ja share

Updates the public progress page from the tracker and prints its address.
'ja add', 'ja status', and the browser extension already do this on every
change; run it by hand after editing applications.csv or if an update failed.

Company, role, region, stage, and dates are sent, plus the resume each
application went out with, without its header (name, location, contact).`;
}

export async function shareCommand(root: string, args: string[]): Promise<void> {
  const [arg] = args;
  if (arg === "--help" || arg === "-h") {
    console.log(shareHelp());
    return;
  }
  if (arg !== undefined) die(`unknown option '${arg}' (usage: ja share)`);
  try {
    const result = await pushShare(root);
    if (result.state === "off") {
      die("progress page not set up — run chrome-job-app-tracker/packages/share/deploy.sh");
    }
    console.log(`${result.url} updated (${result.apps} applications)`);
  } catch (err) {
    die(`progress page not updated: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** After a tracker change. The change itself already succeeded, so only warn. */
export async function shareAfterChange(root: string): Promise<void> {
  try {
    const result = await pushShare(root);
    if (result.state === "sent") console.log("progress page updated");
  } catch (err) {
    console.error(
      `progress page not updated (${err instanceof Error ? err.message : String(err)}) — retry with: ja share`,
    );
  }
}
