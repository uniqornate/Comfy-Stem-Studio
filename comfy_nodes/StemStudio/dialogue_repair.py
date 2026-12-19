"""Non-destructive dialogue replacement. The output always spans the complete input track."""
import json
import math
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from .repair_models import available, files, verify


def speech_ranges(x, rate):
    """Adaptive 20 ms activity gate on separated dialogue. Never run it on a noisy mix."""
    import numpy as np
    hop = max(1, round(rate * .02))
    frames = np.pad(x, (0, -len(x) % hop)).reshape(-1, hop)
    rms = np.sqrt(np.mean(frames ** 2, axis=1))
    floor, loud = np.percentile(rms, [15, 96])
    threshold = max(.00025, .032 * loud, min(.24 * loud, 3 * floor))
    active = np.flatnonzero(rms > threshold)
    if not len(active):
        return []
    groups = np.split(active, np.flatnonzero(np.diff(active) > 20) + 1)
    return [(max(0, (g[0].item() - 9) * hop), min(len(x), (g[-1].item() + 10) * hop))
            for g in groups if len(g) >= 4]


def windows(spans, size, rate):
    runs = []
    for a, b in spans:
        start, end = max(0, a - round(.25 * rate)), min(size, b + round(.25 * rate))
        if runs and start <= runs[-1][1]:
            runs[-1] = (runs[-1][0], end)
        else:
            runs.append((start, end))
    result = []
    for a, b in runs:
        overlap = 0
        while a < b:
            end = min(b, a + 12 * rate)
            result.append((a, end, overlap))
            if end == b:
                break
            overlap = rate // 2
            a = end - overlap
    return result


def clarity(raw, dialogue, rate, mode):
    from scipy.signal import butter, sosfiltfilt

    def band(x, low, high):
        high = min(high, rate * .48)
        if low >= high:
            return 0
        return sosfiltfilt(butter(2, [low, high], fs=rate, btype='bandpass', output='sos'), x)
    if mode == 'preserve':
        x = dialogue + .58 * band(raw - dialogue, 115, 6600)
        return x - .28 * band(x, 190, 540) + .32 * band(x, 2150, 6200) + .14 * band(x, 6400, 11500)
    if mode == 'restore':
        return band(raw, 74, 20000) - .24 * band(raw, 220, 550) + .46 * band(raw, 2050, 6400) + .20 * band(raw, 6200, 11200)
    return raw


