/**
 * Speech recognition blocks: Tess form, runner behaviour, and the `/vc` protocol readers.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@tess/compiler';
import { decompileProject } from '../packages/decompiler/src/index.ts';
import { Vm } from '@tess/vm';
import { readFrame, recognized, wavChunk } from '../packages/tessvm/src/web/speech-recognition.ts';

const wrap = (body: string, extra = 'var 들은것 = 0\nvar 소리 = 0\nvar 있음 = 0') => `${extra}
scene "s":
  object "o":
    when start do
${body.split('\n').map((line) => `      ${line}`).join('\n')}
    end
  end
end`;

function blocksOf(source: string) {
  const result = compileProject(source, { path: 'test.tess' });
  assert.deepEqual(result.errors, []);
  const project = result.project as any;
  return { project, script: JSON.parse(project.objects[0].script)[0].slice(1) };
}

/** A recognizer stand-in that answers when told to. */
function fakeRecognizer(answer: string | Error = '안녕하세요') {
  const asked: Array<{ language: string; ms: number; timed: boolean }> = [];
  const pending: Array<() => void> = [];
  let stops = 0;
  return {
    asked,
    get stops() { return stops; },
    answerAll() { for (const done of pending.splice(0)) done(); },
    recognize(language: string, ms: number, timed: boolean) {
      asked.push({ language, ms, timed });
      return new Promise<string>((resolve, reject) => {
        pending.push(() => (answer instanceof Error ? reject(answer) : resolve(answer)));
      });
    },
    hasMicrophone: () => Promise.resolve(true),
    volume: () => Promise.resolve(42),
    stop() { stops += 1; },
  };
}

async function settle(vm: Vm, frames = 4) {
  for (let i = 0; i < frames; i += 1) {
    vm.tick();
    await Promise.resolve();
    await Promise.resolve();
  }
}

function runWith(source: string, recognizer: unknown): Vm {
  const result = compileProject(source, { path: 'test.tess' });
  assert.ok(result.project, result.errors[0]?.message);
  const vm = new Vm({ renderer: null, audio: null, recognizer: recognizer as never });
  vm.load(result.project as never);
  vm.start();
  return vm;
}

const valueOf = (vm: Vm, name: string) => String(vm.variables.find((v) => v.name === name)!.getValue());

test('speech blocks compile to entry blocks with the icon param', () => {
  const { project, script } = blocksOf(wrap([
    'speech_to_text_convert("Kor")',
    'timed_speech_to_text_convert(5, "Eng")',
    'set_visible_speech_to_text("HIDE")',
    '들은것 = speech_to_text_get_value()',
    '소리 = get_microphone_volume()',
    'if check_microphone() then',
    '  있음 = 1',
    'end',
  ].join('\n')));
  assert.deepEqual(project.aiUtilizeBlocks, ['audio']);
  assert.deepEqual(script[0], { ...script[0], type: 'speech_to_text_convert', params: ['Kor', null] });
  assert.equal(script[1].type, 'timed_speech_to_text_convert');
  assert.equal(script[1].params.length, 3);
  assert.equal(script[1].params[1], 'Eng');
  assert.deepEqual(script[2].params, ['HIDE', null]);
  assert.equal(script[3].params[1].type, 'speech_to_text_get_value');
  assert.equal(script[5].params[0].type, 'check_microphone');
});

test('speech blocks come back as the same calls', () => {
  const { project } = blocksOf(wrap('speech_to_text_convert("Jpn")\ntimed_speech_to_text_convert(3, "Kor")\n들은것 = speech_to_text_get_value()'));
  const back = decompileProject(project, [], { inline: true }).source;
  assert.match(back, /^\s+speech_to_text_convert\("Jpn"\)$/m);
  assert.match(back, /^\s+timed_speech_to_text_convert\(3, "Kor"\)$/m);
  assert.match(back, /들은것 = speech_to_text_get_value\(\)/);
});

test('a statement block is refused in a value slot and the other way round', () => {
  const asValue = compileProject(wrap('들은것 = speech_to_text_convert("Kor")'), { path: 't.tess' });
  assert.match(asValue.errors[0]?.message ?? '', /문장 블록/);
  const asStatement = compileProject(wrap('speech_to_text_get_value()'), { path: 't.tess' });
  assert.match(asStatement.errors[0]?.message ?? '', /문장으로 쓸 수 없습니다/);
});

test('recognition waits for the sentence and stores it', async () => {
  const recognizer = fakeRecognizer();
  const vm = runWith(wrap('speech_to_text_convert("Kor")\n들은것 = speech_to_text_get_value()'), recognizer);
  await settle(vm);
  assert.equal(valueOf(vm, '들은것'), '0');
  assert.equal(vm.sttLabel, '음성 인식:한국어');
  recognizer.answerAll();
  await settle(vm);
  assert.equal(valueOf(vm, '들은것'), '안녕하세요');
  assert.deepEqual(recognizer.asked, [{ language: 'Kor', ms: 60000, timed: false }]);
});

