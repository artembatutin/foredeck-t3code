// oxlint-disable effecttsgo/node-builtin-import -- A synchronous repository scan run by check:changed before any runtime starts.
// `node scripts/fd/deniedHosts.ts [files...]`: fails when shipped source names an upstream telemetry,
// account or cache host, or a shipped app depends on an upstream account or update package. With no
// files it scans every shipped file. When it fails, remove the path; do not allow-list it.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";

export const DENIED_HOSTS = [
  "ingest.t3.codes",
  "relay.t3.codes",
  "clerk.t3.codes",
  "app.t3.codes",
  "api.axiom.co",
  "u.expo.dev",
  "google.com/s2/favicons",
  "1.1.1.1/dns-query",
  "registry.npmjs.org/t3",
  "t3-task-cache.pinglabs.workers.dev",
];

const DENIED_DEPENDENCY = /^(?:expo-observe|@clerk\/.+|electron-updater)$/;
const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];

const SHIPPED_APP = /^apps\/(?:server|web|desktop|mobile|mobile-nitro)\//;
const SHIPPED_SOURCE =
  /^(?:apps\/(?:server|web|desktop|mobile|mobile-nitro)\/src|packages\/[^/]+\/src)\//;
const SHIPPED_MANIFEST = /^apps\/(?:server|web|desktop|mobile|mobile-nitro)\/package\.json$/;
const TEXT = /\.(?:[cm]?[jt]sx?|json|html|css|svg|plist|xml)$/;
const TEST_FILE = /\.(?:test|spec)(?:\.[^/.]+)?\.[cm]?[jt]sx?$|\.test-d\.ts$/;
const TEST_DIR = /\/(?:__tests__|__mocks__|__fixtures__|fixtures|testkit|test|tests)\//;

export function isShipped(file: string) {
  if (file === "apps/mobile/app.config.ts" || SHIPPED_MANIFEST.test(file)) return true;
  return (
    SHIPPED_SOURCE.test(file) && TEXT.test(file) && !TEST_FILE.test(file) && !TEST_DIR.test(file)
  );
}

/** `file:line: names <host>` for each denied host or dependency the file names. */
export function deniedIn(file: string, content: string): string[] {
  const lines = content.split("\n");
  const found: string[] = [];
  lines.forEach((line, index) => {
    // Regex sources escape dots (`app\.t3\.codes`); they still name the host.
    const text = line.replaceAll("\\", "").toLowerCase();
    for (const host of DENIED_HOSTS) {
      if (text.includes(host)) found.push(`${file}:${index + 1}: names ${host}`);
    }
  });
  if (SHIPPED_MANIFEST.test(file) && SHIPPED_APP.test(file)) {
    const manifest: Record<string, unknown> = JSON.parse(content);
    for (const field of DEPENDENCY_FIELDS) {
      const deps = manifest[field];
      if (typeof deps !== "object" || deps === null) continue;
      for (const name of Object.keys(deps).filter((dep) => DENIED_DEPENDENCY.test(dep))) {
        const line = lines.findIndex((text) => text.includes(`"${name}"`)) + 1;
        found.push(`${file}:${line}: depends on ${name}`);
      }
    }
  }
  return found;
}

export function findDenied(root: string, files: ReadonlyArray<string>): string[] {
  return files
    .filter(isShipped)
    .filter((file) => NodeFS.existsSync(NodePath.join(root, file)))
    .flatMap((file) => deniedIn(file, NodeFS.readFileSync(NodePath.join(root, file), "utf8")));
}

export function shippedFiles(root: string): string[] {
  return NodeChildProcess.execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "apps", "packages"],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter((file) => file && isShipped(file));
}

if (import.meta.main) {
  const root = NodeProcess.cwd();
  const args = NodeProcess.argv.slice(2);
  const found = findDenied(root, args.length > 0 ? args : shippedFiles(root));
  if (found.length > 0) {
    NodeProcess.stderr.write(
      [
        "Shipped code names an upstream telemetry, account or cache host or package:",
        ...found.map((entry) => `  ${entry}`),
        "Remove the path that sends data there; do not allow-list it.",
      ].join("\n") + "\n",
    );
    NodeProcess.exit(1);
  }
}