def replace(mix, dialogue, voice, spans, rate, strength):
    import numpy as np
    if len(voice) != len(dialogue) or not np.isfinite(voice).all():
        raise ValueError('Invalid repair length or samples.')
    out = mix.copy()
    changed = False
    for start, end in spans:
        d, v = dialogue[start:end], voice[start:end]
        rms = float(np.sqrt(np.mean(v ** 2)))
        if rms < 1e-6 or np.max(np.abs(d)) < 1e-6:
            continue
        gain = min(1.04 * np.sqrt(np.mean(d ** 2)) / rms, .87 / np.max(np.abs(v)))
        w = np.full(len(v), strength, dtype=np.float32)
        fade = min(len(w) // 2, round(.12 * rate))
        if fade:
            w[:fade] *= np.sin(np.linspace(0, np.pi / 2, fade)) ** 2
            w[-fade:] = w[:fade][::-1]
        # Same correction for both channels. Limit just the delta, never normalize the whole mix.
        base = mix[..., start:end]
        delta = w * (v * gain - d)
        room_up = np.maximum(0., .999 - base.max(axis=0))
        room_down = np.minimum(0., -.999 - base.min(axis=0))
        out[..., start:end] += np.clip(delta, room_down, room_up)
        changed = True
    if not changed:
        raise ValueError('No usable voice returned. Select a spoken line and try again.')
    return out


def worker(mode, signal, rate, spans, assets):
    import numpy as np
    import comfy.model_management as mm
    from comfy.utils import ProgressBar
    device = 'cpu'
    if mode == 'restore' and mm.get_torch_device().type == 'cuda':
        mm.unload_all_models()
        mm.soft_empty_cache()
        device = str(mm.get_torch_device())
    with tempfile.TemporaryDirectory(prefix='stem-dialogue-') as directory:
        root = Path(directory)
        for path, _, digest, _ in assets:
            if path.suffix in ('.py', '.whl'):
                # Never import code directly out of a mutable models directory.
                copy = root / path.name
                shutil.copyfile(path, copy)
                verify(copy, digest)
            elif path.suffix in ('.pt', '.onnx'):
                verify(path, digest)
        work = windows(spans, len(signal), rate)
        np.save(root / 'input.npy', signal)
        args = dict(mode=mode, windows=work, rate=rate, device=device, weights=str(assets[0][0].resolve()))
        (root / 'job.json').write_text(json.dumps(args), encoding='utf-8')
        progress = ProgressBar(len(work))
        with (root / 'worker.log').open('wb') as log:
            proc = subprocess.Popen([sys.executable, '-I', str(Path(__file__).with_name('repair_worker.py')), directory],
                                    cwd=root, stdout=log, stderr=log, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            try:
                done = 0
                while proc.poll() is None:
                    mm.throw_exception_if_processing_interrupted()
                    time.sleep(.2)
                    try:
                        count = int((root / 'progress').read_text())
                        if count > done:
                            progress.update(count - done)
                            done = count
                    except (OSError, ValueError):
                        pass
                if proc.returncode:
                    raise RuntimeError('Dialogue Repair failed: ' + (root / 'worker.log').read_text(encoding='utf-8', errors='replace')[-1400:])
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()
        return np.load(root / 'result.npy')


def regenerate(video, start, dialogue, rate, words, keep_voice, keep_timing):
    import nodes
    import torch
    import torch.nn.functional as F
    from comfy.nested_tensor import NestedTensor
    from comfy_extras.nodes_audio import VAEEncodeAudio, vae_decode_audio
    from comfy_extras.nodes_minimax_h3 import MiniMaxH3ReferenceToVideo, temporal_shape
    from .video_clip import clip_frames
    from scipy.signal import resample_poly
    duration = len(dialogue) / rate
    frames = clip_frames(video, start, duration, fps=24, max_side=640, container_clock=True)
    count, _, _ = temporal_shape(max(124, math.ceil(duration * 24)))
    if len(frames) < count:
        frames = torch.cat([frames, frames[-1:].expand(count - len(frames), -1, -1, -1)])
    height, width = frames.shape[1:3]
    scale = 640 / max(height, width)
    height, width = (max(64, 32 * round(n * scale / 32)) for n in (height, width))
    images = F.interpolate(frames.movedim(-1, 1), size=(height, width), mode='bilinear', align_corners=False).movedim(1, -1)
    vvae = nodes.VAELoader().load_vae('minimax_h3_video_vae_fp16.safetensors')[0]
    avae = nodes.VAELoader().load_vae('minimax_h3_audio_vae_fp32.safetensors')[0]
    clip = nodes.CLIPLoader().load_clip('qwen3vl_32b_minimax_h3_int8_convrot.safetensors', type='minimax')[0]
    wave = torch.from_numpy(dialogue).view(1, 1, -1).repeat(1, 2, 1)
    ref = {'waveform': wave, 'sample_rate': rate}
    instruction = 'Match the voice, accent and delivery of <Audio 1>.' if keep_voice else ''
    prompt = (f'[Duration: {count / 24:.2f} seconds]\n[Scene]\n{instruction}\n[Dialogue]\n<d>{words}</d>\n'
              '[Sound]\nClear dry dialogue. Speak the exact words once, synchronized with the lips. No music, ambience or effects.')
    result = MiniMaxH3ReferenceToVideo.execute(clip, prompt, width, height, count, audio_vae=avae,
                                             ref_audios={'ref_audio_0': ref} if keep_voice else None)
    positive, latent = result[0], result[1]
    v, a = latent['samples'].tensors
    encoded = vvae.encode(images).to(v)
    if encoded.ndim == 4:
        encoded = encoded.unsqueeze(0)
    if encoded.shape != v.shape:
        raise ValueError('H3 video latent size mismatch. Update ComfyUI.')
    if keep_timing:
        guide = VAEEncodeAudio.execute(avae, ref)[0]['samples'].to(a)
        a[..., :min(a.shape[-1], guide.shape[-1])] = guide[..., :a.shape[-1]]
    latent['samples'] = NestedTensor((encoded, a))
    latent['noise_mask'] = NestedTensor((torch.zeros_like(v[:, :1]), torch.ones_like(a[:, :1])))
    model = nodes.UNETLoader().load_unet('minimax_h3_ref2va_pruned_int8_convrot.safetensors', 'default')[0]
    samples = nodes.common_ksampler(model, 138031, 20, 1., 'res_multistep', 'simple', positive, positive,
                                    latent, denoise=.42 if keep_timing else 1.)[0]
    decoded = vae_decode_audio(avae, samples)
    audio = decoded['waveform'][0].float().cpu().mean(0).numpy()
    return resample_poly(audio, rate, decoded['sample_rate'])[:len(dialogue)]


class StemStudioDialogueRepair:
    RETURN_TYPES = ('AUDIO',)
    FUNCTION = 'repair'
    CATEGORY = 'Stem Studio'

    @classmethod
    def INPUT_TYPES(cls):
        return {'required': {'audio': ('AUDIO',), 'mode': (['restore', 'preserve', 'regenerate'],),
                             'start': ('FLOAT', {'min': 0., 'max': 864000., 'default': 0.}),
                             'end': ('FLOAT', {'min': 0., 'max': 864000., 'default': 5.}),
                             'strength': ('FLOAT', {'min': .01, 'max': 1., 'default': 1.}),
                             'isolate': ('BOOLEAN', {'default': False}),
                             'auto_regions': ('BOOLEAN', {'default': True})},
                'optional': {'video': ('VIDEO',), 'video_offset': ('FLOAT', {'min': 0., 'max': 864000., 'default': 0.}),
                             'words': ('STRING', {'multiline': True}),
                             'keep_voice': ('BOOLEAN', {'default': True}), 'keep_timing': ('BOOLEAN', {'default': True})}}

    def repair(self, audio, mode, start, end, strength, isolate, auto_regions,
               video=None, words='', keep_voice=True, keep_timing=True, video_offset=0.):
        import torch
        import numpy as np
        from scipy.signal import resample_poly
        rate = int(audio['sample_rate'])
        wave = audio['waveform']
        if wave.ndim != 3 or wave.shape[0] != 1 or rate < 8000 or not 0 < strength <= 1 or not 0 <= start < end <= 864000:
            raise ValueError('Invalid audio or dialogue interval.')
        a, b = round(start * rate), min(round(end * rate), wave.shape[-1])
        if b - a < .25 * rate:
            raise ValueError('Select at least 0.25 s of speech.')
        if not torch.isfinite(wave).all():
            raise ValueError('Invalid input samples.')
        if mode == 'regenerate' and (video is None or not words.strip() or len(words) > 1000 or end - start > 15):
            raise ValueError('H3 requires video, one transcript and a selection up to 15 s.')
        assets = list(files(mode, isolate))
        if not all(map(available, assets)):
            raise ValueError('Download the missing files in Dialogue Repair before running.')
        original = wave.detach().float().cpu()
        segment = original[0, :, a:b]
        mix = segment.numpy()
        mono = mix.mean(axis=0)
        dialogue = mono
        if isolate:
            from .extra_nodes import separate_alternative
            speech = separate_alternative({'waveform': segment.unsqueeze(0), 'sample_rate': rate}, 'bandit', 8)[0]
            dialogue = resample_poly(speech['waveform'][0, 0].cpu().numpy(), rate, speech['sample_rate'])[:len(mono)]
            dialogue = np.pad(dialogue, (0, len(mono) - len(dialogue)))
        spans = speech_ranges(dialogue, rate) if auto_regions and mode != 'regenerate' else [(0, len(dialogue))]
        if not spans or not np.isfinite(dialogue).all() or np.max(np.abs(dialogue)) < 1e-6:
            raise ValueError('No speech detected. Select a spoken line or turn off automatic regions.')
        if mode == 'regenerate':
            raw = regenerate(video, start + video_offset, dialogue, rate, words.strip(), keep_voice, keep_timing)
        else:
            raw = worker(mode, mono if mode == 'preserve' else dialogue, rate, spans, assets)
        voice = clarity(raw, dialogue, rate, mode)
        out = original.clone()
        out[0, :, a:b] = torch.from_numpy(replace(mix, dialogue, voice, spans, rate, strength))
        return ({'waveform': out, 'sample_rate': rate},)
