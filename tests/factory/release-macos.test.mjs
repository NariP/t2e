import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  buildReleasePlan,
  parseReleaseArgs,
  releaseUrls,
  resolveReleaseNotes,
  verifyManifestVersions,
} from "../../scripts/release-macos.mjs";

const repo = "example/t2e";
const version = "0.1.0-beta.1";
const arch = "darwin-aarch64";
const cli = "scripts/release-macos.mjs";
const run = (args, env, cwd) =>
  spawnSync(
    process.execPath,
    ["--import", resolve("tests/fixtures/network-guard.mjs"), resolve(cli), ...args],
    {
      cwd,
      env: { PATH: "", ...env },
      encoding: "utf8",
    },
  );

test("release flags accept pnpm's separator, environment defaults and explicit overrides", () => {
  const defaults = parseReleaseArgs([], { GITHUB_REPOSITORY: repo });
  assert.equal(defaults.repo, repo);
  assert.equal(defaults.arch, process.arch === "arm64" ? arch : "darwin-x86_64");
  assert.equal(defaults.notaryProfile, "t2e-notary");
  assert.equal(defaults.skipNotary, false);
  assert.equal(defaults.dryRun, false);
  const args = parseReleaseArgs(
    [
      "--",
      "--repo",
      repo,
      "--version",
      version,
      "--arch",
      "darwin-universal",
      "--notes",
      "Details",
      "--updater-key",
      "fixture.key",
      "--notary-profile",
      "local",
      "--skip-notary",
      "--dry-run",
    ],
    { GITHUB_REPOSITORY: "other/project" },
  );
  assert.equal(args.repo, repo);
  assert.equal(args.version, version);
  assert.equal(args.notes, "Details");
  assert.equal(args.arch, "darwin-universal");
  assert.equal(args.updaterKeyPath, "fixture.key");
  assert.equal(args.notaryProfile, "local");
  assert.ok(args.skipNotary && args.dryRun);
  const env = parseReleaseArgs(["--repo", repo], {
    APPLE_NOTARY_PROFILE: "profile",
    TAURI_UPDATER_KEY_PATH: "file",
  });
  assert.equal(env.notaryProfile, "profile");
  assert.equal(env.updaterKeyPath, "file");
});

test("invalid input cannot select a repository, target or output path", () => {
  assert.throws(() => parseReleaseArgs([], {}), /repo/i);
  for (const invalid of ["repo", "owner/", "org/name/branch", "a/b c", "org/x?y", "../repo"]) {
    assert.throws(() => parseReleaseArgs(["--repo", invalid], {}), /repo/i);
  }
  for (const args of [["--arch", "arm64"], ["--version", "../bad"], ["--notes"], ["--unknown"]]) {
    assert.throws(() => parseReleaseArgs(["--repo", repo, ...args], {}));
  }
});

function manifests(value) {
  return {
    rootPackage: { version: value },
    uiPackage: { version: value },
    tauriConfig: { version: value },
    cargoToml: `[package]\nname = "t2e"\nversion = "${value}"\n[dependencies]\nversion = "3.4.5"\n`,
  };
}

test("the tag and all four manifests must declare the same valid SemVer", () => {
  const input = manifests(version);
  assert.equal(verifyManifestVersions(input), version);
  assert.equal(verifyManifestVersions({ ...input, expectedVersion: version }), version);
  assert.throws(() => verifyManifestVersions({ ...input, expectedVersion: "0.1.0" }), /0\.1\.0/);
  for (const [field, file] of [
    ["rootPackage", "package.json"],
    ["uiPackage", "desktop-ui/package.json"],
    ["tauriConfig", "src-tauri/tauri.conf.json"],
    ["cargoToml", "src-tauri/Cargo.toml"],
  ]) {
    assert.throws(
      () => verifyManifestVersions({ ...input, [field]: manifests("0.2.0")[field] }),
      (error) => error.message.includes(file),
    );
  }
  assert.throws(
    () =>
      verifyManifestVersions({ ...input, cargoToml: '[dependencies]\nversion = "0.1.0-beta.1"' }),
    /Cargo.toml/,
  );
  for (const invalid of ["1.0", "v1.0.0", "1.02.3", "1.2.3-00", "1.2.3-rc..1", "1.0.0+"]) {
    assert.throws(() => verifyManifestVersions(manifests(invalid)), /semver/i);
  }
  assert.equal(verifyManifestVersions(manifests("1.0.0-rc.2+build.5")), "1.0.0-rc.2+build.5");
});

