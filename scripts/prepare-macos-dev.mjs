import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  utimesSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const tauriDirectory = path.join(projectRoot, "src-tauri");
// The Tauri CLI passes `--config` overrides to the build through TAURI_CONFIG,
// as inline JSON or a file path. Apply them so a side-by-side dev identity
// (tauri.dev.conf.json) also names and identifies the dev bundle.
const override = process.env.TAURI_CONFIG?.trim();
const config = {
  ...JSON.parse(
    readFileSync(path.join(tauriDirectory, "tauri.conf.json"), "utf8"),
  ),
  ...(override
    ? JSON.parse(
        override.startsWith("{")
          ? override
          : readFileSync(path.resolve(tauriDirectory, override), "utf8"),
      )
    : {}),
};
const macConfig = JSON.parse(
  readFileSync(path.join(tauriDirectory, "tauri.macos.conf.json"), "utf8"),
);
const binary = realpathSync(process.argv[2]);
const appBundle = path.join(
  path.dirname(binary),
  "dev-bundle",
  `${config.productName}.app`,
);
const contents = path.join(appBundle, "Contents");
const resources = path.join(contents, "Resources");
const executable = path.join(contents, "MacOS", path.basename(binary));
const compiledIcons = path.join(tauriDirectory, "target", "macos-icon");

mkdirSync(resources, { recursive: true });
mkdirSync(path.dirname(executable), { recursive: true });
if (existsSync(executable)) unlinkSync(executable);
// A hard link keeps the executable inside the bundle without copying each build.
linkSync(binary, executable);
// Sidecars are found next to the executable (the dictation worker only in
// `stt` builds).
for (const name of ["lomi-mcp", "lomi-stt-worker"]) {
  const helper = path.join(path.dirname(binary), name);
  const bundledHelper = path.join(path.dirname(executable), name);
  if (existsSync(bundledHelper)) unlinkSync(bundledHelper);
  if (existsSync(helper)) linkSync(helper, bundledHelper);
}
copyFileSync(
  path.join(compiledIcons, "Assets.car"),
  path.join(resources, "Assets.car"),
);
copyFileSync(
  path.join(tauriDirectory, "icons", "icon.icns"),
  path.join(resources, "icon.icns"),
);

const nativeInfo = JSON.parse(
  execFileSync(
    "plutil",
    ["-convert", "json", "-o", "-", path.join(tauriDirectory, "Info.plist")],
    { encoding: "utf8" },
  ),
);
execFileSync(
  "plutil",
  ["-convert", "xml1", "-o", path.join(contents, "Info.plist"), "-"],
  {
    input: JSON.stringify({
      CFBundleDevelopmentRegion: "English",
      CFBundleDisplayName: config.productName,
      CFBundleExecutable: path.basename(binary),
      CFBundleIconFile: "icon.icns",
      CFBundleIdentifier: config.identifier,
      CFBundleInfoDictionaryVersion: "6.0",
      CFBundleName: config.productName,
      CFBundlePackageType: "APPL",
      CFBundleShortVersionString: config.version,
      CFBundleVersion: config.version,
      LSMinimumSystemVersion:
        macConfig.bundle?.macOS?.minimumSystemVersion ?? "10.13",
      NSHighResolutionCapable: true,
      ...nativeInfo,
    }),
  },
);

// Replacing existing resources does not update their ancestor directories.
// Advance the bundle timestamps so LaunchServices refreshes its cached icon.
const preparedAt = new Date();
utimesSync(contents, preparedAt, preparedAt);
utimesSync(appBundle, preparedAt, preparedAt);

console.log(executable);
