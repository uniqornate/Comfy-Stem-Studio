from pathlib import Path
import unittest, types, importlib, sys
import torch

base = Path(__file__).resolve().parents[1] / 'comfy_nodes/StemStudio'
pkg = types.ModuleType('long_brush_fixture')
pkg.__path__ = [str(base)]
sys.modules[pkg.__name__] = pkg
brush = importlib.import_module('long_brush_fixture.long_mmaudio')


class LongVideoBrush(unittest.TestCase):
    def test_clock(self):
        for seconds in [12.001, 13, 15, 15.001, 30.187, 301.71, 7200.01]:
            n = round(seconds * brush.RATE)
            spans = list(brush.windows(n))
            self.assertEqual((spans[0][0], spans[-1][1]), (0, n))
            self.assertTrue(all(0 < b-a <= brush.RATE * 8 for a, b in spans))
            for prior, current in zip(spans, spans[1:]):
                self.assertEqual(prior[1] - current[0], brush.RATE)

    def test_constant_signal_and_silence(self):
        for value in [0.0, 0.2]:
            n = 13 * brush.RATE
            out = torch.zeros(1, 1, n)
            for start, end in brush.windows(n):
                brush.join_chunk(out, torch.full((1, 1, end-start+128), value), start, end)
            self.assertTrue(torch.allclose(out, torch.full_like(out, value), atol=1e-6))

    def test_invalid_segments(self):
        for chunk in [torch.zeros(1, 1, 9), torch.full((1, 1, 10), float('nan'))]:
            with self.assertRaises(ValueError):
                brush.join_chunk(torch.zeros(1, 1, 10), chunk, 0, 10)


if __name__ == '__main__':
    unittest.main()
