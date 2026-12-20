# /// script
# requires-python = ">=3.10"
# dependencies = ["mcp==1.30.0", "httpx>=0.27,<1"]
# ///
"""Local stdio MCP server for either Stem Studio backend. Run separately via uv."""
from __future__ import annotations

import json
import os
import re
import tempfile
from pathlib import Path
from typing import Annotated, Any, Literal
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations
from pydantic import BaseModel, ConfigDict, Field

mcp = FastMCP("Stem Studio", log_level="WARNING", instructions=(
    "Use stem_status and stem_media first. Process only user-selected media. "
    "Jobs are asynchronous. Save job_id, check stem_job, then use stem_collect. "
    "Ask the user before downloading weights or running an expensive job."
))
READ = ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=False)
WRITE = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=False, openWorldHint=False)
Video = {".mp4", ".mkv", ".mov", ".m4v", ".webm"}
Media = Video | {".wav", ".flac", ".mp3", ".aac", ".m4a", ".opus", ".mka", ".ogg"}
Seconds = Annotated[float, Field(ge=0, le=864000, allow_inf_nan=False)]
Gain = Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)]
Mode = Literal["restore", "preserve", "regenerate"]
Text = Annotated[str, Field(min_length=1, max_length=1000)]
WORK = Path(os.environ.get("STEM_STUDIO_WORKSPACE") or Path.home() / "StemStudio-MCP").expanduser().resolve()
BASE = os.environ.get("STEM_STUDIO_URL", "http://127.0.0.1:8188").rstrip("/")


def connect():
    url = urlsplit(BASE)
    if (url.scheme != "http" or url.hostname not in ("localhost", "127.0.0.1", "::1")
            or url.username is not None or url.password is not None or url.path or url.query or url.fragment):
        raise ValueError("STEM_STUDIO_URL must be a local ComfyUI HTTP origin.")
    port = url.port or 80
    host = "[::1]" if url.hostname == "::1" else "127.0.0.1"
    return httpx.Client(base_url=f"http://{host}:{port}", trust_env=False, follow_redirects=False,
                        timeout=httpx.Timeout(120, connect=5))


def folder(name):
    path = WORK / name
    path.mkdir(parents=True, exist_ok=True)
    if path.resolve() != path:
        raise ValueError("Workspace subdirectories must not be links.")
    return path


def local_file(name, extensions=Media):
    root = folder("input")
    if (not name or "\\" in name or ":" in name or "\0" in name or ".." in Path(name).parts
            or Path(name).is_absolute() or Path(name).suffix.lower() not in extensions):
        raise ValueError("Use a relative media filename under input, with forward slashes.")
    path = root / name
    if (path.resolve() != path or not path.is_relative_to(root) or not path.is_file()
            or not 0 < path.stat().st_size <= 32 * 1024**3):
        raise ValueError("Missing, empty, linked or oversized input (32 GiB limit).")
    return path


def request(api, route, data=None, *, method=None, content=None):
    try:
        response = api.request(method or ("GET" if data is None else "POST"), route, json=data, content=content)
    except httpx.HTTPError as exc:
        raise RuntimeError(f"Local ComfyUI request failed on {route}: {type(exc).__name__}") from None
    try:
        body = response.json()
    except ValueError:
        raise ValueError(f"Expected ComfyUI JSON on {route}, HTTP {response.status_code}.") from None
    if not isinstance(body, dict) or not response.is_success or body.get("error"):
        reason = body.get("error") if isinstance(body, dict) else None
        if isinstance(reason, dict):
            reason = reason.get("message")
        raise ValueError(f"{route} HTTP {response.status_code}: {str(reason or 'Check Stem Studio installation')[:240]}")
    return body


def checked_id(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9a-f]{32}", value):
        raise ValueError("Expected a Stem Studio job or transfer ID.")
    return value


def upload(api, path):
    size = path.stat().st_size
    session = request(api, "/stemstudio/media/init", {"name": path.name, "size": size})
    token = checked_id(session["token"])
    route = f"/stemstudio/media/{token}"
    try:
        chunk_size = min(int(session["chunkBytes"]), 8 << 20)
        if chunk_size <= 0:
            raise ValueError("Invalid transfer size.")
        with path.open("rb") as source:
            index = 0
            while block := source.read(chunk_size):
                request(api, f"{route}/{index}", method="PUT", content=block)
                index += 1
        result = request(api, f"{route}/complete", {})
        name = token + path.suffix.lower()
        if result.get("name") != name or result.get("subfolder") != "StemStudio/inbox":
            raise ValueError("Unexpected input reference.")
        return "StemStudio/inbox/" + name
    except Exception:
        try:
            request(api, route, method="DELETE")
        except Exception:
            pass
        raise


