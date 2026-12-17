# Still Reel icons

![Still Reel](128.png)

The editable [SVG](../logo.svg) draws the SR letters and download arrow on a solid background. The corner cutouts are transparent.

| Use | Files |
| --- | --- |
| Chrome toolbar and extension management | [16](16.png), [32](32.png), [48](48.png), [128](128.png) |
| Additional display sizes | [20](20.png), [24](24.png), [40](40.png), [64](64.png), [96](96.png), [192](192.png) |
| Large images | [256](256.png), [512](512.png), [1024](1024.png) |
| Windows shortcut icon | [still-reel.ico](still-reel.ico), containing sizes from 16 to 256 pixels |

Run `node scripts/icons.mjs` from the repository root to regenerate the PNG and ICO files with desktop Chrome. The extension build copies the icon sizes referenced in the manifest. The export interface embeds the SVG.
