# Stem Studio

Desktop workspace for separating a video's soundtrack into editable stems with your own local ComfyUI. Everything runs on your machine through the official ComfyUI SDK and a private API Proxy. No partner nodes and no cloud APIs are used. Application code is MIT licensed; model, code and data licenses remain independent (see below).

Download the latest installers from [Releases](https://github.com/uniqornate/Comfy-Stem-Studio/releases): `Stem-Studio-Setup.exe` (recommended, unified setup) or `Stem-Studio-Core.exe` (app only). Builds are unsigned and Windows only.

## New in Stem Studio

DeFormer is available in the 0.12.50 source. Earlier Windows installers do not include it.

- **DeFormer · 12 music stems**. Open **Separator > 12-Stem** and choose **M** (610 MB) or **S** (184 MB). Download one checkpoint on demand and separate a song or the audio from a video. Both models support Single and Batch. [Setup, channel list and non-commercial license](docs/MODELS.md#deformer)
- **Dialogue Repair** is under the source card in **Separator > Single**. Open it to add media or use **Repair dialogue** on a channel. Choose Restore, Preserve or experimental MiniMax H3, download missing files on demand, then switch between original and repaired takes. [Model details](docs/MODELS.md#dialogue-repair)
- **Long video-guided Brush** joins overlapping MMAudio sections automatically into one take. Text-only MMAudio still supports up to 12 seconds.
- **MCP** lets local agents separate stems, repair speech, extract sounds, add video-guided audio and export media. [Connect an MCP client](docs/MCP.md)
- [Watch the Stem Studio deep dive](https://youtu.be/KtZDg6Ej4LY)

### Support development

Optional donations on Solana (SOL) · `FRZE4duhe8GoZ265JHWbFo1n9ScXTcru9Pzp68H4aE6i`

## Features

- Import a video or an audio file and separate dialogue, music and effects with **MERL MRX (default)**, BandIt v2 or SFC-Locoformer. Pick the model from the icon tiles; hover for its full name and license note.
- Waveform timeline with shared video/stem transport, mute and solo (Ctrl+click to solo several), zoom, range loop, non-destructive clip trim, split and gain edits, and Undo/Redo (Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y). Split pieces of a channel can be dragged sideways by their header to place them elsewhere in time (they stop at their neighbours; the audio is never altered). Channels can be as thin as 28 px, with the header shrinking to match. Channels can be deleted from their right-click menu, and their height is adjustable (hold Alt on the height knob for all rows, or drag a channel's bottom edge for one). Model takes appear as tabs above the timeline: middle-drag or Ctrl+wheel to scroll them.
- Extract named sounds with USS/PANNs (AudioSet classes, or All with Auto thresholds) and, experimentally, SAM Audio (text, time examples, visual boxes) on the whole source or on a selected channel range.
- **6-stem music separation** with HTDemucs (vocals, drums, bass, guitar, piano, other, stereo), available in unified setup or from its dialog later. USS is a main model tile too: pick one AudioSet sound or All and pull it from the whole source.
- Experimental GuideSep, now in the channel extraction dialog: hum or play a reference and pull the matching instrument from a channel range. GuideSep needs a reference, so it is not an automatic music separator. Set where the reference starts, or use any extracted channel as the reference.
- Brush models: Stable Audio 3 Small-SFX, Stable Audio 3 Medium, and MMAudio (sound that follows the picture, non-commercial weights), chosen in the brush dialog and downloaded into ComfyUI on first use.
- Timeline editing: select several channels and delete them together, copy a clip with Alt+drag or Ctrl+C / Ctrl+V, per-channel level knobs and meters, and playback that loops until you pause it. In fullscreen timeline mode, right-click the floating preview to send it to another display. Press `?` for every shortcut.
- Brush (press B): drag over a region of the timeline, or hold Alt and click to take the whole timeline, describe a sound, and Stable Audio 3 Small-SFX paints it into a new channel at that time, using ComfyUI's own nodes (the 3.4 GB model is downloaded on first use into `models/audio_separation/stable-audio-3`).
- Export of the current mix to WAV or FLAC, batch processing of many files into one folder, a quick source check that suggests a starting model, and a `?` shortcut list.
- Projects with autosave, last-session restore, takes for model comparison and native SaveVideo export (lossless MP4/FLAC), plus individual or batch stem downloads.

## Use the backend without the app

Every operation runs as a ComfyUI graph built from the `StemStudio` custom nodes. Ready-made workflows (separate stems, named sound, SAM Audio, GuideSep, chained stems + footsteps) live in [`workflows/`](workflows/README.md), in graph format for the ComfyUI interface and API format for scripts.

## Requirements

- Windows 10/11 and a local ComfyUI (portable or venv) with a recent ComfyUI build.
- NVIDIA GPU recommended; SAM Audio requires CUDA.
- Internet on first setup for model weights and the managed API Proxy runtime.

## Install

1. Run `Stem-Studio-Setup.exe` with Stem Studio closed and select your ComfyUI folder.
2. No ComfyUI yet? Choose "No, install it for me" and setup downloads the official portable build first (about 2 GB, SHA-256 checked). Model files always go into `<ComfyUI>/models/audio_separation`. Review the model packs and licenses, approve the changes and choose Prepare everything. MRX is selected by default; verified existing files are reused.
3. Allow the setup to install the ComfyUI integration and safely restart an idle ComfyUI.
4. Open Stem Studio, pick a video, choose a model and press Separate stems (Ctrl+Enter).

SAM Audio is optional: it needs your own Hugging Face account, approval of the SAM Audio and PE-AV model pages and a read token (`hf_...`). The token is used only for preparation and is not saved.

## Use it inside ComfyUI (node pack)

The same workspace also exists as a ComfyUI custom node pack, with no desktop app and no API Proxy: [Comfy-Stem-Studio-Node-Pack](https://github.com/uniqornate/Comfy-Stem-Studio-Node-Pack). Clone it into `ComfyUI/custom_nodes/`, restart ComfyUI and open the Stem Studio sidebar tab. It has its own repository and releases.

- What is the same: the nodes, the models and their folders (`models/audio_separation/<model>`, MMAudio in `models/mmaudio`), the timeline, brush, six-stem music, USS, SAM Audio, GuideSep, mix and video export, batch.
- What differs: no second-display preview, browser file dialogs instead of native ones (choosing an output folder needs Chrome or Edge), projects stored in ComfyUI's user data, and no ComfyUI installer. Downloads there run through the node pack's own Python routes instead of the desktop setup.
- Do not keep both installed in the same ComfyUI: the desktop app copies its own `custom_nodes/StemStudio`, which would clash with the node pack's copy.

## Models and licenses

| Model | Use | Weights license | Open weights only? |
|---|---|---|---|
| MERL MRX (adapted loudness) | Default separator | MIT | Yes |
| BandIt v2 multilingual | Separator | CC BY-SA 4.0 (code Apache 2.0) | Yes |
| USS at_soft + PANNs Cnn14 | Named sound extraction | Apache 2.0 / CC BY 4.0 | Yes |
| SFC-Locoformer Medium DnR | Optional separator | CC BY-NC-SA 4.0 | Non-commercial only |
| SAM Audio (small/large tv) | Experimental extraction | SAM license, gated on Hugging Face | Gated access, review the license |
| HTDemucs 6-source (htdemucs_6s) | Six music stems | MIT (code and weights, Meta) | Yes, public download, no token |
| [Meta DeFormer-M and S](https://huggingface.co/facebook/DeFormer) | Twelve stereo music stems | CC BY-NC 4.0 (code and weights) | Non-commercial only |
| GuideSep v1 | Experimental reference-guided music separation | MIT (code and checkpoint card) | Yes, public download, no token |
| Stable Audio 3 Small-SFX + T5Gemma | Brush: sound effects from a prompt | Stability AI Community License | Open weights, public download, no token; commercial use is limited by a revenue threshold |

Pinned sources, sizes and hashes: `setup/models.json`. Vendored code revisions and notices: `comfy_nodes/StemStudio/NOTICE.md`. Third-party mirrors are pinned by revision and verified by hash.

## Status

Separation with SFC was confirmed by a user on real media. Other adapters, the timeline, SAM Audio and exports are implemented but awaiting wider live acceptance. Quality, VRAM use and long-media behavior are not benchmarked. GuideSep replaces the earlier PromptSep placeholder: PromptSep's public repository contains no runnable model, while GuideSep (same authors) ships a public checkpoint. GuideSep works at 16 kHz mono, so its output is band-limited.

## Development

Node 22+: `npm ci`, then `npm run dev` for the fast loop: the renderer hot-reloads, Electron restarts when files in `electron/` change, and `comfy_nodes/StemStudio` is mirrored into your installed ComfyUI on every save (restart ComfyUI to load Python changes). Close the installed Stem Studio first, since the app allows one instance. Other scripts: `npm run build`, `npm test`. `npm run dist:win` builds `release/Stem-Studio-Setup.exe` and `release/Stem-Studio-Core.exe` (needs the .NET Framework C# compiler). Architecture notes are in `docs/`; agent handoff state is in `docs/HANDOFF.md`.