test("release names and URLs agree for Apple Silicon, Intel and universal builds", () => {
  assert.deepEqual(releaseUrls({ repo, version, arch }), {
    feedUrl: "https://github.com/example/t2e/releases/latest/download/latest.json",
    artifactUrl:
      "https://github.com/example/t2e/releases/download/v0.1.0-beta.1/t2e_aarch64.app.tar.gz",
    dmgName: "t2e-0.1.0-beta.1-aarch64.dmg",
    archiveName: "t2e_aarch64.app.tar.gz",
    tag: "v0.1.0-beta.1",
    prerelease: true,
  });
  for (const [target, suffix] of [
    ["darwin-x86_64", "x64"],
    ["darwin-universal", "universal"],
  ]) {
    const urls = releaseUrls({ repo, version: "1.0.0", arch: target });
    assert.equal(urls.prerelease, false);
    assert.equal(urls.archiveName, `t2e_${suffix}.app.tar.gz`);
    assert.equal(urls.dmgName, `t2e-1.0.0-${suffix}.dmg`);
    assert.ok(urls.artifactUrl.endsWith(`/v1.0.0/${urls.archiveName}`));
  }
});

test("the plan lists all helpers and only skips notarization when requested", () => {
  const plan = buildReleasePlan({ repo, version, arch });
  assert.equal(plan.outputDir, ".out/releases/0.1.0-beta.1");
  assert.deepEqual(plan.helpers, [
    ".out/simulator/capture",
    ".out/simulator/touch",
    ".out/simulator/chrome",
    ".out/agent-desktop/agent-desktop",
    ".out/agent-desktop/agent-desktop-macos-helper",
  ]);
  assert.ok(plan.steps.includes("notarize"));
  assert.ok(plan.steps.indexOf("sign-helpers") < plan.steps.indexOf("package"));
  assert.ok(plan.steps.indexOf("audit") < plan.steps.indexOf("notarize"));
  assert.equal(plan.steps.at(-1), "feed");
  const skipped = buildReleasePlan({ repo, version, arch, skipNotary: true });
  assert.ok(!skipped.steps.includes("notarize"));
  assert.ok(skipped.steps.includes("audit"));
});

async function releaseFixture(t) {
  await mkdir(".out", { recursive: true });
  const root = await mkdtemp(resolve(".out/release-fixture-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const folder of ["desktop-ui", "src-tauri"]) await mkdir(join(root, folder));
  for (const file of ["package.json", "desktop-ui/package.json", "src-tauri/tauri.conf.json"])
    await writeFile(join(root, file), JSON.stringify({ version }));
  await writeFile(join(root, "src-tauri/Cargo.toml"), manifests(version).cargoToml);
  return root;
}

test("notes prefer explicit text, then a nonempty file, then the matching changelog section", async (t) => {
  const root = await releaseFixture(t);
  assert.equal(await resolveReleaseNotes({}, version, root), "");
  const changelog = join(root, "CHANGELOG.md");
  await writeFile(changelog, `## [${version}]\n\n- From changelog\n`);
  assert.equal(await resolveReleaseNotes({}, version, root), "- From changelog");
  await assert.rejects(resolveReleaseNotes({}, "1.0.0", root), /missing.*1\.0\.0/i);
  const options = parseReleaseArgs(["--repo", repo, "--notes-file", "notes.md"]);
  assert.equal(options.notesFile, "notes.md");
  const file = join(root, options.notesFile);
  await writeFile(file, " \n- From file\n");
  assert.equal(await resolveReleaseNotes(options, version, root), "- From file");
  await writeFile(file, "  \n");
  await assert.rejects(resolveReleaseNotes(options, version, root), /empty/i);
  assert.equal(
    await resolveReleaseNotes({ ...options, notes: " Inline " }, version, root),
    " Inline ",
  );
});

test("dry-run accepts the matching release without exposing its body in the JSON plan", async (t) => {
  const root = await releaseFixture(t);
  await writeFile(
    join(root, "CHANGELOG.md"),
    `## [${version}]

- Preview body
`,
  );
  const result = run(["--repo", repo, "--dry-run"], {}, root);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).version, version);
  assert.doesNotMatch(result.stdout, /Preview body/);
});

