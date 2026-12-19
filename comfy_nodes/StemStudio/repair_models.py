"""Opt-in, loopback-only downloads. No package manager or environment changes."""
import hashlib
import json
import os
import shutil
import sys
import threading
from pathlib import Path
from urllib.request import Request, urlopen

HF = 'https://huggingface.co/'
PYPI = 'https://files.pythonhosted.org/packages/'
H3 = HF + 'Comfy-Org/MiniMax-H3/resolve/4b53a35191437de05370da548e59aeabe2a5a09a/'
REUSE = HF + 'trishtan/re-use-onnx/resolve/32f56f3e5d96773bb14749657aa543d2d1e4468d/'
# Paths relative to ComfyUI/models. No filenames or URLs come from requests.
H3_FILES = {
    'diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors': (20970379616, '9255f52b6677845ad238f20dfaafa94727053694127ab7f255c048f0f9365779'),
    'text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors': (27141342152, 'bc2ced0fbea64757fa9acddccfc0b3f4819d1dcf1da6c124d690d368be283923'),
    'vae/minimax_h3_audio_vae_fp32.safetensors': (605254808, '8e505d95dd1561d47abd43d4238fd40d9bb1ae9e147ed0a4cba778d76ae4db48'),
    'vae/minimax_h3_video_vae_fp16.safetensors': (5207808496, '7c1f131492e7eddacaac9069a61b81bdd39de5cc96561e677c5eab1cdce5e522'),
}
ORT = {
    11: ('07/ff/c797464da311c580ec477077a5c65d7841599a46c35392b5978c0a5ae9a4', 16695880, 'd7e0c45cc5f456ad7805e6dd256a7662736cda9c2fd17becae194eb3c2f6df72'),
    12: ('a9/3e/27039badc39a1b01628b6b40b1ff1bf4a886e6dfb2f311c483606b7c86f7', 16698767, 'efe7456952c243a05a53d5b8732953625144642c2f3989094277f6217f0c0c40'),
    13: ('6f/ee/a776ccc71ba54de3739c20c7c815d9695c55db1d08e2b3c621452676c23f', 16697937, 'c7f9aa98036ba2a47aa041a4a8c6d0a1f7bfe1bde44c131dcd15ce334f2f148d'),
    14: ('da/50/bcc038601b4c044f07925ac11dc04e8ad4bbea87db9b4b3a2ac0823c6ddb', 17123630, '2b08ee990d00ab2ee129c5e039f7339963335a4d76f5bd22bfb4f896ae1cec0a'),
}


def files(mode, isolate):
    from .extra_nodes import model_root
    root = model_root()
    base = root / 'dialogue-repair'
    if mode == 'restore':
        yield (base / 'enhancer.pt', 713176232, 'f9d035f318de3e6d919bc70cf7ad7d32b4fe92ec5cbe0b30029a27f5db07d9d6',
               HF + 'ResembleAI/resemble-enhance/resolve/4e3510ce4a8391159f665903544c5150bee7b2cb/enhancer_stage2/ds/G/default/mp_rank_00_model_states.pt')
        yield (base / 'res-0.0.1.whl', 57051, '9aa565cba75b93e2f82603d72c19aadaf4fc5237ca0babca7dd0853b5bf3432a',
               PYPI + '63/d7/0db22bfabba92bce9ca6ec0f8f86e9510520550076b84011bb307b3c2854/resemble_enhance-0.0.1-py3-none-any.whl')
    elif mode == 'preserve':
        yield base / 'reuse_la.onnx', 40200340, 'b8acc685e52db3072880c3fda8088ab1e4b7ad55a1a81ab16771ee4aabead879', REUSE + 'reuse_la.onnx'
        yield base / 'reuse_driver.py', 6409, '23c1b989a192d787315efdeac7502ec732af60341e0a72d0dc9dc96c85705541', REUSE + 'reuse_driver.py'
        minor = sys.version_info.minor
        if os.name == 'nt' and minor in ORT:
            part, size, digest = ORT[minor]
            name = f'onnxruntime-1.32.0-cp3{minor}-cp3{minor}-win_amd64.whl'
            yield base / name, size, digest, PYPI + part + '/' + name
        else:
            import importlib.metadata as meta
            try:
                if tuple(map(int, meta.version('onnxruntime').split('.')[:2])) < (1, 25):
                    raise ValueError()
            except (meta.PackageNotFoundError, ValueError):
                raise ValueError('Preserve needs ONNX Runtime CPU >=1.25 or Windows x64 Python 3.11 to 3.14.')
    elif mode == 'regenerate':
        import folder_paths
        for name, (size, digest) in H3_FILES.items():
            yield Path(folder_paths.models_dir) / name, size, digest, H3 + name
    else:
        raise ValueError('Unknown repair mode.')
    if isolate:
        rel = 'bandit-v2/checkpoint-multi.ckpt'
        band = json.loads(Path(__file__).with_name('vendor_extra').joinpath('integrity.json').read_text(encoding='utf-8'))[rel]
        yield root / rel, band['size'], band['sha256'], band['url']


