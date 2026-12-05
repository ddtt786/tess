/**
 * Real-time cloud variables and lists synchronization tests for CloudClient.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { CloudClient } from '../packages/extension/src/page/cloud.ts';

function createClient(initialVars: any[] = []) {
  const tessIdToEntryId = new Map<string, string>([
    ['v_score', 'ent_score'],
    ['v_inventory', 'ent_inv'],
  ]);
  const entryIdToTessId = new Map<string, string>([
    ['ent_score', 'v_score'],
    ['ent_inv', 'v_inventory'],
    ['mongo_score', 'v_score'],
    ['mongo_inv', 'v_inventory'],
  ]);
  const variableMongoIds = new Map<string, string>([
    ['v_score', 'mongo_score'],
    ['v_inventory', 'mongo_inv'],
  ]);

  const client = new CloudClient(
    'dummy_project',
    'dummy_csrf',
    initialVars,
    tessIdToEntryId,
    entryIdToTessId,
    variableMongoIds,
  );
  return { client, tessIdToEntryId, entryIdToTessId, variableMongoIds };
}

test('CloudClient: initializes variables and lists correctly', () => {
  const initialVars = [
    { id: 'ent_score', _id: 'mongo_score', variableType: 'variable', value: 10 },
    {
      id: 'ent_inv',
      _id: 'mongo_inv',
      variableType: 'list',
      array: [{ data: 'Sword' }, { data: 'Shield' }],
    },
  ];
  const { client } = createClient(initialVars);

  assert.equal(client.read('v_score'), 10);
  const inv = client.read('v_inventory') as any[];
  assert.equal(inv.length, 2);
  assert.equal(inv[0].data, 'Sword');
  assert.equal(inv[1].data, 'Shield');
  assert.ok(inv[0].key, 'items should have generated keys');
  assert.ok(inv[1].key, 'items should have generated keys');
});

test('CloudClient: processes welcome payload with dictionary value map', () => {
  const { client } = createClient();
  let changed = false;
  client.setChangeListener(() => {
    changed = true;
  });

  // Entry sends list as array of keys and value as key -> data map
  client.handleSocketMessage(
    '42' +
      JSON.stringify([
        'welcome',
        {
          variables: [
            {
              id: 'ent_score',
              _id: 'mongo_score',
              variableType: 'variable',
              value: 100,
            },
            {
              id: 'ent_inv',
              _id: 'mongo_inv',
              variableType: 'list',
              list: ['k1', 'k2'],
              value: { k1: 'Potion', k2: 'Elixir' },
            },
          ],
        },
      ]),
  );

  assert.equal(changed, true);
  assert.equal(client.read('v_score'), 100);
  const inv = client.read('v_inventory') as any[];
  assert.equal(inv.length, 2);
  assert.equal(inv[0].data, 'Potion');
  assert.equal(inv[0].key, 'k1');
  assert.equal(inv[1].data, 'Elixir');
  assert.equal(inv[1].key, 'k2');
});

test('CloudClient: processes incoming action packets', () => {
  const { client } = createClient();
  client.handleSocketMessage(
    '42' +
      JSON.stringify([
        'welcome',
        {
          variables: [
            { id: 'ent_score', variableType: 'variable', value: 0 },
            { id: 'ent_inv', variableType: 'list', list: [], value: {} },
          ],
        },
      ]),
  );

  // Incoming variable set
  client.handleSocketMessage(
    '42' +
      JSON.stringify([
        'action',
        {
          id: 'ent_score',
          variableType: 'variable',
          type: 'set',
          value: 777,
        },
      ]),
  );
  assert.equal(client.read('v_score'), 777);

  // Incoming list insert
  client.handleSocketMessage(
    '42' +
      JSON.stringify([
        'action',
        {
          id: 'ent_inv',
          variableType: 'list',
          type: 'insert',
          index: 0,
          data: 'ItemA',
          key: 'key_a',
        },
      ]),
  );
  let inv = client.read('v_inventory') as any[];
  assert.equal(inv.length, 1);
  assert.equal(inv[0].data, 'ItemA');
  assert.equal(inv[0].key, 'key_a');

  // Incoming list append
  client.handleSocketMessage(
    '42' +
      JSON.stringify([
        'action',
        {
          id: 'ent_inv',
          variableType: 'list',
          type: 'append',
          data: 'ItemB',
          key: 'key_b',
        },
      ]),
  );
  inv = client.read('v_inventory') as any[];
  assert.equal(inv.length, 2);
  assert.equal(inv[1].data, 'ItemB');
  assert.equal(inv[1].key, 'key_b');

  // Incoming list replace
  client.handleSocketMessage(
    '42' +
      JSON.stringify([
        'action',
        {
          id: 'ent_inv',
          variableType: 'list',
          type: 'replace',
          key: 'key_b',
          data: 'ItemB_Updated',
          newKey: 'key_b_new',
        },
      ]),
  );
  inv = client.read('v_inventory') as any[];
  assert.equal(inv[1].data, 'ItemB_Updated');
  assert.equal(inv[1].key, 'key_b_new');

  // Incoming list delete
  client.handleSocketMessage(
    '42' +
      JSON.stringify([
        'action',
        {
          id: 'ent_inv',
          variableType: 'list',
          type: 'delete',
          key: 'key_a',
        },
      ]),
  );
  inv = client.read('v_inventory') as any[];
  assert.equal(inv.length, 1);
  assert.equal(inv[0].data, 'ItemB_Updated');
});

test('CloudClient: heartbeat and check/imAlive protocol', () => {
  const { client } = createClient();
  const sent: string[] = [];

  (client as any).ws = {
    readyState: 1, // OPEN
    send: (data: string) => sent.push(data),
    close: () => {},
  };

  // Engine.IO open frame (server initiates pingInterval)
  client.handleSocketMessage('0{"sid":"xyz","upgrades":[],"pingInterval":25000,"pingTimeout":20000}');
  // Server namespace connect frame
  client.handleSocketMessage('40');
  assert.equal((client as any).isConnected, true, 'Namespace 40 should mark client as connected');

  // Server ping frame '2'
  client.handleSocketMessage('2');
  assert.equal(sent[sent.length - 1], '3', 'Should reply with pong 3 on server ping');

  // Server application check frame
  client.handleSocketMessage('42["check","check_id_999"]');
  assert.equal(
    sent[sent.length - 1],
    '42' + JSON.stringify(['imAlive', 'check_id_999']),
    'Should reply with imAlive',
  );

  client.dispose();
});

test('CloudClient: write generates and sends correct diff actions', () => {
  const { client } = createClient();
  const sent: string[] = [];

  (client as any).ws = {
    readyState: 1, // OPEN
    send: (data: string) => sent.push(data),
    close: () => {},
  };
  (client as any).isConnected = true;

  // Set initial variable
  client.write('v_score', 50);
  assert.equal(sent.length, 1);
  assert.match(
    sent[0]!,
    /^420\["action",\{"_id":"mongo_score","id":"ent_score","variableType":"variable","type":"set","value":50\}\]$/,
  );

  // Set initial list (inserting 2 items)
  client.write('v_inventory', [{ data: 'Hello' }, { data: 'World' }]);
  assert.equal(sent.length, 3);
  const action1 = JSON.parse(sent[1]!.replace(/^42\d+/, ''));
  const action2 = JSON.parse(sent[2]!.replace(/^42\d+/, ''));
  assert.deepEqual(action1, [
    'action',
    {
      _id: 'mongo_inv',
      id: 'ent_inv',
      variableType: 'list',
      type: 'insert',
      index: 0,
      data: 'Hello',
    },
  ]);
  assert.deepEqual(action2, [
    'action',
    {
      _id: 'mongo_inv',
      id: 'ent_inv',
      variableType: 'list',
      type: 'insert',
      index: 1,
      data: 'World',
    },
  ]);

  // Server sends ACK for action 1 with generated key
  client.handleSocketMessage(
    '431' +
      JSON.stringify([
        true,
        {
          _id: 'mongo_inv',
          id: 'ent_inv',
          variableType: 'list',
          type: 'insert',
          index: 0,
          data: 'Hello',
          key: 'server_key_0',
        },
      ]),
  );

  const inv = client.read('v_inventory') as any[];
  assert.equal(inv[0].key, 'server_key_0', 'Key should be updated from ACK');

  // Replace second item
  client.write('v_inventory', [{ data: 'Hello' }, { data: 'Entry' }]);
  assert.equal(sent.length, 4);
  const replaceAction = JSON.parse(sent[3]!.replace(/^42\d+/, ''));
  // Entry names the item by key and lets the server pick the new one.
  const secondKey = (client.read('v_inventory') as any[])[1].key;
  assert.deepEqual(replaceAction[1], {
    _id: 'mongo_inv', id: 'ent_inv', variableType: 'list', key: secondKey, type: 'replace', data: 'Entry',
  });

  // Delete first item
  client.write('v_inventory', [{ data: 'Entry' }]);
  assert.equal(sent.length, 5);
  const deleteAction = JSON.parse(sent[4]!.replace(/^42\d+/, ''));
  assert.equal(deleteAction[1].type, 'delete');
  assert.equal(deleteAction[1].index, 0);
  assert.equal(deleteAction[1].key, 'server_key_0');

  client.dispose();
});

test('CloudClient: offline writes stay local, as entry keeps them', () => {
  const { client } = createClient();
  const sent: string[] = [];

  client.write('v_score', 123);
  assert.equal(client.read('v_score'), 123);

  (client as any).ws = {
    readyState: 1, // OPEN
    send: (data: string) => sent.push(data),
    close: () => {},
  };
  client.handleSocketMessage('40');
  assert.equal(sent.length, 0, 'a write made offline is not sent later');

  client.dispose();
});

test('CloudClient: connect skips when no cloud variables exist', async () => {
  const emptyClient = new CloudClient(
    'dummy_project',
    'dummy_csrf',
    [],
    new Map(),
    new Map(),
    new Map(),
  );
  // Should resolve immediately without touching fetch or websockets
  await emptyClient.connect();
  emptyClient.dispose();
});

test('같은 이름의 실시간 변수는 선언 순서대로 각자 짝을 찾는다', async () => {
  const { toTessProject, pairStoredVariables } = await import('../packages/extension/src/page/tess-project.ts');
  const hidden = '​‌‍‎‏‮';
  const realtime = (id: string, name: string, value: string, list = false) => ({
    id, name, variableType: list ? 'list' : 'variable', isRealTime: true, isCloud: false, object: null,
    value: list ? 0 : value, array: list ? [{ data: value }] : undefined, visible: false, x: 0, y: 0,
  });
  const work = {
    id: 'w1', name: 'w', speed: 60,
    scenes: [{ id: 's1', name: 's' }],
    objects: [{
      id: 'o1', name: 'o', scene: 's1', objectType: 'sprite', script: '[]',
      sprite: { pictures: [], sounds: [] }, entity: { x: 0, y: 0 },
    }],
    variables: [
      realtime('a1', hidden, 'A'),
      { id: 'p1', name: hidden, variableType: 'variable', value: 'plain', isRealTime: false, isCloud: false, object: null },
      realtime('a2', hidden, 'B'),
      realtime('l1', hidden, 'LA', true),
      realtime('a3', hidden, 'C'),
      realtime('k1', '공지', 'N'),
      realtime('l2', hidden, 'LB', true),
    ],
    messages: [], functions: [], tables: [],
  };
  const built = toTessProject(work as never);
  const pairs = pairStoredVariables<any, any>(work.variables, built.project.variables as any[]);
  const seen = pairs.map(([entry, tess]) => [
    entry.id, tess.variableType === 'list' ? tess.array[0].data : tess.value,
  ]);
  assert.deepEqual(seen, [['a1', 'A'], ['a2', 'B'], ['l1', 'LA'], ['a3', 'C'], ['k1', 'N'], ['l2', 'LB']]);
  assert.equal(new Set(pairs.map(([, tess]) => tess.id)).size, pairs.length, '두 변수가 한 자리를 나눠 갖습니다');
});

test('실시간 리스트에 넣은 값은 다른 플레이어의 변경이 쏟아져도 엔트리 형식으로 곧바로 나간다', async () => {
  const { compileProject } = await import('@tess/compiler');
  const { Vm } = await import('@tess/vm');
  const source = `realtime list 채팅 = ["가", "나"]
realtime var n = 0
realtime var m = 0
scene "s":
  object "o":
    when start do
      in 채팅 insert "hi" at 1
      n += 1
    end
  end
end`;
  const compiled = compileProject(source, { path: 'chat.tess' });
  assert.ok(compiled.project, compiled.errors[0]?.message);
  const project = compiled.project as any;
  const idOf = (name: string) => String(project.variables.find((v: any) => v.name === name).id);
  const ids = ['채팅', 'n', 'm'].map(idOf);
  const same = new Map(ids.map((id) => [id, id]));
  const client = new CloudClient('p', 'c', [], new Map(same), new Map(same), new Map());
  const sent: any[] = [];
  (client as any).ws = { readyState: 1, send: (raw: string) => sent.push(JSON.parse(raw.replace(/^42\d+/, ''))[1]), close() {} };
  client.handleSocketMessage('40');

  const vm = new Vm({ renderer: null, audio: null, store: client });
  client.setBeforeChangeListener((key) => vm.flushStore(key));
  client.setChangeListener((key) => vm.readStore(key));
  vm.load(project);
  const [chat, n, m] = ids as [string, string, string];
  client.handleSocketMessage('42' + JSON.stringify(['welcome', { seq: 100, variables: [
    { id: chat, variableType: 'list', array: [{ key: 'k1', data: '가' }, { key: 'k2', data: '나' }] },
    { id: n, variableType: 'variable', value: 0 },
    { id: m, variableType: 'variable', value: 0 },
  ] }]));
  const list = () => vm.variables.find((v) => v.id === chat)!.array.map((item) => item.data);
  const value = (id: string) => vm.variables.find((v) => v.id === id)!.getValue();
  // Blocks run through the same ops the compiled scripts call.
  const at = (id: string) => vm.variables.findIndex((v) => v.id === id);
  const entity = () => vm.targets[0]!.entity;

  vm.start();
  vm.tick();
  // Sent at once, shaped as entry's `getOperation`: 0-based index and the key it goes before.
  assert.deepEqual(sent, [
    { id: chat, variableType: 'list', type: 'insert', index: 0, data: 'hi', beforeKey: 'k1' },
    { id: n, variableType: 'variable', type: 'set', value: '1' },
  ]);
  for (let seq = 101; seq <= 160; seq += 1) {
    client.handleSocketMessage('42' + JSON.stringify(['action', { id: m, variableType: 'variable', type: 'set', value: seq, seq }]));
  }
  vm.tick();
  assert.deepEqual(list(), ['hi', '가', '나'], '넣은 값이 덮어써졌습니다');
  assert.equal(value(n), '1');
  assert.equal(value(m), 160);
  assert.equal(sent.length, 2, '읽어 온 값을 다시 보내면 안 됩니다');

  // The answer names the key; the broadcast of the same operation is not applied twice.
  client.handleSocketMessage('430' + JSON.stringify([true, { id: chat, type: 'insert', key: 'srv', seq: 161 }]));
  client.handleSocketMessage('42' + JSON.stringify(['action', { id: chat, variableType: 'list', type: 'insert', index: 0, data: 'hi', key: 'srv', anchor: 'k1', seq: 161 }]));
  assert.deepEqual(list(), ['hi', '가', '나']);
  assert.equal((client.read(chat) as any[])[0].key, 'srv');

  // Broadcast first, answer after: still one copy.
  vm.ops.listAppend(entity(), at(chat), 'bye');
  client.handleSocketMessage('42' + JSON.stringify(['action', { id: chat, variableType: 'list', type: 'append', data: 'bye', key: 'srv2', seq: 162 }]));
  client.handleSocketMessage('432' + JSON.stringify([true, { id: chat, type: 'append', key: 'srv2', seq: 162 }]));
  assert.deepEqual(list(), ['hi', '가', '나', 'bye']);

  // The server's order decides: an older set that lands late does not win.
  vm.ops.setVariable(entity(), at(n), '2');
  client.handleSocketMessage('42' + JSON.stringify(['action', { id: n, variableType: 'variable', type: 'set', value: '5', seq: 163 }]));
  assert.equal(value(n), '5');
  client.handleSocketMessage('433' + JSON.stringify([true, { id: n, type: 'set', value: '2', seq: 164 }]));
  assert.equal(value(n), '2');
  client.handleSocketMessage('42' + JSON.stringify(['action', { id: n, variableType: 'variable', type: 'set', value: '9', seq: 150 }]));
  assert.equal(value(n), '2');

  // A refused change comes back out.
  vm.ops.listInsert(entity(), at(chat), 1, 'no');
  assert.deepEqual(list(), ['no', 'hi', '가', '나', 'bye']);
  client.handleSocketMessage('434' + JSON.stringify([false, null]));
  assert.deepEqual(list(), ['hi', '가', '나', 'bye']);
  vm.stop();
  client.dispose();
});

test('저장소가 낱개 변경을 받지 않으면 변수에 훅이 걸리지 않는다', async () => {
  const { compileProject } = await import('@tess/compiler');
  const { Vm } = await import('@tess/vm');
  const compiled = compileProject('realtime var n = 0\nvar k = 0\nscene "s":\n  object "o":\n    when start do\n      n += 1\n    end\n  end\nend', { path: 'x.tess' });
  const plain = new Vm({ renderer: null, audio: null });
  plain.load(compiled.project as never);
  assert.ok(plain.variables.every((v) => v.onStoreChange === null));
  const values = new Map<string, unknown>();
  const legacy = new Vm({ renderer: null, audio: null, store: { read: (key) => values.get(key) as never, write: (key, value) => values.set(key, value) } });
  legacy.load(compiled.project as never);
  assert.ok(legacy.variables.every((v) => v.onStoreChange === null));
  legacy.start();
  legacy.tick();
  legacy.stop();
  assert.equal([...values.values()][0], '1');
});