test("dry-run and release reject missing or empty sections before requesting signing settings", async (t) => {
  const root = await releaseFixture(t);
  for (const [input, reason] of [
    ["## [Unreleased]\n- Next", /missing/i],
    [`## [${version}]\n\n`, /empty/i],
  ]) {
    await writeFile(join(root, "CHANGELOG.md"), input);
    for (const flags of [[], ["--dry-run"]]) {
      const result = run(["--repo", repo, ...flags], {}, root);
      assert.equal(result.status, 1);
      assert.match(result.stderr, reason);
      assert.ok(result.stderr.includes(version));
      assert.equal(result.stdout, "");
    }
  }
});

test("dry-run works without binaries or a key file and never prints credentials", async () => {
  const marker = randomUUID();
  const env = {
    GITHUB_REPOSITORY: repo,
    TAURI_UPDATER_KEY_PATH: marker,
    TAURI_SIGNING_PRIVATE_KEY: marker,
    APPLE_APP_PASSWORD: marker,
  };
  const result = run(["--dry-run", "--arch", arch, "--notes", "Preview"], env);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stdout.includes(marker) && !result.stderr.includes(marker));
  const current = JSON.parse(await readFile("package.json", "utf8")).version;
  const plan = JSON.parse(result.stdout);
  assert.equal(plan.version, current);
  assert.equal(plan.tag, `v${current}`);
  assert.equal(plan.helpers.length, 5);
  assert.ok(plan.dryRun);
  const mismatch = run(["--dry-run", "--version", "999.0.0"], env);
  assert.notEqual(mismatch.status, 0);
  assert.ok(!mismatch.stderr.includes(marker));
});