def available(item):
    path, size = item[:2]
    return path.is_file() and path.stat().st_size == size


def verify(path, digest, stop=None):
    check = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(4 << 20), b''):
            if stop and stop.is_set():
                raise InterruptedError()
            check.update(block)
    if check.hexdigest() != digest:
        raise ValueError(f'Integrity check failed for {path.name}. Move the damaged file aside and download again.')


def fetch(item, stop, report):
    dest, size, digest, url = item
    if dest.exists():
        if not available(item):
            raise ValueError(f'Existing {dest.name} has an unexpected size. Move it aside before retrying.')
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + '.repair-part')
    offset = tmp.stat().st_size if tmp.exists() else 0
    if offset > size:
        raise ValueError(f'Unexpected partial download size for {dest.name}.')
    if shutil.disk_usage(dest.parent).free < size - offset:
        raise ValueError(f'Insufficient disk space for {dest.name}.')
    if offset < size:
        headers = {'Range': f'bytes={offset}-'} if offset else {}
        with urlopen(Request(url, headers=headers), timeout=40) as response:
            if response.status == 200:
                offset = 0
            elif response.status != 206 or not response.headers.get('Content-Range', '').startswith(f'bytes {offset}-'):
                raise ValueError('Invalid resume response.')
            with tmp.open('ab' if offset else 'wb') as stream:
                for block in iter(lambda: response.read(2 << 20), b''):
                    if stop.is_set():
                        raise InterruptedError()
                    offset += len(block)
                    if offset > size:
                        raise ValueError('Unexpected download length.')
                    stream.write(block)
                    report(offset, dest.name)
    if offset != size:
        raise ValueError('Incomplete download. Retry to resume.')
    report(size, 'Verifying ' + dest.name)
    try:
        verify(tmp, digest, stop)
    except ValueError:
        tmp.unlink(missing_ok=True)
        raise
    if not dest.exists():
        tmp.replace(dest)


_lock = threading.Lock()
_stop = threading.Event()
_state = dict(active=False, message='', progress=0)


def download(items):
    total = sum(x[1] for x in items)
    done = 0
    def report(count, name):
        _state.update(progress=(done + count) / total, message=name)
    try:
        for item in items:
            if _stop.is_set():
                raise InterruptedError()
            fetch(item, _stop, report)
            done += item[1]
        _state.update(message='Ready', progress=1)
    except InterruptedError:
        _state.update(message='Download paused. Download again to resume.')
    except Exception as exc:
        _state.update(message=str(exc)[:240])
    finally:
        _state.update(active=False)


def register():
    from .media_transfer import _denied
    from aiohttp import web
    try:
        from server import PromptServer
    except ImportError:
        return
    server = PromptServer.instance
    if getattr(server, '_stemstudio_repair', False):
        return
    server._stemstudio_repair = True

    @server.routes.post('/stemstudio/repair')
    async def repair(request):
        denied = _denied(request)
        if denied is not None:
            return denied
        try:
            if request.content_type != 'application/json':
                raise ValueError('Expected JSON.')
            data = await request.json()
            if not isinstance(data, dict) or data.get('action') not in ('status', 'download', 'cancel'):
                raise ValueError('Invalid request.')
            mode, isolate = data.get('mode'), data.get('isolate') is True
            if mode == 'regenerate':
                import importlib.util
                if importlib.util.find_spec('comfy_extras.nodes_minimax_h3') is None:
                    raise ValueError('Update ComfyUI for MiniMax H3 support before downloading.')
            items = list(files(mode, isolate))
            with _lock:
                missing = [item for item in items if not available(item)]
                if data['action'] == 'cancel' and _state['active']:
                    _stop.set()
                if data['action'] == 'download' and missing and not _state['active']:
                    _stop.clear()
                    _state.update(active=True, message='Preparing download…', progress=0, mode=mode, isolate=isolate)
                    threading.Thread(target=download, args=(missing,), daemon=True).start()
                state = _state.copy()
                if not state['active'] and (state.get('mode'), state.get('isolate')) != (mode, isolate):
                    state.update(message='', progress=0)
            return web.json_response(dict(**state, ready=not missing, bytes=sum(item[1] for item in missing)))
        except (ValueError, OSError, KeyError, TypeError, ImportError) as exc:
            return web.json_response(dict(error=str(exc)[:240]))
