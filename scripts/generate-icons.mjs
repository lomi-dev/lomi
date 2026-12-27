import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "@tauri-apps/cli";
import "./build-macos-icon.mjs";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const source = path.join(projectRoot, "public", "Lomi.icon");
const icons = path.join(projectRoot, "src-tauri", "icons");
const output = path.join(projectRoot, "src-tauri", "target", "desktop-icons");
const actool = execFileSync("xcrun", ["--find", "actool"], {
  encoding: "utf8",
}).trim();
// Xcode's usr/bin/ictool compiles catalogs; Icon Composer's tool exports PNGs.
const composer = path.resolve(
  path.dirname(actool),
  "../../../Applications/Icon Composer.app/Contents/Executables/ictool",
);
if (!existsSync(composer)) {
  throw new Error(
    "Icon Composer is missing from the selected Xcode installation.",
  );
}
mkdirSync(output, { recursive: true });

function exportImage(rendition, destination, size) {
  execFileSync(
    composer,
    [
      source,
      "--export-image",
      "--output-file",
      destination,
      "--platform",
      "macOS",
      "--rendition",
      rendition,
      "--width",
      String(size),
      "--height",
      String(size),
      "--scale",
      "1",
    ],
    { stdio: "inherit" },
  );
}

const [red, green, blue] = JSON.parse(
  readFileSync(path.join(source, "icon.json"), "utf8"),
)
  ["fill-specializations"][0].value.solid.replace("srgb:", "")
  .split(",")
  .map((channel) => Math.round(channel * 255));
const logo = readFileSync(path.join(source, "Assets", "lomi-logo.svg"), "utf8");
// Where the file places the logo on its 1024-pixel canvas.
const box = { x: 212, y: 175.8, width: 600, height: 672.4 };

// The letter is three stems and two gaps of equal width. At 5/8 of the canvas each
// takes a whole number of pixels, so rounding the origin keeps the edges sharp.
async function renderFlat(size) {
  const scale = (size * 5) / 8 / box.width;
  const x = Math.floor((size * 3) / 16);
  const height = box.height * scale;
  const y = Math.round((size + height) / 2) - height;
  const svg = path.join(output, `flat-${size}.svg`);
  writeFileSync(
    svg,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><rect width="${size}" height="${size}" rx="${size * 0.22}" fill="rgb(${red},${green},${blue})"/><g transform="translate(${x} ${y}) scale(${scale}) translate(${-box.x} ${-box.y})">${logo}</g></svg>`,
  );
  await run(["icon", svg, "--png", String(size), "--output", output]);
  return path.join(output, `${size}x${size}.png`);
}

function writeIco(files, destination) {
  const images = files.map((file) => readFileSync(file));
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach((image, index) => {
    const entry = 6 + 16 * index;
    // PNG width; the format stores 256 as 0.
    header[entry] = header[entry + 1] = image.readUInt32BE(16) % 256;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(image.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += image.length;
  });
  writeFileSync(destination, Buffer.concat([header, ...images]));
}

const flat = {};
for (const size of [16, 24, 32, 40, 48, 64, 128, 256, 512, 1024]) {
  flat[size] = await renderFlat(size);
}
for (const [size, name] of [
  [32, "32x32.png"],
  [48, "48x48.png"],
  [64, "64x64.png"],
  [128, "128x128.png"],
  [256, "128x128@2x.png"],
  [512, "512x512.png"],
  [512, "icon.png"],
]) {
  copyFileSync(flat[size], path.join(icons, name));
}
// Tauri gives the running window and the tray only the first image. 48 pixels
// scale evenly to 24 and 16, and stay sharp on larger taskbars.
writeIco(
  [48, 16, 24, 32, 40, 64, 256].map((size) => flat[size]),
  path.join(icons, "icon.ico"),
);
copyFileSync(flat[1024], path.join(projectRoot, "public", "app-icon.png"));

const previews = path.join(output, "previews");
mkdirSync(previews, { recursive: true });
for (const rendition of [
  "Default",
  "Dark",
  "ClearLight",
  "ClearDark",
  "TintedLight",
  "TintedDark",
]) {
  exportImage(rendition, path.join(previews, `${rendition}.png`), 256);
}
console.log(
  `Desktop icons generated from Lomi.icon. Appearance previews: ${previews}`,
);