test("missing inputs fail before any build command and report only missing settings", () => {
  const marker = randomUUID();
  const result = run(["--repo", repo, "--skip-notary", "--notes", "Preview"], {
    TAURI_SIGNING_PRIVATE_KEY: marker,
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /APPLE_SIGNING_IDENTITY/);
  assert.match(result.stderr, /T2E_UPDATE_PUBLIC_KEY/);
  assert.doesNotMatch(
    result.stderr,
    /TAURI_SIGNING_PRIVATE_KEY|APPLE_ID|APPLE_TEAM_ID|APPLE_APP_PASSWORD/,
  );
  assert.ok(!result.stderr.includes(marker) && !result.stdout.includes(marker));
});

test("mac release workflow validates versions, gates secrets and publication, and cleans up on failure", async () => {
  const yaml = await readFile(".github/workflows/release.yml", "utf8");
  for (const pattern of [
    /tags:\s*\[\s*['"]v\*['"]\s*\]/,
    /workflow_dispatch:/,
    /runs-on: macos-15/,
    /contents: write/,
    /environment: mac-release/,
    /scripts\/release-macos\.mjs/,
    /scripts\/release-notes\.mjs --version "\$\{\{ steps\.plan\.outputs\.version \}\}" --output "\$RUNNER_TEMP\/release-notes\.md"/,
    /scripts\/release-macos\.mjs .*--notes-file "\$RUNNER_TEMP\/release-notes\.md"/,
    /body_path: \$\{\{ runner\.temp \}\}\/release-notes\.md/,
    /generate_release_notes: true/,
    /security create-keychain/,
    /security import/,
    /if: always\(\)[\s\S]+security delete-keychain/,
    /softprops\/action-gh-release@v2/,
    /inputs\.dry_run/,
    /latest\.json/,
  ])
    assert.match(yaml, pattern);
  const steps = yaml.split("      - name: ");
  const extract = steps.findIndex((step) => step.includes("scripts/release-notes.mjs"));
  assert.ok(extract > steps.findIndex((step) => step.includes("id: plan")));
  assert.ok(extract < steps.findIndex((step) => step.startsWith("Import signing certificate")));
  assert.doesNotMatch(steps[extract], /if:/);
  assert.doesNotMatch(yaml, /\/Users\/|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|\b[A-Z0-9]{10}\b/u);
});

test("a mocked release signs five helpers, audits, notarizes and replaces only a complete release", async (t) => {
  const root = await releaseFixture(t);
  const bin = join(root, "bin");
  await mkdir(bin);
  const marker = randomUUID();
  const key = join(root, "fixture.key");
  await writeFile(key, marker);
  await writeFile(`${key}.pub`, randomUUID());
  const stub = `#!/bin/sh
set -eu
program="\${0##*/}"
echo "$program $1" >> commands
test -z "\${APPLE_APP_PASSWORD:-}"
if [ "$1" = package:release ]; then
  test -n "$TAURI_SIGNING_PRIVATE_KEY"
  test -z "$TAURI_SIGNING_PRIVATE_KEY_PASSWORD"
  test -n "$T2E_UPDATE_FEED"
  test -n "$T2E_UPDATE_PUBLIC_KEY"
  root=src-tauri/target
  if [ "$MODE" = universal ]; then
    test "$5" = --target
    test "$6" = universal-apple-darwin
    root="$root/$6"
    /bin/mkdir -p "$root/release/bundle/macos/t2e.app/Contents/MacOS"
    echo test > "$root/release/bundle/macos/t2e.app/Contents/MacOS/t2e"
  fi
  bundle="$root/release/bundle"
  /bin/mkdir -p "$bundle/dmg" "$bundle/macos"
  echo disk > "$bundle/dmg/t2e.dmg"
  echo archive > "$bundle/macos/t2e.app.tar.gz"
  if [ "$MODE" != stale ]; then echo signed > "$bundle/macos/t2e.app.tar.gz.sig"; fi
else
  test -z "\${TAURI_SIGNING_PRIVATE_KEY:-}"
fi
case "$1" in
  lipo) echo combined > "$6" ;;
  scripts/package-source.mjs) echo source > .out/t2e-source.tar.gz ;;
  scripts/audit-distribution.mjs) test -f "$2"; test "$MODE" != audit ;;
  notarytool)
    if [ "$MODE" = account ]; then
      test "$4" = --apple-id && test "$6" = --team-id && test "$8" = --password || exit 1
    else
      test "$4" = --keychain-profile
    fi
    echo unrelated > src-tauri/target/release/bundle/macos/t2e.app.tar.gz
    echo unrelated > src-tauri/target/release/bundle/macos/t2e.app.tar.gz.sig
    if [ "$MODE" = rejected ]; then echo '{"status":"Invalid"}'; else echo '{"status":"Accepted"}'; fi ;;
esac
`;
  for (const program of ["cargo", "node", "codesign", "pnpm", "xcrun"])
    await writeFile(join(bin, program), stub, { mode: 0o755 });
  const execute = (mode, ...extra) => {
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        resolve("tests/fixtures/network-guard.mjs"),
        resolve(cli),
        "--repo",
        repo,
        "--updater-key",
        key,
        ...extra,
      ],
      {
        cwd: root,
        encoding: "utf8",
        env: {
          PATH: bin,
          MODE: mode,
          ...(mode === "account"
            ? { APPLE_ID: randomUUID(), APPLE_TEAM_ID: randomUUID(), APPLE_APP_PASSWORD: marker }
            : {}),
          APPLE_SIGNING_IDENTITY: `Developer ID Application: ${randomUUID()}`,
        },
      },
    );
    assert.ok(!result.stdout.includes(marker) && !result.stderr.includes(marker));
    return result;
  };
  const urls = releaseUrls({ repo, version });
  const dir = join(root, ".out/releases", version);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "previous"), "keep");
  for (const mode of ["audit", "stale", "rejected"]) {
    const failed = execute(mode);
    assert.notEqual(failed.status, 0);
    assert.deepEqual(await readdir(dir), ["previous"]);
    assert.deepEqual(await readdir(join(root, ".out")), ["releases"]);
    assert.deepEqual(await readdir(join(root, ".out/releases")), [version]);
  }
  await writeFile(join(root, "commands"), "");
  const ok = execute("ok", "--notes", "Release notes");
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(
    (await readdir(dir)).sort(),
    ["latest.json", urls.archiveName, urls.dmgName].sort(),
  );
  const feed = JSON.parse(await readFile(join(dir, "latest.json"), "utf8"));
  assert.equal(feed.notes, "Release notes");
  assert.equal(await readFile(join(dir, urls.archiveName), "utf8"), "archive\n");
  assert.deepEqual(Object.values(feed.platforms), [{ url: urls.artifactUrl, signature: "signed" }]);
  const commands = await readFile(join(root, "commands"), "utf8");
  assert.equal(commands.match(/codesign --force/gu)?.length, 6);
  assert.match(
    commands,
    /pnpm package:release\ncodesign --verify\nnode scripts\/package-source.mjs\nnode scripts\/audit-distribution.mjs\ncodesign --force\nxcrun notarytool\nxcrun stapler\nxcrun spctl/u,
  );
  await writeFile(join(root, "commands"), "");
  const notes = "### 개선\n\n- 변경 사항";
  await writeFile(join(root, "notes.md"), `\n${notes}\n`);
  const account = execute("account", "--notes-file", join(root, "notes.md"));
  assert.equal(account.status, 0, account.stderr);
  const readNotes = async () => JSON.parse(await readFile(join(dir, "latest.json"), "utf8")).notes;
  assert.equal(await readNotes(), notes);
  await writeFile(join(root, "CHANGELOG.md"), `## [${version}]\n\n- Automatic\n`);
  await writeFile(join(root, "commands"), "");
  const skipped = execute("ok", "--skip-notary");
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.equal(await readNotes(), "- Automatic");
  assert.doesNotMatch(await readFile(join(root, "commands"), "utf8"), /xcrun/u);
  const universal = buildReleasePlan({ repo, version, arch: "darwin-universal" });
  for (const helper of universal.helpers) {
    await mkdir(join(root, helper, ".."), { recursive: true });
    await writeFile(join(root, helper), "native");
  }
  const combined = execute("universal", "--arch", universal.arch);
  assert.equal(combined.status, 0, combined.stderr);
  for (const helper of universal.helpers)
    assert.equal(await readFile(join(root, helper), "utf8"), "native");
  const manifest = JSON.parse(await readFile(join(dir, "latest.json"), "utf8"));
  for (const platform of ["darwin-aarch64", "darwin-x86_64"])
    assert.equal(manifest.platforms[platform].url, universal.artifactUrl);
  const log = await readFile(join(root, "commands"), "utf8");
  assert.equal(log.match(/xcrun lipo/gu)?.length, 5);
  assert.equal(log.match(/xcrun swiftc/gu)?.length, 3);
});

test("every macOS job builds with an Xcode that knows the newest system the app uses", async () => {
  for (const file of ["check", "release"]) {
    const yaml = await readFile(`.github/workflows/${file}.yml`, "utf8");
    const jobs = yaml.split("runs-on: macos-15").slice(1);
    assert.ok(jobs.length, file);
    for (const job of jobs)
      assert.match(
        job,
        /^\n {4}env:\n {6}DEVELOPER_DIR: \/Applications\/Xcode_26\.[\d.]+\.app\/Contents\/Developer\n/u,
        file,
      );
  }
});
