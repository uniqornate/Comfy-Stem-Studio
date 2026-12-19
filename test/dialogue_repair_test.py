"""Offline fixtures. No server, weights, audio device or GPU required."""
import hashlib
import importlib
import io
import sys
import tempfile
import threading
import types
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

pkg = types.ModuleType('repair_fixture')
pkg.__path__ = [str(Path(__file__).resolve().parents[1] / 'comfy_nodes/StemStudio')]
sys.modules[pkg.__name__] = pkg
repair = importlib.import_module('repair_fixture.dialogue_repair')
models = importlib.import_module('repair_fixture.repair_models')


class Repair(unittest.TestCase):
    def test_activity_and_join(self):
        x = np.zeros(36000)
        self.assertEqual(repair.speech_ranges(x, 1000), [])
        x[1000:2000] = .2
        x[3000:35000] = .3
        spans = repair.speech_ranges(x, 1000)
        self.assertEqual(len(spans), 2)
        runs = repair.windows(spans, len(x), 1000)
        self.assertTrue(all(b-a <= 12000 for a,b,_ in runs))
        self.assertEqual(runs[1][2], 0)
        self.assertEqual(runs[-2][1] - runs[-1][0], 500)
        self.assertEqual(runs[-1][2], 500)

    def test_mix_bed_and_strength(self):
        v = np.sin(np.arange(32000)/16) * .15
        d = np.cos(np.arange(32000)/14) * .15
        source = np.stack((d + .1, d - .05))
        spans = [(2000, 15000)]
        wet = repair.replace(source, d, v, spans, 16000, 1.)
        half = repair.replace(source, d, v, spans, 16000, .5)
        np.testing.assert_array_equal(source[:, :2001], wet[:, :2001])
        np.testing.assert_array_equal(source[:, 14999:], wet[:, 14999:])
        np.testing.assert_allclose(wet[0]-wet[1], source[0]-source[1], atol=1e-7)
        np.testing.assert_allclose(half, (wet+source)/2, atol=1e-7)
        self.assertGreater(np.max(abs(wet-source)), .05)
        with self.assertRaises(ValueError):
            repair.replace(source, d, np.zeros_like(v), spans, 16000, 1.)

    def test_restore_graph_preserves_full_duration(self):
        import torch
        wave = torch.sin(torch.arange(48000)/6)[None, None] * .2
        original = wave.clone()
        with patch.object(repair, 'files', return_value=[]), patch.object(repair, 'worker', side_effect=lambda m,x,*_: -x):
            out = repair.StemStudioDialogueRepair().repair({'waveform': wave, 'sample_rate': 16000},
                'restore', 1., 2., 1., False, False)[0]['waveform']
        self.assertTrue(torch.equal(wave, original))
        self.assertTrue(torch.equal(out[..., :16000], original[..., :16000]))
        self.assertTrue(torch.equal(out[..., 32000:], original[..., 32000:]))
        self.assertFalse(torch.equal(out, original))

    def test_resume_and_integrity(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'model'
            part = path.with_suffix('.repair-part')
            part.write_bytes(b'ab')
            asset = (path, 4, hashlib.sha256(b'abcd').hexdigest(), 'https://example.org/test')
            response = io.BytesIO(b'cd')
            response.status, response.headers = 206, {'Content-Range': 'bytes 2-3/4'}
            with patch.object(models, 'urlopen', return_value=response) as request:
                models.fetch(asset, threading.Event(), lambda *_: None)
                self.assertEqual(request.call_args.args[0].headers['Range'], 'bytes=2-')
                self.assertEqual(path.read_bytes(), b'abcd')
                models.fetch(asset, threading.Event(), lambda *_: None)
                self.assertEqual(request.call_count, 1)
            path.unlink()
            part.write_bytes(b'fake')
            with self.assertRaises(ValueError):
                models.fetch(asset, threading.Event(), lambda *_: None)
            self.assertFalse(path.exists() or part.exists())

    def test_on_demand_model_sets(self):
        with patch('repair_fixture.extra_nodes.model_root', return_value=Path('fixtures')):
            assets = list(models.files('restore', False))
            self.assertEqual([a[1] for a in assets], [713176232, 57051])
            self.assertEqual(list(models.files('restore', True))[-1][1], 446680129)
            with self.assertRaises(ValueError):
                list(models.files('../../invalid', True))


if __name__ == '__main__':
    unittest.main()
