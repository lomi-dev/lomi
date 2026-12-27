# Application icons

`public/Lomi.icon` is the shared source, edited in Apple's Icon Composer. It
supplies the native macOS icon and the flat Windows/Linux exports. Do not replace
the macOS asset catalog with a flattened PNG.

The icon is the full logo in white on one dark background, without gradients or
accent colors. On macOS the logo is a glass layer, so the system draws its edge
light and shadow. The background is set for the dark appearance as well; otherwise
macOS replaces it with its own gradient.

## Regenerate

On macOS with Xcode 26 or later selected and `pnpm install` completed:

```sh
pnpm icon:generate
```

Commit `public/Lomi.icon`, `public/app-icon.png`, and `src-tauri/icons/` together.
The command draws the Windows ICO and Linux PNGs from the same logo without
the macOS glass. Every size is rendered separately, with the letter's stems
on whole pixels, instead of being scaled down from one large image. When the logo
moves on its canvas, update `box` in `scripts/generate-icons.mjs`.
Windows/Linux builds use those checked-in files and do not require Xcode.
The largest PNG also supplies the favicon and README image.

Tauri gives a running window and the tray only the first image: the first entry
of `icon.ico` on Windows and the first PNG in `bundle.icon` on Linux. Keep a large
one first (48 and 128 pixels), or the taskbar shows a stretched, blurry icon.

The command renders six inspection previews under
`src-tauri/target/desktop-icons/previews/`: Default, Dark, ClearLight, ClearDark,
TintedLight, and TintedDark. Tinted previews use Apple's default preview color;
the installed macOS icon follows the user's chosen system tint.

## macOS packaging

`pnpm icon:macos` compiles the original `.icon` with `actool` and validates that
`Assets.car` contains the default, dark, and tintable icon stacks on macOS 26 or
later. macOS 15's `assetutil` cannot inspect these Xcode 26 icon stacks, so the
build checks that `actool` produced both `Assets.car` and `Lomi.icns`. macOS renders
the clear and tinted light/dark treatments from those layers. The generated
`icon.icns` is the fallback for older macOS versions.

Tauri runs this step before development, before compilation for production, and
before bundling (including standalone `tauri bundle`). The bundle contains:

- `Contents/Resources/Assets.car`, mapped by `tauri.macos.conf.json`.
- `Contents/Resources/icon.icns`, configured in the shared icon list.
- `CFBundleIconName = Lomi`, supplied by `src-tauri/Info.plist`.

The development runner creates a `.app` with the same resources. On startup,
the runner updates the `Contents` and `.app` modification times after preparing
the executable, resources, and `Info.plist`. This signals LaunchServices to
refresh cached bundle metadata, including the Dock icon. The existing native
development hook clears Tauri's static icon override so AppKit can use the
layered bundle icon.

On macOS 26 and later, select Default, Dark, Clear, or Tinted in System Settings
under Appearance and check the Dock/Finder icon in light and dark appearance.
This is an operating-system preference, independent of Lomi's editor theme.
Older macOS uses the static default icon, Windows/Linux the flat one.

After replacing an installed build, quit and reopen that copy of Lomi. If the
Dock still points to an older copy, remove its shortcut and add the updated app.

References: [Apple Icon Composer](https://developer.apple.com/documentation/xcode/creating-your-app-icon-using-icon-composer),
[Apple appearance workflow](https://developer.apple.com/videos/play/wwdc2025/361/),
[Tauri icons](https://v2.tauri.app/develop/icons/).
