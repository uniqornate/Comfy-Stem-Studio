# Use Stem Studio from an MCP client

This optional [stdio MCP server](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) uses the local ComfyUI backend installed by either edition. It runs as a child process of the MCP client and opens no listening port. The app and timeline can stay closed. Jobs create new files and do not edit an open project, change mixer settings or control the GUI.

## Connect

1. Install either edition, finish local ComfyUI setup and restart ComfyUI after updating the nodes. Keep the engine running. If you use both editions, update the existing NodePack as well. The desktop installer defers to it.
2. Install [uv](https://docs.astral.sh/uv/getting-started/installation/) on the machine running your MCP client. The first start needs network access to cache the MCP SDK and its dependencies in an isolated environment. ComfyUI's Python packages are unaffected.
3. Locate `stem_studio_mcp.py`. In a source checkout it is under `comfy_nodes/StemStudio/`. In the desktop installation it is under `resources/comfy_nodes/StemStudio/` beside the app. The GitHub release also provides the same standalone script.
4. Add a local stdio server in your client, with the following example settings. Change the script path, workspace and port to match your machine. Use an absolute path to `uv` if the client cannot find it.

```json
{
  "mcpServers": {
    "stem-studio": {
      "command": "uv",
      "args": ["run", "--script", "C:/Tools/StemStudio/stem_studio_mcp.py"],
      "env": {
        "STEM_STUDIO_URL": "http://127.0.0.1:8188",
        "STEM_STUDIO_WORKSPACE": "C:/Media/StemStudio-MCP",
        "STEM_STUDIO_DOWNLOADS": "0"
      }
    }
  }
}
```

For clients using TOML, including Codex, the equivalent definition is

```toml
[mcp_servers.stem-studio]
command = "uv"
args = ["run", "--script", "C:/Tools/StemStudio/stem_studio_mcp.py"]
startup_timeout_sec = 90
tool_timeout_sec = 300

[mcp_servers.stem-studio.env]
STEM_STUDIO_URL = "http://127.0.0.1:8188"
STEM_STUDIO_WORKSPACE = "C:/Media/StemStudio-MCP"
STEM_STUDIO_DOWNLOADS = "0"
```

Restart or reconnect the client. Run `stem_media` to see the input location, then `stem_status` to confirm the backend. Use the direct ComfyUI port. The desktop proxy port is separate. Default storage is `~/StemStudio-MCP`. Keep this folder private and put only approved media in `input/`. Subfolders use forward slashes. Avoid symlinks and use a filesystem that supports hard links for atomic collection.

## Example

> Check the available models. For interview.mp4, repair the mixed soundtrack using Restore with dialogue isolation. Tell me the size before any download. Keep the original file. Save the repaired FLAC and export an MP4 with the original picture. Report the resulting paths.

1. `stem_repair_status` with `{"mode":"restore","isolate":true}` returns readiness and missing bytes. Get missing models from **Dialogue Repair** in the app. For optional agent downloads, enable `STEM_STUDIO_DOWNLOADS=1` in the client, restart it, then authorize `stem_download_repair` with `confirm: true`. This is the only download tool. Model licenses apply.
2. `stem_repair` with `{"source":"interview.mp4","mode":"restore","isolate":true}` submits a fixed graph and returns a `job_id`. Use `isolate: false` for an isolated voice. For a region, give `start` and `end` in seconds. Preserve uses CPU enhancement. Regenerate needs a video, explicit end, a transcript in `words` and at most 15 seconds.
3. `stem_job` with the returned ID checks once. Keep the ID to resume after a client restart. `stem_cancel` uses the per-job cancellation API on recent engines and never falls back to interrupting the global queue.
4. After completion use `stem_collect` with `{"job_id":"…","as_input":true}`. Use the returned `files.repair` relative path in `stem_export_video` as `{"source":"interview.mp4","tracks":[{"file":"JOB_ID/repair_00001.flac","level":1}]}`. Replace the example filename with the actual result.
5. Check the **new** ID, then call `stem_collect` with it to copy the MP4 to `output/<job_id>/`. This preserves the video bitstream with FLAC audio. Some players have limited MP4/FLAC support.

## Other operations

| Tool | Inputs and results |
|---|---|
| `stem_separate` | `source` with `bandit`, `mrx` or `sfc` for three soundtrack stems, `music6` for six music stems, or `deformer_m` / `deformer_s` for twelve stereo music stems. Install the chosen DeFormer variant in **12-Stem** first. Check `stem_status.deformer` for available variants. CC BY-NC 4.0. |
| `stem_targets` | Filter installed USS labels by `search`. |
| `stem_extract` | Choose `uss` with a label, `sam` with text, or `guidesep` with a reference file. Optional time range. Returns target and remainder. |
| `stem_sound_for_video` | Give a video, prompt, start, duration and seed. Requires MMAudio. Outputs region audio, with automatic joins over 12 s. |
| `stem_export_video` | Supply 1 to 32 FLAC tracks from input, with level and pan. Mode `mix` or `tracks`. This replaces the source soundtrack. |

## Boundaries

- The script supports local HTTP only and rejects redirects. It accepts specific audio/video operations and no arbitrary graphs or commands. Approve tool calls in the host. Your client may send tool arguments and results to its own model provider.
- Source files are copied to ComfyUI's StemStudio inbox in chunks. Full-track workflows still decode the whole track in memory. Monitor free RAM, VRAM and disk space, especially for long recordings. Large transfers may need a longer client timeout.
- Jobs write to ComfyUI's `output/StemStudio/MCP/<job_id>/`. The workspace keeps only job references in `.jobs/`. Collection also needs the engine's job history. If history was cleared, use the ComfyUI output folder. Existing results are never overwritten. Remove unneeded copies manually.
- Run `uv run --script test/mcp_offline.py` from the repo root to exercise the SDK handshake, tool contracts, file boundaries, job handling and graph submission using a mock ComfyUI transport.
