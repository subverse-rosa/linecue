# Linecue

**Turn a YouTube link, or your own video or audio file, into subtitles on your own PC.** Then check
them in the built-in editor, which shows you the words it was not sure of.

![The main page of Linecue](docs/screenshot.png)

- **Private.** The transcribing happens on your PC with [whisper.cpp](https://github.com/ggml-org/whisper.cpp).
  Your files are not sent to any online service, and there is no account and no fee.
- **Made for correcting.** Review lists the words Whisper was unsure of, and gaps where speech may be
  missing. Click one to hear it. The editor plays the video with its subtitles while you fix text and timing.
- **Any language Whisper knows.** The subtitles are in the language that is spoken. The app itself is in
  English and Chinese.

**This is an early version.** It has mostly been used on one PC so far. If something
goes wrong, please [open an issue](https://github.com/subverse-rosa/linecue/issues) and say what you saw.

## What you need

- Windows 10 or 11, 64-bit, with about 2 to 6 GB free.
- Any ordinary PC works. Setup looks at yours and recommends a model that fits:

| Your PC | What does the work | Recommended model |
|---|---|---|
| NVIDIA card, 6 GB or more | graphics card | most accurate (`large-v3`) |
| NVIDIA card, 4 GB | graphics card | balanced (`large-v3-turbo`) |
| NVIDIA card, 2 GB | graphics card | fast (`small`) |
| AMD or Intel graphics, or no card | processor | fast (`small`): about 20 to 40 minutes for an hour of speech on a recent laptop, longer on an older PC |
| less than 3 GB of memory | processor | smallest (`base`), with many more mistakes |

  The NVIDIA card must be from about 2014 or later, with driver 528 or newer. Windows on ARM should work,
  on the processor, but has not been tried yet.

## Install

1. Download `Linecue-<version>.zip` from the [newest release](https://github.com/subverse-rosa/linecue/releases/latest).
2. **Extract it** to a folder where it can stay, such as `C:\Linecue`. The app runs from there.
3. Double-click **`install.bat`** in that folder. It adds Linecue to the Start menu and opens it.
4. Choose between accuracy and speed, and press **Download and set up**.

Windows may say it protected your PC, because the file comes from the internet and is not signed. If you
downloaded it from that page, choose *More info*, then *Run anyway*.

To update, press the button in Settings when a new version is announced there. To remove Linecue, run
`yt-srt.bat stop` and `yt-srt.bat app off` in its folder, then delete that folder and the data folder
(`%LOCALAPPDATA%\yt-srt`). The commands and the data folder still have the app's first name, yt-srt.

## Use it

1. Paste a YouTube link, several, or a playlist, or drop a video or audio file on the page, and press **Transcribe**.
2. When it is done, open **Review** to go through the doubtful words, or **Edit** to correct everything.
3. Download the `.srt`.

If YouTube asks you to confirm that you are not a bot, the failed job shows what to do: sign in to YouTube
in Firefox on that PC, then press **Try again with this sign-in**.

Only download what you have the right to use.

## Good to know

- Only the PC it runs on can open Linecue, unless you change that on the Devices page. Other devices can then be
  [paired with a code](docs/GUIDE.md#other-devices).
- It goes online to download the video you ask for, its own tools, and, once a day, to ask GitHub whether
  there is a new version. You can switch that check off.
- The editor also comes as one file that needs nothing installed: open `editor-standalone.en.html` in a browser.

## More

- [The full guide](docs/GUIDE.md): commands, settings, other devices, running in the background, problems
- [Using it from Claude](docs/GUIDE.md#using-it-from-claude-mcp) over MCP
- [Writing an add-on](MODULES.md), [working on the code](docs/DEVELOPING.md)

## Licence

[MIT](LICENSE). The tools it downloads (yt-dlp, ffmpeg, whisper.cpp and its models) have licences of their
own. Those of the packages bundled in `mcp.bundle.js` are in `mcp.bundle.LICENSES.txt`.