def info(api, name):
    return request(api, "/object_info/" + name).get(name, {})


def choices(api, name, field):
    spec = info(api, name).get("input", {}).get("required", {}).get(field, [])
    if spec and isinstance(spec[0], list):
        return spec[0]
    return spec[1].get("options", []) if len(spec) >= 2 and isinstance(spec[1], dict) else []


def node(kind, **inputs):
    return {"class_type": kind, "inputs": inputs}


def submit(api, graph, labels, *, video=False, pad=None):
    job = uuid4().hex
    prefix = "StemStudio/MCP/" + job
    outputs = {}
    for i, label in enumerate(labels):
        key = str(100 + i)
        outputs[key] = label
        opts = {"filename_prefix": prefix + "/" + label}
        if video:
            graph[key] = node("SaveVideo", video=["2", 0], format="mp4", **{"format.codec": "auto"}, **opts)
        else:
            audio = ["2", i]
            if pad is not None:
                graph[str(40 + i)] = node("StemStudioRestoreRange", audio=audio, reference=["1", 0], start_seconds=pad)
                audio = [str(40 + i), 0]
            graph[key] = node("SaveAudio", audio=audio, **opts)
    record = folder(".jobs") / f"{job}.json"
    result = request(api, "/prompt", {"prompt": graph, "client_id": "stemstudio-" + job})
    prompt = result["prompt_id"]
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,100}", prompt):
        raise ValueError("Unexpected ComfyUI prompt ID.")
    with record.open("x", encoding="utf-8") as f:
        json.dump({"prompt": prompt, "outputs": outputs, "base": BASE, "video": video}, f)
    return {"job_id": job, "state": "submitted", "expected": labels, "output_folder": prefix}


def record_for(job):
    file = folder(".jobs") / (checked_id(job) + ".json")
    if file.resolve() != file or not file.is_file():
        raise ValueError("Unknown job in this workspace.")
    record = json.loads(file.read_text(encoding="utf-8"))
    if record.get("base") != BASE or not re.fullmatch(r"[a-zA-Z0-9_-]{1,100}", record["prompt"]):
        raise ValueError("This job belongs to a different engine or has an invalid ID.")
    return record


def history(api, job):
    record = record_for(job)
    prompt = record["prompt"]
    result = request(api, "/history/" + prompt).get(prompt)
    if not result:
        queue = request(api, "/queue")
        for kind in ("running", "pending"):
            if any(len(item) > 1 and item[1] == prompt for item in queue.get("queue_" + kind, [])):
                return {"state": kind}
        return {"state": "unknown", "message": "Job is absent from the queue and history. Check ComfyUI output."}
    status = result.get("status", {})
    if status.get("status_str") == "error" or status.get("completed") is False:
        for kind, detail in reversed(status.get("messages", [])):
            if kind == "execution_interrupted":
                return {"state": "cancelled"}
            if kind == "execution_error":
                return {"state": "failed", "message": str(detail.get("exception_message", "Execution failed"))[:350]}
        return {"state": "failed"}
    results = {}
    for key, label in record["outputs"].items():
        slots = result.get("outputs", {}).get(key, {})
        ext = ".mp4" if record["video"] else ".flac"
        for entry in slots.get("audio", []) + slots.get("images", []) + slots.get("videos", []):
            name = entry.get("filename", "")
            sub = entry.get("subfolder", "").replace("\\", "/")
            if (entry.get("type") == "output" and sub == f"StemStudio/MCP/{job}"
                    and re.fullmatch(re.escape(label) + r"_[0-9]+_?" + re.escape(ext), name)):
                results[label] = {"filename": name, "subfolder": sub, "type": "output"}
                break
        if label not in results:
            raise ValueError("Expected output is missing or outside this Stem Studio job.")
    return {"state": "complete", "outputs": results}


@mcp.tool(annotations=READ)
def stem_status() -> dict[str, Any]:
    """Discover installed separators, six- and twelve-stem music, node capabilities and local folders."""
    with connect() as api:
        available = choices(api, "StemStudioSeparate", "model")
        music = choices(api, "StemStudioMusicSeparate", "model")
        deformer = choices(api, "StemStudioDeFormer", "model")
        nodes = {name: bool(info(api, "StemStudio" + name)) for name in
                 ["DialogueRepair", "SAM", "GuideSep", "MMAudioLong", "Video", "Extract"]}
    return {"input": str(folder("input")), "output": str(folder("output")),
            "separators": [s for s in available if s in ("bandit", "mrx", "sfc")],
            "music6": "htdemucs_6s" in music, "nodes": nodes,
            "deformer": [s for s in deformer if s in ("deformer_m", "deformer_s")],
            "note": "Node availability alone does not confirm optional models are installed."}


