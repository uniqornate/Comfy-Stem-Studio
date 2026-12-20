import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stemWorkflow } from '../electron/separation.mjs';
import { musicCapability, checkMusic, musicSpec } from '../electron/music.mjs';
import { preferences } from '../src/workspace-preferences.mjs';

test('DeFormer is distinct from HTDemucs, and keeps all 12 stereo ports in source order', async () => {
  assert.equal(preferences(JSON.stringify({ model: 'deformer' })).model, 'deformer');
  const channels = ['drums', 'bass', 'vocals', 'piano', 'ac_guitar', 'e_guitar', 'wind', 'pitched_perc', 'keys', 'sitar', 'sfx', 'strings'];
  const manifest = JSON.parse(await readFile(new URL('../setup/models.json', import.meta.url)));
  for (const musicModel of ['deformer_m', 'deformer_s']) {
    const status = musicCapability({ StemStudioDeFormer: { input: { required: { model: [[musicModel]] } } } });
    checkMusic(status, musicModel);
    assert.throws(() => checkMusic(status, musicModel === 'deformer_m' ? 'deformer_s' : 'deformer_m'), /Download/);
    assert.throws(() => checkMusic({ music: true, musicModel: true }, musicModel), /integration/);
    const spec = musicSpec(musicModel);
    const pack = manifest.packs ? manifest.packs.find(item => item.id === musicModel) : manifest[musicModel];
    const [file] = pack.files;
    assert.equal(file.url, spec.files[0].url);
    assert.equal(file.size, spec.files[0].size);
    assert.equal(file.hash || file.sha256, spec.files[0].sha256);
    const opts = { mode: 'music', musicModel, outputPrefix: 'StemStudio/test/job' };
    const graph = stemWorkflow(opts);
    assert.equal(graph['2'].class_type, 'StemStudioDeFormer');
    assert.equal(graph['2'].inputs.model, musicModel);
    assert.equal(Object.values(graph).filter(n => n.class_type === 'SaveAudio').length, 12);
    const range = stemWorkflow({ ...opts, range: { start: 2, end: 6 } });
    const chunk = stemWorkflow({ ...opts, chunkRange: { start: 4, end: 9 } });
    assert.equal(chunk['1'].class_type, 'StemStudioLoadAudioRange');
    channels.forEach((name, i) => {
      const port = String(10 + i);
      assert.deepEqual(graph[port].inputs.audio, ['2', i]);
      assert.equal(graph[port].inputs.filename_prefix, 'StemStudio/test/job/' + name);
      assert.deepEqual(range[port].inputs.audio, ['r' + port, 0]);
      assert.deepEqual(range['r' + port].inputs.audio, ['2', i]);
      assert.deepEqual(chunk[port].inputs.audio, ['2', i]);
    });
  }
  assert.throws(() => stemWorkflow({ mode: 'music', musicModel: 'toString' }), /Unknown/);
  assert.equal(stemWorkflow({ mode: 'music' })['2'].class_type, 'StemStudioMusicSeparate');
});
