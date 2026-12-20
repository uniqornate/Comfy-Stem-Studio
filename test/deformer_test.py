"""Offline DeFormer adapter checks. No checkpoint download, live server or trained network."""
import hashlib
import importlib
import json
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

try:
    import torch
except ImportError:
    torch = None

ROOT = Path(__file__).resolve().parents[1]
package = types.ModuleType('DeFormerFixture')
package.__path__ = [str(ROOT / 'comfy_nodes/StemStudio')]
sys.modules[package.__name__] = package
adapter = importlib.import_module('DeFormerFixture.deformer_nodes')


class DeFormerTests(unittest.TestCase):
    def test_manifest_and_node_match(self):
        node = adapter.StemStudioDeFormer
        self.assertEqual(len(node.RETURN_TYPES), 12)
        self.assertEqual(node.RETURN_NAMES, ('drums', 'bass', 'vocals', 'piano', 'ac_guitar', 'e_guitar',
                                             'wind', 'pitched_perc', 'keys', 'sitar', 'sfx', 'strings'))
        extra = ROOT / 'setup/extra-models.json'
        if extra.is_file():
            data = json.loads(extra.read_text(encoding='utf-8'))
        else:
            data = {p['id']: p for p in json.loads((ROOT / 'setup/models.json').read_text(encoding='utf-8'))['packs']}
        for name, pin in adapter.CHECKPOINTS.items():
            spec = data[name]
            entry, = spec['files']
            self.assertEqual((entry['size'], entry.get('sha256', entry.get('hash'))), pin)
            self.assertEqual((Path(spec.get('folder', '')) / entry['path']).as_posix(), f'deformer/{name}.pt')
            self.assertTrue(entry['url'].startswith('https://huggingface.co/facebook/DeFormer/resolve/'))

    def test_missing_variant_and_tampering(self):
        with tempfile.TemporaryDirectory() as folder, patch('DeFormerFixture.extra_nodes.model_root', return_value=Path(folder)):
            with self.assertRaises(ValueError):
                adapter.model_path('../file')
            self.assertEqual(adapter.available_models(), [])
            path = adapter.model_path('deformer_s')
            path.parent.mkdir()
            path.write_bytes(b'test')
            with patch.dict(adapter.CHECKPOINTS, {'deformer_s': (4, hashlib.sha256(b'test').hexdigest())}):
                self.assertEqual(adapter.available_models(), ['deformer_s'])
                adapter.verify(path, 'deformer_s')
                path.write_bytes(b'bad!')
                with self.assertRaisesRegex(ValueError, 'SHA-256'):
                    adapter.verify(path, 'deformer_s')

    @unittest.skipIf(torch is None, 'Torch unavailable')
    def test_official_overlap_padding_order_and_cancel(self):
        upstream = importlib.import_module('DeFormerFixture.vendor_extra.deformer.model')
        self.assertEqual(upstream.SLOT_NAMES, adapter.OUTPUTS)

        class Fixture(torch.nn.Module):
            cfg = types.SimpleNamespace(sources=list(upstream.SLOT_NAMES), sample_rate=44100,
                                        audio_channels=2, segment_samples=256)

            def __init__(self):
                super().__init__()
                self.anchor = torch.nn.Parameter(torch.zeros(1))

            def forward(self, value):
                return torch.stack([value * (i + 1) for i in range(12)], dim=1)

        for rate, channels, frames in [(44100, 2, 81), (44100, 2, 713), (48000, 1, 829)]:
            net = Fixture()
            wave = torch.linspace(-.1, .1, frames).repeat(1, channels, 1)
            if channels == 2:
                wave[:, 1].neg_()
            source = {'waveform': wave, 'sample_rate': rate}
            total, steps, checks = [], [], []

            def progress(n):
                total.append(n)
                return types.SimpleNamespace(update=steps.append)

            tracks = adapter.separate(source, net, progress, lambda: checks.append(1))
            self.assertEqual(len(tracks), 12)
            self.assertEqual(total, [len(checks)])
            self.assertEqual(sum(steps), len(checks))
            for i, item in enumerate(tracks):
                self.assertEqual(item['sample_rate'], rate)
                self.assertEqual(item['waveform'].shape, (1, 2, frames))
                expected = wave if rate == 44100 else tracks[0]['waveform']
                torch.testing.assert_close(item['waveform'], expected * (i + 1), atol=1e-5, rtol=1e-5)
            with self.assertRaises(InterruptedError):
                adapter.separate(source, net, progress, unittest.mock.Mock(side_effect=InterruptedError))
            self.assertFalse(net._forward_hooks or net._forward_pre_hooks)


if __name__ == '__main__':
    unittest.main()
