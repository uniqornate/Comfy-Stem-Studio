"""Meta DeFormer music separation. All model imports and file reads are deferred until use."""
from hashlib import sha256
from math import ceil
from pathlib import Path

OUTPUTS = ('drums', 'bass', 'vocals', 'piano', 'ac_guitar', 'e_guitar',
           'wind', 'pitched_perc', 'keys', 'sitar', 'sfx', 'strings')
CHECKPOINTS = {
    'deformer_m': (610106807, '71e7349625f591af13ecfb2a6dee3411f80609be7066bb278826ef0952d6f7ae'),
    'deformer_s': (184163829, 'b29e871046261030f0d8a589d7d5f6db57b5779897cd9c0c4ede0c9f18dd2718'),
}


def model_path(model):
    from .extra_nodes import model_root
    if model not in CHECKPOINTS:
        raise ValueError('Choose DeFormer-M or DeFormer-S in Stem Studio and download it first.')
    return Path(model_root()) / 'deformer' / (model + '.pt')


def available_models():
    try:
        return [name for name, (size, _) in CHECKPOINTS.items()
                if (path := model_path(name)).is_file() and path.stat().st_size == size]
    except (OSError, ValueError, KeyError, ImportError):
        return []


def verify(path, model):
    size, expected = CHECKPOINTS[model]
    if not path.is_file() or path.stat().st_size != size:
        raise ValueError(f'Missing or incomplete {model}. Download it in the 12-Stem panel.')
    digest = sha256()
    with path.open('rb') as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b''):
            digest.update(block)
    if digest.hexdigest() != expected:
        raise ValueError(f'{model} failed SHA-256 verification. Move the file aside and download it again.')


def separate(audio, net, progress, interrupted):
    import torch
    from .vendor_extra.deformer.inference import Separator
    wave, rate = audio['waveform'], audio['sample_rate']
    if (wave.ndim != 3 or wave.shape[0] != 1 or wave.shape[1] not in (1, 2)
            or not wave.shape[-1] or not isinstance(rate, int) or rate <= 0
            or not torch.isfinite(wave).all()):
        raise ValueError('DeFormer needs one non-empty, finite mono or stereo source.')
    if tuple(net.cfg.sources) != OUTPUTS:
        raise ValueError('Unexpected DeFormer checkpoint channel order.')
    stereo = wave[0].detach().float().cpu().expand(2, -1)
    separator = Separator(net, overlap=0.5, batch_size=1)
    samples = ceil(wave.shape[-1] * net.cfg.sample_rate / rate)
    bar = progress(len(separator._window_starts(samples)))
    # The official separator invokes the model once per window. Keep the
    # upstream overlap-add, padding and input-rate restoration intact.
    def check_cancel(*_):
        interrupted()

    def step(*_):
        bar.update(1)

    before = net.register_forward_pre_hook(check_cancel)
    after = net.register_forward_hook(step)
    try:
        with torch.inference_mode():
            signals = separator.separate(stereo, rate)
    finally:
        before.remove()
        after.remove()
    stems = []
    for name in OUTPUTS:
        signal = signals[name]
        if signal.shape != stereo.shape or not torch.isfinite(signal).all():
            raise RuntimeError(f'DeFormer returned invalid audio for {name}.')
        stems.append({'waveform': signal.unsqueeze(0), 'sample_rate': rate})
    return tuple(stems)


class StemStudioDeFormer:
    @classmethod
    def INPUT_TYPES(cls):
        return {'required': {'audio': ('AUDIO',), 'model': (available_models() or ['Model not installed'],)}}

    RETURN_TYPES = ('AUDIO',) * len(OUTPUTS)
    RETURN_NAMES = OUTPUTS
    FUNCTION = 'run'
    CATEGORY = 'Stem Studio'

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float('nan')

    def run(self, audio, model):
        import comfy.model_management as mm
        from comfy.utils import ProgressBar
        from .vendor_extra.deformer.inference import load_model
        path = model_path(model)
        verify(path, model)
        device = mm.get_torch_device()
        mm.unload_all_models()
        mm.soft_empty_cache()
        net = None
        try:
            net = load_model(path, device=device)
            return separate(audio, net, ProgressBar, mm.throw_exception_if_processing_interrupted)
        finally:
            del net
            mm.soft_empty_cache()
