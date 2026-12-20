# /// script
# requires-python = ">=3.10"
# dependencies = ["mcp==1.30.0", "httpx>=0.27,<1"]
# ///
"""Run with uv run --script test/mcp_offline.py. No ComfyUI, GPU or user files."""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import anyio
import httpx
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "comfy_nodes/StemStudio"))
import stem_studio_mcp as studio


class MCPTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        for name, value in [("WORK", root), ("BASE", "http://127.0.0.1:8188")]:
            prop = patch.object(studio, name, value)
            prop.start()
            self.addCleanup(prop.stop)
        for name in ["track.flac", "source.mp4", "guide.wav"]:
            (studio.folder("input") / name).write_bytes(b"abcdefgh")
        self.uploads = {}
        self.graphs = {}
        self.methods = []
        self.state = "complete"

    def call(self, request):
        path = request.url.path
        self.methods.append(path)
        data = json.loads(request.content) if request.headers.get("content-type") == "application/json" else {}
        response = {}
        if path.startswith("/object_info/"):
            name = path.rsplit("/", 1)[1]
            response = {name: {"input": {"required": {
                "target": [["All", "Dog", "Cat"]], "mmaudio_model": [["mmaudio_large_44k_v2_fp16.safetensors"]],
                "model": [["bandit", "mrx", "sfc", "htdemucs_6s", "deformer_m", "deformer_s"]]}}}}
        elif path == "/stemstudio/repair":
            response = {"ready": self.state != "missing", "bytes": 125, "action": data["action"]}
        elif path == "/stemstudio/media/init":
            token = uuid4().hex
            self.uploads[token] = [Path(data["name"]).suffix, bytearray()]
            response = {"token": token, "chunkBytes": 3}
        elif path.startswith("/stemstudio/media/"):
            token, index = path.split("/")[-2:]
            ext, raw = self.uploads[token]
            if index == "complete":
                self.assertEqual(raw, b"abcdefgh")
                response = {"name": token + ext, "subfolder": "StemStudio/inbox"}
            else:
                raw.extend(request.content)
        elif path == "/prompt":
            prompt_id = str(uuid4())
            graph = data["prompt"]
            self.graphs[prompt_id] = graph
            response = {"prompt_id": prompt_id}
        elif path.startswith("/history/"):
            prompt = path.split("/")[-1]
            if self.state == "failed":
                response = {prompt: {"status": {"status_str": "error", "messages": [
                    ["execution_error", {"exception_message": "test failure", "traceback": "private"}]]}}}
            elif self.state != "running":
                out = {}
                for key, item in self.graphs[prompt].items():
                    if item["class_type"].startswith("Save"):
                        video = item["class_type"] == "SaveVideo"
                        base, label = item["inputs"]["filename_prefix"].rsplit("/", 1)
                        out[key] = {"images" if video else "audio": [{
                            "filename": label + ("_00001_.mp4" if video else "_00001.flac"),
                            "subfolder": base if self.state != "bad" else "../outside", "type": "output"}]}
                response = {prompt: {"outputs": out, "status": {"completed": True}}}
        elif path == "/queue":
            response = {"queue_running": [[1, next(iter(self.graphs)), "private"]]}
        elif path == "/view":
            return httpx.Response(200, content=b"fLaCtest" if request.url.params["filename"].endswith(".flac")
                                  else b"\x00\x00\x00\x18ftypisom")
        elif path.endswith("/cancel"):
            response = {"cancelled": True}
        else:
            self.fail("Unexpected route " + path)
        return httpx.Response(200, json=response)

    def api(self):
        return patch.object(studio, "connect", lambda: httpx.Client(
            base_url=studio.BASE, transport=httpx.MockTransport(self.call)))

    def test_separate_collect_and_video(self):
        with self.api():
            self.assertEqual(studio.stem_status()["separators"], ["bandit", "mrx", "sfc"])
            self.assertEqual(studio.stem_media()["count"], 3)
            self.assertEqual(studio.stem_status()["deformer"], ["deformer_m", "deformer_s"])
            for model in ["bandit", "mrx", "sfc", "music6", "deformer_m", "deformer_s"]:
                job = studio.stem_separate("source.mp4", model)["job_id"]
                files = studio.stem_collect(job, True)["files"]
                self.assertEqual(len(files), 12 if model.startswith("deformer") else 6 if model == "music6" else 3)
                if model.startswith("deformer"):
                    self.assertIn("ac_guitar", files)
                    self.assertIn("strings", files)
                self.assertEqual(files, studio.stem_collect(job, True)["files"])
            job = studio.stem_export_video("source.mp4", [studio.Track(file="track.flac", level=.5)])["job_id"]
            self.assertTrue(studio.stem_collect(job)["files"]["mix"].endswith(".mp4"))

    def test_repair(self):
        with self.api(), patch.dict(os.environ, {"STEM_STUDIO_DOWNLOADS": "0"}):
            with self.assertRaises(ValueError):
                studio.stem_download_repair("restore", True)
            self.state = "missing"
            with self.assertRaises(ValueError):
                studio.stem_repair("source.mp4")
            self.assertFalse(self.uploads)
            self.state = "complete"
            for mode in ["restore", "preserve", "regenerate"]:
                studio.stem_repair("source.mp4", mode, 1, 5, words="Test")
                graph = list(self.graphs.values())[-1]
                self.assertEqual(graph["2"]["class_type"], "StemStudioDialogueRepair")
                self.assertEqual("6" in graph, mode == "regenerate")
            with self.assertRaises(ValueError):
                studio.stem_repair("source.mp4", "regenerate", 0, 16, words="Test")
            with patch.dict(os.environ, {"STEM_STUDIO_DOWNLOADS": "1"}):
                self.assertEqual(studio.stem_download_repair("restore", True)["action"], "download")

    def test_extract_and_brush(self):
        with self.api():
            self.assertEqual(studio.stem_targets("og"), {"labels": ["Dog"]})
            for method in ["sam", "guidesep", "uss"]:
                studio.stem_extract("source.mp4", method, "Dog", "guide.wav", start=1, end=2)
                graph = list(self.graphs.values())[-1]
                self.assertEqual(graph["101"]["inputs"]["audio"], ["41", 0])
                self.assertEqual(graph["41"]["inputs"]["audio"], ["2", 1])
            for length in [10, 12, 13, 30]:
                studio.stem_sound_for_video("source.mp4", "test", length)
                graph = list(self.graphs.values())[-1]
                self.assertEqual(graph["2"]["class_type"], "MMAudioSampler" if length <= 12 else "StemStudioMMAudioLong")

    def test_queue_privacy(self):
        with self.api():
            job = studio.stem_separate("source.mp4")["job_id"]
            self.state = "running"
            self.assertEqual(studio.stem_job(job), {"state": "running"})
            self.assertTrue(studio.stem_cancel(job)["cancelled"])
            self.assertEqual(self.methods[-1], "/api/jobs/" + next(iter(self.graphs)) + "/cancel")
            self.state = "failed"
            self.assertEqual(studio.stem_job(job), {"state": "failed", "message": "test failure"})
            self.state = "bad"
            with self.assertRaises(ValueError):
                studio.stem_collect(job)
            with self.assertRaises(ValueError):
                studio.stem_cancel("0" * 32)

    def test_boundaries(self):
        for path in ("../test.mp4", "C:/media/file.mp4", "/etc/passwd", "source.mp4:private", "//host/share/x.wav"):
            with self.assertRaises(ValueError):
                studio.local_file(path)
        for origin in ["https://example.org", "http://user@localhost:8188", "http://127.0.0.1:8188/api"]:
            with patch.object(studio, "BASE", origin), self.assertRaises(ValueError):
                studio.connect()

    def test_stdio_handshake(self):
        async def run():
            params = StdioServerParameters(command=sys.executable, args=["-B", str(Path(studio.__file__))],
                                           env={"STEM_STUDIO_WORKSPACE": str(studio.WORK)})
            async with stdio_client(params) as streams:
                async with ClientSession(*streams) as session:
                    hello = await session.initialize()
                    self.assertEqual(hello.serverInfo.name, "Stem Studio")
                    names = {tool.name for tool in (await session.list_tools()).tools}
                    self.assertEqual(len(names), 13)
                    result = await session.call_tool("stem_media", {})
                    self.assertEqual(result.structuredContent["count"], 3)
                    for name, args in [("stem_job", {"job_id": "../bad"}), ("stem_repair", {"source": "track.flac", "strength": 2}),
                                       ("stem_media", {"subfolder": ".."}), ("stem_download_repair", {"mode": "restore", "confirm": False})]:
                        self.assertTrue((await session.call_tool(name, args)).isError)
        anyio.run(run)


if __name__ == "__main__":
    unittest.main()
