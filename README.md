# Still Reel

Still Reel is a free Chrome extension for saving videos from YouTube, X, Pinterest and Bilibili. It also saves images from X. Chrome retrieves media from the source. Still Reel processes it on your computer and saves it through Chrome Downloads.

## Install

1. Download the Chrome ZIP from the [latest GitHub release](https://github.com/zayden-jung/Still-Reel/releases/latest). Extract it to a folder you intend to keep.
2. In desktop Chrome 148 or later, open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the extracted `Still-Reel` folder that contains `manifest.json`.
4. Refresh any supported pages that were already open. For an update, replace the files in the existing extension folder, then click **Reload** on its card in `chrome://extensions`.

## Save from a page

| Site | Where to start | What you can save |
| --- | --- | --- |
| YouTube | **Export video** below the player on a watch page | A video at an available resolution, with MP4 or WebM and optional audio |
| X (Twitter) | **Export video**, **Save images** or **Save media** below a post’s media | One attachment or every detected video and image in the post |
| Pinterest | **Export video** at the lower left of a video Pin | One video from a supported video Pin |
| Bilibili | **Export video** at the lower left of a standard video page | The selected part of a video, including videos with multiple parts |

Open the export panel to see the available sizes and file formats. **Auto** bitrate keeps the source encoding when the selected format and tracks allow it. The other bitrate settings can re-encode the video locally. You can also keep or remove audio, or choose a different size and format for an X image.

After a video job enters the queue, you can close the export panel and keep browsing. Open **Downloads** from the extension toolbar to follow progress, pause or retry a job, and find files Chrome has finished saving. When a compatible source is still available, a retry can reuse progress already written to disk.

### Organize saved files

The default folder is `Still Reel/{site}` inside Chrome’s Downloads directory. The toolbar and full Settings page accept a relative folder template.

| Template value | Meaning |
| --- | --- |
| `{site}` | Site name, such as `youtube` or `x` |
| `{type}` | `video` or `image` |
| `{time}` | Save date or publication date in `YYYY-MM-DD` format |
| `{account}` | Publisher’s account or channel when available |

For example, `Still Reel/{site}/{account}/{time}` groups files by site, publisher and day. The resource catalog records completed saves and automatically updates `Still Reel/index.json` in Chrome’s Downloads folder. Every update replaces the same file. Turn off **Generate JSON index automatically** in the toolbar popup or the full management page to stop automatic writes. You can still rebuild the file from local records or add older files through **Media index**.

The interface starts in English. The language picker also supports Simplified Chinese, Traditional Chinese, Japanese, Korean, Spanish, French, German and Brazilian Portuguese. Choose **System** to follow Chrome’s language.

### What runs locally

The extension obtains media from the source platform and processes or saves it in Chrome. Download tasks, cached segments and the resource catalog stay on the device. Chrome can sync preferences such as language and output defaults when extension sync is enabled.

The available export options depend on the source page. Some pages may offer a smaller rendition, omit a separate audio track or reject a refreshed media address. The extension reports these conditions in the job. It validates track completeness before handing the finished file to Chrome.

## Build from source

Use Node.js 22.13 or later with npm.

```sh
npm ci
npm run build
```

Load the resulting `dist` directory in Chrome using the installation steps above. To create the distributable ZIP and its SHA-256 file, install Python 3.10 or later and run:

```sh
npm run package
```

The archives are written to `release/`. The ZIP contains the executable extension files, interface catalogs, required icons and third-party notices. It can be loaded in Chrome after extraction.

## Test and contribute

```sh
npm test
```

The full suite uses desktop Chrome and FFmpeg, including the H.264, VP9, SVT-AV1 and Opus encoders. Its browser fixtures supply their own pages and media. See [Contributing](CONTRIBUTING.md) for the test commands and PR checks, and [Architecture](docs/architecture.md) for the module boundaries and download flow.