@mcp.tool(annotations=READ)
def stem_media(subfolder: str = "", offset: Annotated[int, Field(ge=0)] = 0) -> dict[str, Any]:
    """List up to 100 files and folders under the configured input folder. Use relative paths."""
    root = folder("input")
    path = root / subfolder
    if ("\\" in subfolder or ":" in subfolder or Path(subfolder).is_absolute() or ".." in Path(subfolder).parts
            or path.resolve() != path or not path.is_relative_to(root) or not path.is_dir()):
        raise ValueError("Choose a subfolder of input.")
    entries = []
    for item in sorted(path.iterdir()):
        if item.resolve() != item or item.name.startswith("."):
            continue
        if item.is_dir() or (item.is_file() and item.suffix.lower() in Media):
            entries.append({"name": item.relative_to(root).as_posix(), "bytes": None if item.is_dir() else item.stat().st_size})
    return {"input": str(root), "count": len(entries), "items": entries[offset:offset + 100]}


def model_state(api, mode, isolate, download=False):
    return request(api, "/stemstudio/repair", {"action": "download" if download else "status",
                                                "mode": mode, "isolate": isolate})


@mcp.tool(annotations=READ)
def stem_repair_status(mode: Mode = "restore", isolate: bool = True) -> dict[str, Any]:
    """Check missing bytes and download progress. Include BandIt by setting isolate for a mix."""
    with connect() as api:
        return model_state(api, mode, isolate)


@mcp.tool(annotations=ToolAnnotations(readOnlyHint=False, destructiveHint=False, openWorldHint=True))
def stem_download_repair(mode: Mode, confirm: Literal[True], isolate: bool = True) -> dict[str, Any]:
    """Download missing weights ONLY with user approval and STEM_STUDIO_DOWNLOADS=1. Check size first."""
    if os.getenv("STEM_STUDIO_DOWNLOADS") != "1" or confirm is not True:
        raise ValueError("Downloads disabled. Use Dialogue Repair in the app or enable STEM_STUDIO_DOWNLOADS=1.")
    with connect() as api:
        return model_state(api, mode, isolate, True)


@mcp.tool(annotations=WRITE)
def stem_separate(source: str, model: Literal["bandit", "sfc", "mrx", "music6", "deformer_m", "deformer_s"] = "bandit") -> dict[str, Any]:
    """Queue dialogue, music and effects separation or 6/12 music stems. DeFormer is non-commercial."""
    path = local_file(source)
    with connect() as api:
        deformer = model in ("deformer_m", "deformer_s")
        music = model == "music6"
        kind = "StemStudioDeFormer" if deformer else "StemStudioMusicSeparate" if music else "StemStudioSeparate"
        chosen = "htdemucs_6s" if music else model
        if chosen not in choices(api, kind, "model"):
            raise ValueError("Install this separator in Stem Studio first, then refresh ComfyUI.")
        labels = ["vocals", "drums", "bass", "guitar", "piano", "other"] if music else ["dialogue", "music", "effects"]
        if deformer:
            labels = ["drums", "bass", "vocals", "piano", "ac_guitar", "e_guitar",
                      "wind", "pitched_perc", "keys", "sitar", "sfx", "strings"]
        graph = {"1": node("LoadAudio", audio=upload(api, path)),
                 "2": node(kind, audio=["1", 0], model=chosen, **({} if music or deformer else {"segment_seconds": 12}))}
        return submit(api, graph, labels)


