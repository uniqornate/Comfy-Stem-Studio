"""Short-lived worker. Only verified runtime wheels are unpacked into the job's private directory."""
import json
import sys
import zipfile
from pathlib import Path


def extract(wheel, root, restore):
    with zipfile.ZipFile(wheel) as archive:
        for info in archive.infolist():
            name = info.filename
            if info.is_dir() or not name.startswith(('resemble_enhance/', 'onnxruntime/')):
                continue
            target = root / name
            if not target.resolve().is_relative_to(root.resolve()):
                raise ValueError('Unexpected archive member.')
            data = archive.read(info)
            if restore and name.endswith('.py'):
                # Inference only. Avoid importing the training stack, loggers and plotting libraries.
                text = data.decode('utf-8')
                for line in ('import matplotlib.pyplot as plt', 'import pandas as pd', 'from omegaconf import OmegaConf',
                             'from rich.console import Console', 'from rich.panel import Panel', 'from rich.table import Table',
                             'console = Console()', 'from ..utils.distributed import global_leader_only',
                             'from ..utils.train_loop import TrainLoop', '    @global_leader_only',
                             '        logger.info(f"{self.summarize()}")'):
                    text = text.replace(line + '\n', '\n')
                text = text.replace('loop = TrainLoop.get_running_loop()', 'loop = None')
                if name.endswith('/denoiser/inference.py'):
                    text = text.replace('from .train import', 'from .denoiser import')
                data = text.encode()
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)


def restorer(weights, device):
    import torch
    from resemble_enhance.enhancer.enhancer import Enhancer, HParams
    from resemble_enhance.inference import inference
    torch.manual_seed(45)
    # Inference parameters from enhancer_stage2, no training data paths or YAML deserialization.
    hp = HParams(lcfm_training_mode='cfm', lcfm_z_scale=6, gan_training_start_step=None)
    model = Enhancer(hp)
    model.load_state_dict(torch.load(weights, map_location='cpu', weights_only=True)['module'])
    model.eval().to(device)
    model.configurate_(nfe=96, solver='midpoint', lambd=0.10, tau=0.5)

    @torch.inference_mode()
    def restore(x, rate):
        y, sr = inference(model, torch.from_numpy(x), rate, device)
        return y.cpu().numpy(), sr
    return restore


def preserver(weights):
    import onnxruntime as ort
    from reuse_driver import ReuseOnnx
    from scipy.signal import resample_poly
    options = ort.SessionOptions()
    options.intra_op_num_threads = 8
    session = ort.InferenceSession(str(weights), options, providers=['CPUExecutionProvider'])
    model = ReuseOnnx(session)
    return lambda x, rate: (model.enhance(resample_poly(x, 16000, rate)), 16000)


def main(root):
    import numpy as np
    from scipy.signal import resample_poly
    args = json.loads((root / 'job.json').read_text(encoding='utf-8'))
    restore = args['mode'] == 'restore'
    runtime = root / 'runtime'
    runtime.mkdir()
    for asset in root.glob('*.whl'):
        extract(asset, runtime, restore)
    if not restore:
        (runtime / 'reuse_driver.py').write_bytes((root / 'reuse_driver.py').read_bytes())
    sys.path.insert(0, str(runtime))
    convert = restorer(args['weights'], args['device']) if restore else preserver(args['weights'])
    rate = args['rate']
    signal = np.load(root / 'input.npy', mmap_mode='r')
    # Each region has context. For continuous speech, blend adjacent predictions in the overlap.
    result = np.zeros(len(signal), dtype=np.float32)
    for index, (start, end, overlap) in enumerate(args['windows']):
        x = signal[start:end].copy()
        padded = np.pad(x, (0, max(0, rate - len(x))))
        y, sr = convert(padded, rate)
        y = resample_poly(y, rate, sr)[:len(x)]
        if len(y) < len(x) - rate // 20 or not np.isfinite(y).all():
            raise ValueError('Invalid repair output.')
        y = np.pad(y, (0, len(x) - len(y)))
        if overlap:
            fade = np.sin(np.linspace(0, np.pi / 2, overlap)) ** 2
            y[:overlap] = result[start:start + overlap] * (1 - fade) + y[:overlap] * fade
        result[start:end] = y
        (root / 'progress').write_text(str(index + 1))
    np.save(root / 'result.npy', result)


if __name__ == '__main__':
    main(Path(sys.argv[1]))
