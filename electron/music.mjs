// Music separators share the same graph layout. Older music jobs default to HTDemucs.
import { join } from 'node:path';
import { normalizeEndpoint } from './connection.mjs';

export const MUSIC_MODEL = 'htdemucs_6s';
export const MUSIC_FOLDER = 'htdemucs-6s';
export const MUSIC_FILES = [{ path: 'htdemucs_6s.th', name: 'HTDemucs 6-stem', url: 'https://dl.fbaipublicfiles.com/demucs/hybrid_transformer/5c90dfd2-34c22ccb.th', size: 54996327, sha256: '34c22ccb381c6f9fdbf324f04e1e2fe21aaaf293f5ded163a162697ff9a02ddd' }];
// Node output order, with the channel names and the output node each one is saved by.
export const MUSIC_CHANNELS = [['vocals', 'Vocals'], ['drums', 'Drums'], ['bass', 'Bass'], ['guitar', 'Guitar'], ['piano', 'Piano'], ['other', 'Other']].map(([key, label], index) => ({ key, label, node: String(10 + index) }));
export const DEFORMER_CHANNELS = [
  ['drums', 'Drums'], ['bass', 'Bass'], ['vocals', 'Vocals'], ['piano', 'Piano'],
  ['ac_guitar', 'Acoustic guitar'], ['e_guitar', 'Electric guitar'], ['wind', 'Wind'],
  ['pitched_perc', 'Pitched percussion'], ['keys', 'Keys'], ['sitar', 'Sitar'], ['sfx', 'SFX'], ['strings', 'Strings'],
].map(([key, label], index) => ({ key, label, node: String(10 + index) }));

const base = 'https://huggingface.co/facebook/DeFormer/resolve/5e8783ca563f997dc697bc10c0241a1e42d63ee7/';
function deformer(model, name, size, sha256) {
  const path = model + '.pt';
  return { model, node: 'StemStudioDeFormer', folder: 'deformer', channels: DEFORMER_CHANNELS,
    label: name + ' · 12 stems', files: [{ path, name, url: base + path, size, sha256 }] };
}
export const MUSIC_SPECS = {
  music6: { model: MUSIC_MODEL, node: 'StemStudioMusicSeparate', folder: MUSIC_FOLDER, channels: MUSIC_CHANNELS, label: 'Music · 6 stems', files: MUSIC_FILES },
  deformer_m: deformer('deformer_m', 'DeFormer-M', 610106807, '71e7349625f591af13ecfb2a6dee3411f80609be7066bb278826ef0952d6f7ae'),
  deformer_s: deformer('deformer_s', 'DeFormer-S', 184163829, 'b29e871046261030f0d8a589d7d5f6db57b5779897cd9c0c4ede0c9f18dd2718'),
};

export function musicSpec(id = 'music6') {
  if (typeof id !== 'string' || !Object.hasOwn(MUSIC_SPECS, id)) throw Error('Unknown music separator.');
  return MUSIC_SPECS[id];
}
export function musicFolder(profile, id) {
  const endpoint = new URL(normalizeEndpoint(profile.comfyUrl));
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) || !profile.installation) throw Error('The music model needs the selected local ComfyUI folder.');
  return join(profile.installation, 'models', 'audio_separation', musicSpec(id).folder);
}
export function musicGraph(id) {
  const spec = musicSpec(id);
  const graph = { '1': { class_type: 'LoadAudio', inputs: { audio: '' } }, '2': { class_type: spec.node, inputs: { audio: ['1', 0], model: spec.model } } };
  spec.channels.forEach((channel, index) => { graph[channel.node] = { class_type: 'SaveAudio', inputs: { audio: ['2', index], filename_prefix: 'StemStudio/' + channel.key } }; });
  return graph;
}
function listed(node, model) {
  const field = node?.input?.required?.model;
  const choices = Array.isArray(field?.[0]) ? field[0] : field?.[1]?.options;
  return Array.isArray(choices) && choices.includes(model);
}
export function musicCapability(nodes) {
  const music = nodes.StemStudioMusicSeparate, deformer = nodes.StemStudioDeFormer;
  return { music: !!music, musicModel: listed(music, MUSIC_MODEL),
    ...(deformer ? { deformerModels: ['deformer_m', 'deformer_s'].filter(id => listed(deformer, id)) } : {}) };
}
export function checkMusic(status, id = 'music6') {
  const spec = musicSpec(id);
  const legacy = id === 'music6';
  if (legacy ? !status.music : !status.deformerModels) throw Error('Music stems need the updated Stem Studio integration. Update it and restart ComfyUI.');
  if (legacy ? !status.musicModel : !status.deformerModels.includes(id)) throw Error('Download the ' + spec.files[0].name + ' music model first.');
}
