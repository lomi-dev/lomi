// Builds lomi-stt-worker and places it where Tauri's `externalBin` expects it:
// src-tauri/binaries/lomi-stt-worker-<target triple>[.exe].
// Requires CMake and a C++ toolchain (transcribe-cpp compiles ggml).
//
// With LOMI_STT_GPU=1 it also builds lomi-stt-worker-gpu with Vulkan, for
// Windows/Linux x64 (bundled by tauri.stt-gpu.conf.json). That needs the
// Vulkan SDK: VULKAN_SDK set, glslc on PATH, and SPIRV-Headers' CMake package
// under VULKAN_SDK or CMAKE_PREFIX_PATH.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const crate = path.join(root, "src-tauri", "crates", "lomi-stt-worker");
const targetDir = path.join(root, "src-tauri", "target", "stt-worker");
const triple =
  process.env.TAURI_ENV_TARGET_TRIPLE ||
  /host: (\S+)/.exec(execFileSync("rustc", ["-vV"], { encoding: "utf8" }))[1];

const env = { ...process.env, CARGO_TARGET_DIR: targetDir };
// transcribe-cpp-sys tunes ggml to the build machine outside macOS; a shipped
// binary must run on any x86-64-v3 CPU (the worker checks for it at load).
if (!triple.includes("apple")) {
  env.TRANSCRIBE_CMAKE_ARGS = [env.TRANSCRIBE_CMAKE_ARGS, "-DGGML_NATIVE=OFF"]
    .filter(Boolean)
    .join(" ");
}

const exe = triple.includes("windows") ? ".exe" : "";
const binaries = path.join(root, "src-tauri", "binaries");
mkdirSync(binaries, { recursive: true });

function build(name, features, dir) {
  const buildEnv = { ...env, CARGO_TARGET_DIR: dir };
  if (features.includes("vulkan") && process.env.VULKAN_SDK) {
    // transcribe-cpp-sys names vulkan-1/vulkan without a search path; the
    // Windows SDK keeps the import library in Lib.
    const lib = path.join(process.env.VULKAN_SDK, exe ? "Lib" : "lib");
    buildEnv.RUSTFLAGS = [buildEnv.RUSTFLAGS, `-L native=${lib}`]
      .filter(Boolean)
      .join(" ");
    buildEnv.TRANSCRIBE_CMAKE_ARGS = [
      buildEnv.TRANSCRIBE_CMAKE_ARGS,
      `-DCMAKE_PREFIX_PATH=${process.env.VULKAN_SDK.replaceAll("\\", "/")}`,
    ]
      .filter(Boolean)
      .join(" ");
  }
  execFileSync(
    "cargo",
    ["build", "--release", "--locked", "--target", triple, ...features],
    { cwd: crate, env: buildEnv, stdio: "inherit" },
  );
  const output = path.join(binaries, `${name}-${triple}${exe}`);
  copyFileSync(
    path.join(dir, triple, "release", `lomi-stt-worker${exe}`),
    output,
  );
  console.log(`${name} -> ${path.relative(root, output)}`);
}

build("lomi-stt-worker", [], targetDir);
if (process.env.LOMI_STT_GPU === "1") {
  if (triple.includes("apple"))
    throw new Error("macOS uses Metal in the main worker.");
  build("lomi-stt-worker-gpu", ["--features", "vulkan"], `${targetDir}-gpu`);
}