test('timed recognition clamps to 1-60 seconds', async () => {
  const recognizer = fakeRecognizer();
  const vm = runWith(wrap('timed_speech_to_text_convert(120, "Eng")'), recognizer);
  await settle(vm);
  assert.deepEqual(recognizer.asked, [{ language: 'Eng', ms: 60000, timed: true }]);
});

test('a second recognition while one runs returns at once', async () => {
  const recognizer = fakeRecognizer();
  const source = `var 들은것 = 0
scene "s":
  object "o":
    when start do
      speech_to_text_convert("Kor")
    end
    when start do
      wait 0.1
      speech_to_text_convert("Kor")
      들은것 = 1
    end
  end
end`;
  const vm = runWith(source, recognizer);
  await settle(vm, 12);
  assert.equal(recognizer.asked.length, 1);
  assert.equal(valueOf(vm, '들은것'), '1');
});

test('a refused microphone hears nothing and the work goes on', async () => {
  const recognizer = fakeRecognizer(new Error('denied'));
  const vm = runWith(wrap('speech_to_text_convert("Kor")\n들은것 = speech_to_text_get_value()'), recognizer);
  await settle(vm);
  recognizer.answerAll();
  await settle(vm);
  assert.equal(valueOf(vm, '들은것'), '-');
  assert.equal(vm.state, 'run');
});

test('stopping releases the microphone and resets the box', async () => {
  const recognizer = fakeRecognizer();
  const vm = runWith(wrap('set_visible_speech_to_text("SHOW")\nspeech_to_text_convert("Eng")'), recognizer);
  await settle(vm);
  assert.equal(vm.sttVisible, true);
  vm.stop();
  assert.equal(recognizer.stops, 1);
  vm.start();
  assert.equal(vm.sttValue, '-');
  assert.equal(vm.sttLabel, '음성 인식');
});

test('the box shows from the start when the work uses the audio module', () => {
  const vm = runWith(wrap('들은것 = speech_to_text_get_value()'), fakeRecognizer());
  assert.equal(vm.sttVisible, true);
  const plain = runWith(wrap('들은것 = 1'), fakeRecognizer());
  assert.equal(plain.sttVisible, false);
});

test('microphone value blocks read the recognizer', async () => {
  const vm = runWith(wrap('소리 = get_microphone_volume()\nif check_microphone() then\n  있음 = 1\nend'), fakeRecognizer());
  await settle(vm);
  assert.equal(valueOf(vm, '소리'), '42');
  assert.equal(valueOf(vm, '있음'), '1');
});

test('without a recognizer the blocks answer as if nothing was heard', async () => {
  const vm = runWith(wrap('speech_to_text_convert("Kor")\n들은것 = speech_to_text_get_value()\n소리 = get_microphone_volume()'), null);
  await settle(vm);
  assert.equal(valueOf(vm, '들은것'), '-');
  assert.equal(valueOf(vm, '소리'), '-1');
});

test('server frames: only the expected events are read', () => {
  assert.deepEqual(readFrame('42["open","Connected"]'), { kind: 'open', text: '' });
  assert.deepEqual(readFrame('42["message","END_POINT_DETECTED"]'), { kind: 'message', text: 'END_POINT_DETECTED' });
  assert.deepEqual(readFrame('41'), { kind: 'close', text: '' });
  assert.equal(readFrame('42["message",{"x":1}]'), null);
  assert.equal(readFrame('42not json'), null);
  assert.equal(readFrame(`42["message","${'a'.repeat(70000)}"]`), null);
  assert.equal(readFrame('3'), null);
});

test('server answers: the first candidate as plain text, anything else empty', () => {
  assert.equal(recognized('["안녕하세요","안녕하새요"]'), '안녕하세요');
  assert.equal(recognized('NOT_RECOGNIZED'), '');
  assert.equal(recognized('END_POINT_DETECTED'), null);
  assert.equal(recognized('CONNECTED'), null);
  assert.equal(recognized('{"a":1}'), '');
  assert.equal(recognized('[{"toString":"x"}]'), '');
  assert.equal(recognized('<img src=x onerror=alert(1)>'), '');
  assert.equal(recognized(JSON.stringify(['x'.repeat(5000)]))!.length, 1000);
});

test('wav chunks carry entry\'s 16 kHz mono 16-bit header', () => {
  const bytes = wavChunk(new Float32Array([0, 1, -1, 2]));
  const view = new DataView(bytes.buffer);
  assert.equal(String.fromCharCode(...bytes.subarray(0, 4)), 'RIFF');
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(view.getUint32(40, true), 8);
  assert.deepEqual([view.getInt16(44, true), view.getInt16(46, true), view.getInt16(48, true), view.getInt16(50, true)], [0, 32767, -32768, 32767]);
});