@mcp.tool(annotations=WRITE)
def stem_repair(source: str, mode: Mode = "restore", start: Seconds = 0, end: Seconds | None = None,
                isolate: bool = True, strength: Annotated[float, Field(ge=.01, le=1, allow_inf_nan=False)] = 1,
                auto_regions: bool = True, words: str = "", keep_voice: bool = True, keep_timing: bool = True) -> dict[str, Any]:
    """Repair an audio/video soundtrack, returning full-length audio. Times in seconds, end omitted = track end.
    Use isolate for mixed audio. Experimental regenerate requires a video, a transcript and at most 15 seconds."""
    path = local_file(source, Video if mode == "regenerate" else Media)
    end = 864000 if end is None else end
    if end - start < .25:
        raise ValueError("Choose at least 0.25 seconds.")
    if mode == "regenerate" and (not 1 <= len(words.strip()) <= 1000 or end - start > 15):
        raise ValueError("Provide one line and an explicit range up to 15 seconds.")
    with connect() as api:
        state = model_state(api, mode, isolate)
        if not state.get("ready"):
            raise ValueError(f"Missing {state.get('bytes')} bytes. Check stem_repair_status before downloading.")
        source_ref = upload(api, path)
        opts = {}
        graph = {"1": node("LoadAudio", audio=source_ref)}
        if mode == "regenerate":
            graph["6"] = node("LoadVideo", file=source_ref)
            opts.update(video=["6", 0], words=words.strip(), keep_voice=keep_voice, keep_timing=keep_timing)
        graph["2"] = node("StemStudioDialogueRepair", audio=["1", 0], mode=mode, start=start, end=end,
                          isolate=isolate, strength=strength, auto_regions=auto_regions and mode != "regenerate", **opts)
        return submit(api, graph, ["repair"])



@mcp.tool(annotations=READ)
def stem_targets(search: str = "") -> dict[str, Any]:
    """Find exact USS sound labels, using a case-insensitive substring."""
    with connect() as api:
        labels = choices(api, "StemStudioExtract", "target")
    return {"labels": [x for x in labels if x not in ("All", "USS models not installed") and search.casefold() in x.casefold()]}


@mcp.tool(annotations=WRITE)
def stem_extract(source: str, method: Literal["uss", "sam", "guidesep"], target: str = "",
                 reference: str = "", threshold: Gain = .1, start: Seconds = 0, end: Seconds | None = None) -> dict[str, Any]:
    """Extract target and remainder. USS takes a stem_targets label, SAM a text description, GuideSep a reference filename.
    Optional start and end are seconds. A selection is padded to the original duration."""
    path = local_file(source)
    if (end is None and start) or (end is not None and end <= start):
        raise ValueError("Provide both selection boundaries in order.")
    if method != "guidesep" and not 1 <= len(target.strip()) <= 1000:
        raise ValueError("Give a short target description.")
    graph = {}
    audio = ["1", 0]
    if end is not None:
        graph["3"] = node("StemStudioAudioRange", audio=audio, start_seconds=start, end_seconds=end)
        audio = ["3", 0]
    with connect() as api:
        if method == "uss":
            if target in ("All", "USS models not installed") or target not in choices(api, "StemStudioExtract", "target"):
                raise ValueError("Use one exact label returned by stem_targets.")
            graph["2"] = node("StemStudioExtract", audio=audio, target=target, threshold=threshold)
        elif method == "sam":
            graph["2"] = node("StemStudioSAM", audio=audio, description=target.strip())
        else:
            graph["8"] = node("LoadAudio", audio=upload(api, local_file(reference)))
            graph["2"] = node("StemStudioGuideSep", audio=audio, reference=["8", 0], steps=8)
        graph["1"] = node("LoadAudio", audio=upload(api, path))
        return submit(api, graph, ["target", "remainder"], pad=start if end is not None else None)


@mcp.tool(annotations=WRITE)
def stem_sound_for_video(source: str, prompt: Text, duration: Annotated[float, Field(ge=1, le=864000, allow_inf_nan=False)],
                         start: Seconds = 0, seed: Annotated[int, Field(ge=0, le=4294967295)] = 0) -> dict[str, Any]:
    """Queue video-guided MMAudio in seconds. Requires the optional MMAudio installation.
    Returns audio for the requested region. Long regions automatically use overlapping windows."""
    path = local_file(source, Video)
    if not prompt.strip() or start + duration > 864000:
        raise ValueError("Provide a description and valid video region.")
    with connect() as api:
        model = "mmaudio_large_44k_v2_fp16.safetensors"
        if model not in choices(api, "MMAudioModelLoader", "mmaudio_model"):
            raise ValueError("Prepare MMAudio in the Brush dialog first.")
        graph = {"6": node("LoadVideo", file=upload(api, path)),
                 "20": node("MMAudioModelLoader", mmaudio_model=model, base_precision="fp16"),
                 "21": node("MMAudioFeatureUtilsLoader", vae_model="mmaudio_vae_44k_fp16.safetensors",
                            synchformer_model="mmaudio_synchformer_fp16.safetensors",
                            clip_model="apple_DFN5B-CLIP-ViT-H-14-384_fp16.safetensors", mode="44k", precision="fp16")}
        opts = dict(mmaudio_model=["20", 0], feature_utils=["21", 0], prompt=prompt, seed=seed, duration=duration)
        if duration > 12:
            graph["2"] = node("StemStudioMMAudioLong", video=["6", 0], start_seconds=start, **opts)
        else:
            graph["22"] = node("StemStudioVideoClip", video=["6", 0], start_seconds=start, seconds=duration)
            graph["2"] = node("MMAudioSampler", images=["22", 0], steps=25, cfg=4.5, negative_prompt="",
                              mask_away_clip=False, force_offload=True, **opts)
        return submit(api, graph, ["brush"])


