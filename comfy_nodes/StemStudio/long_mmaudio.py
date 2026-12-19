"""Bounded MMAudio sampling for video Brush regions. Only one frame batch is live."""
import math
from .video_clip import clip_frames

RATE = 44100
WINDOW = 8
OVERLAP = 1


def windows(samples):
    """Absolute sample boundaries. Spread the last partial hop over all windows."""
    overlap = RATE * OVERLAP
    count = max(1, math.ceil((samples - overlap) / (RATE * WINDOW - overlap)))
    for i in range(count):
        start = round(i * (samples - overlap) / count)
        end = round((i + 1) * (samples - overlap) / count) + overlap
        yield start, end


def join_chunk(output, chunk, start, end):
    import torch
    overlap = OVERLAP * RATE if start else 0
    part = chunk[..., :end-start]
    if part.shape[-1] != end-start or not torch.isfinite(part).all():
        raise ValueError('MMAudio returned a short or invalid segment.')
    if overlap:
        old = output[..., start:start+overlap]
        new = part[..., :overlap]
        # Limit gain correction to 3 dB. Never normalize a quiet gap into a loud event.
        left, right = old.square().mean().sqrt(), new.square().mean().sqrt()
        if min(left, right) > 0.003:
            part = part * (left / right).clamp(0.708, 1.412)
            new = part[..., :overlap]
        # Choose a quieter part of the shared second to avoid doubling transients.
        energy = (old.square() + new.square()).reshape(-1, 10, RATE // 10).mean((0, 2))
        slot = min(range(2, 7), key=lambda i: (float(energy[i:i+2].sum()), abs(i-4)))
        t = (torch.arange(overlap, dtype=part.dtype) / (RATE // 10) - slot).div(2).clamp(0, 1)
        angle = (0.5 - 0.5 * torch.cos(math.pi * t)) * (math.pi / 2)
        a, b = angle.cos(), angle.sin()
        # Correlated signals otherwise gain 3 dB at the middle of an equal-power fade.
        corr = ((old * new).mean() / (left * right).clamp_min(1e-9)).clamp(0, 1)
        old.copy_((old * a + new * b) / (1 + 2 * corr * a * b).sqrt())
    output[..., start+overlap:end] = part[..., overlap:]


class StemStudioMMAudioLong:
    @classmethod
    def INPUT_TYPES(cls):
        return {'required': {
            'video': ('VIDEO',), 'mmaudio_model': ('MMAUDIO_MODEL',),
            'feature_utils': ('MMAUDIO_FEATUREUTILS',),
            'start_seconds': ('FLOAT', {'min': 0, 'max': 864000, 'default': 0}),
            'duration': ('FLOAT', {'min': 12, 'max': 864000, 'default': 16}),
            'seed': ('INT', {'min': 0, 'max': 2**32, 'default': 0}),
            'prompt': ('STRING', {'multiline': True}),
        }}

    RETURN_TYPES = ('AUDIO',)
    FUNCTION = 'render'
    CATEGORY = 'Stem Studio'

    def render(self, video, mmaudio_model, feature_utils, start_seconds, duration, seed, prompt):
        import torch
        import comfy.model_management as mm
        from comfy.utils import ProgressBar
        from nodes import NODE_CLASS_MAPPINGS
        sampler = NODE_CLASS_MAPPINGS['MMAudioSampler']()
        samples = round(duration * RATE)
        spans = list(windows(samples))
        bar = ProgressBar(len(spans))
        output = None
        try:
            for start, end in spans:
                mm.throw_exception_if_processing_interrupted()
                # Round up to a whole 25 fps frame; trim the audio back to exact samples.
                seconds = math.ceil((end - start) * 25 / RATE) / 25
                frames = clip_frames(video, start_seconds + start / RATE, seconds)
                audio, = sampler.sample(mmaudio_model=mmaudio_model, feature_utils=feature_utils,
                    seed=seed, prompt=prompt, duration=seconds, steps=25, cfg=4.5,
                    negative_prompt='', mask_away_clip=False, force_offload=False, images=frames)
                del frames
                if audio['sample_rate'] != RATE:
                    raise ValueError('Choose the 44 kHz MMAudio model.')
                chunk = audio['waveform'].detach().float().cpu()
                if output is None:
                    output = chunk.new_zeros((*chunk.shape[:-1], samples))
                join_chunk(output, chunk, start, end)
                bar.update(1)
            output.div_(output.abs().amax().clamp_min(1))
            return ({'waveform': output, 'sample_rate': RATE},)
        finally:
            mmaudio_model.to(mm.unet_offload_device())
            feature_utils.to(mm.unet_offload_device())
            mm.soft_empty_cache()