class Track(BaseModel):
    model_config = ConfigDict(extra="forbid")
    file: str
    level: Gain = 1
    pan: Annotated[float, Field(ge=-1, le=1, allow_inf_nan=False)] = 0


@mcp.tool(annotations=WRITE)
def stem_export_video(source: str, tracks: Annotated[list[Track], Field(min_length=1, max_length=32)],
                      mode: Literal["mix", "tracks"] = "mix") -> dict[str, Any]:
    """Remux source picture with replacement FLAC tracks from input. Mix levels 0..1 and pan -1..1.
    Use stem_collect with as_input=true for previous results. Source audio is replaced, no picture re-encode."""
    path = local_file(source, Video)
    audio = [local_file(track.file, {".flac"}) for track in tracks]
    with connect() as api:
        graph = {"1": node("LoadVideo", file=upload(api, path))}
        previous = {}
        for i, (item, track) in enumerate(zip(audio, tracks), 10):
            graph[str(i)] = node("StemStudioVideoTrack", file=upload(api, item), label=item.stem[:120],
                                 mute=False, solo=False, level=track.level, pan=track.pan, **previous)
            previous = {"previous": [str(i), 0]}
        graph["2"] = node("StemStudioVideo", video=["1", 0], tracks=previous["previous"], mode=mode)
        return submit(api, graph, ["mix"], video=True)


@mcp.tool(annotations=READ)
def stem_job(job_id: str) -> dict[str, Any]:
    """Check one submitted job once. No automatic polling. Returns output names when complete."""
    with connect() as api:
        return history(api, job_id)


@mcp.tool(annotations=ToolAnnotations(readOnlyHint=False, destructiveHint=True, openWorldHint=False))
def stem_cancel(job_id: str) -> dict[str, Any]:
    """Request cancellation of one MCP job. Requires recent ComfyUI. Never interrupts the entire queue."""
    prompt = record_for(job_id)["prompt"]
    with connect() as api:
        return request(api, "/api/jobs/" + prompt + "/cancel", {})


@mcp.tool(annotations=WRITE)
def stem_collect(job_id: str, as_input: bool = False) -> dict[str, Any]:
    """Copy completed outputs to output/<job_id>. With as_input, put them in input/<job_id> to reuse.
    Never overwrites files. Only this workspace's recorded jobs are accessible."""
    with connect() as api:
        job = history(api, job_id)
        if job["state"] != "complete":
            return job
        root = folder("input" if as_input else "output")
        dest = root / job_id
        dest.mkdir(exist_ok=True)
        if dest.resolve() != dest:
            raise ValueError("Linked result folder.")
        files = {}
        for label, entry in job["outputs"].items():
            target = dest / entry["filename"]
            if target.resolve() != target or target.parent != dest:
                raise ValueError("Invalid result path.")
            if not target.exists():
                with tempfile.NamedTemporaryFile(dir=dest, delete=False) as stream:
                    tmp = Path(stream.name)
                try:
                    with api.stream("GET", "/view", params=entry) as response:
                        response.raise_for_status()
                        with tmp.open("wb") as f:
                            for block in response.iter_bytes(1 << 20):
                                f.write(block)
                    with tmp.open("rb") as f:
                        header = f.read(12)
                    if (target.suffix == ".flac" and header[:4] != b"fLaC") or (
                            target.suffix == ".mp4" and header[4:8] != b"ftyp"):
                        raise ValueError("Invalid media returned by ComfyUI.")
                    os.link(tmp, target)
                finally:
                    tmp.unlink(missing_ok=True)
            if not target.is_file():
                raise ValueError("Output location is occupied.")
            files[label] = target.relative_to(root).as_posix()
        return {"state": "complete", "root": str(root), "files": files}


if __name__ == "__main__":
    mcp.run(transport="stdio")
