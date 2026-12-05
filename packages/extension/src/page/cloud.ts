import type { StoreChange, VariableStore } from '../../../tessvm/src/runtime/engine.ts';

interface Item {
  data: any;
  key: string;
}

/** A change sent and not yet answered. */
interface Pending {
  tessId: string;
  type: StoreChange['type'];
  /** The list item it made or rewrote, which takes the key the server gives it. */
  item?: Item;
  /** Takes the change back out of the copy here; true when it did. */
  undo(): boolean;
}

/** How many applied list sequence numbers are kept to catch repeats. */
const SEQ_MEMORY = 4096;

/**
 * Entry's real-time variables over its `/cv` socket.
 *
 * Each block's write goes out at once as one `action`, shaped as entry's
 * `dmetList`/`dmetVariable` `getOperation` shapes it, and is kept here at once.
 * The server's `seq` puts answers and other players' actions in its order.
 */
export class CloudClient implements VariableStore {
  private ws: WebSocket | null = null;
  private pingTimer: number = 0;
  private msgId: number = 0;
  private readonly projectId: string;
  private values = new Map<string, any>();
  private onRemoteChange?: (key?: string) => void;
  private beforeRemoteChange?: (key: string) => void;
  private readonly csrfToken: string;
  private tessIdToEntryId: Map<string, string>;
  private entryIdToTessId: Map<string, string>;
  private variableMongoIds: Map<string, string>;
  private variableTypes = new Map<string, string>();
  private pendingActions = new Map<number, Pending>();
  /** Highest `seq` applied to each variable, so an older `set` never lands over a newer one. */
  private lastSeq = new Map<string, number>();
  /** List `seq`s already applied, so the same operation is never applied twice. */
  private appliedSeqs = new Set<number>();
  /** Operations up to this `seq` are already in the welcome snapshot. */
  private welcomeSeq = 0;
  private isConnecting: boolean = false;
  private isConnected: boolean = false;

  constructor(
    projectId: string,
    csrfToken: string,
    initialVariables: any[],
    tessIdToEntryId: Map<string, string>,
    entryIdToTessId: Map<string, string>,
    variableMongoIds: Map<string, string>,
  ) {
    this.projectId = projectId;
    this.csrfToken = csrfToken;
    this.tessIdToEntryId = tessIdToEntryId;
    this.entryIdToTessId = entryIdToTessId;
    this.variableMongoIds = variableMongoIds;

    for (const v of initialVariables) {
      if (v.id) {
        const tessId =
          this.entryIdToTessId.get(String(v.id)) ||
          (v._id ? this.entryIdToTessId.get(String(v._id)) : undefined);
        if (tessId) {
          if (v._id && !this.variableMongoIds.has(tessId)) {
            this.variableMongoIds.set(tessId, String(v._id));
            this.entryIdToTessId.set(String(v._id), tessId);
          }
          if (v.variableType) {
            this.variableTypes.set(tessId, String(v.variableType));
          }
          if (v.variableType === 'list') {
            const list = (Array.isArray(v.array) ? v.array : []).map((item: any) => ({
              data:
                typeof item === 'object' && item !== null && 'data' in item ? item.data : item,
              key:
                typeof item === 'object' && item !== null && (item.key || item._key)
                  ? String(item.key || item._key)
                  : this.generateKey(),
            }));
            this.values.set(tessId, list);
          } else {
            this.values.set(tessId, v.value ?? 0);
          }
        }
      }
    }
  }

  /** Called after the copy here changed from outside; `key` names the one variable, if only one. */
  setChangeListener(listener: (key?: string) => void) {
    this.onRemoteChange = listener;
  }

  /** Called before an outside change lands on `key`, to hand over what the work has not sent yet. */
  setBeforeChangeListener(listener: (key: string) => void) {
    this.beforeRemoteChange = listener;
  }

  async connect(): Promise<void> {
    if (this.tessIdToEntryId.size === 0) {
      return;
    }
    if (this.isConnecting || this.isConnected) {
      return;
    }
    this.isConnecting = true;

    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          this.isConnecting = false;
          resolve();
        }
      };
      // Timeout fallback so boot doesn't hang indefinitely if network/server is slow
      const timeoutId = window.setTimeout(done, 3500);

      (async () => {
        try {
          console.log(`[Tess Cloud] Requesting cloud server info for project ${this.projectId}...`);
          const endpoint =
            (typeof location !== 'undefined' && location.origin ? location.origin : 'https://playentry.org') +
            '/graphql/GET_CLOUD_SERVER_INFO';

          const response = await fetch(endpoint, {
            method: 'POST',
            credentials: 'include',
            headers: {
              'content-type': 'application/json',
              'csrf-token': this.csrfToken,
            },
            body: JSON.stringify({
              query: `
                query GET_CLOUD_SERVER_INFO($id: ID!) {
                    cloudServerInfo(id: $id) {
                        url
                        query
                    }
                }
              `,
              variables: { id: this.projectId },
            }),
          });
          if (!response.ok) {
            console.warn(`[Tess Cloud] GET_CLOUD_SERVER_INFO response not ok: ${response.status}`);
            clearTimeout(timeoutId);
            done();
            return;
          }
          const data = await response.json();
          const info = data?.data?.cloudServerInfo;
          if (!info || !info.url || !info.query) {
            console.warn('[Tess Cloud] Invalid cloudServerInfo received:', data);
            clearTimeout(timeoutId);
            done();
            return;
          }

          let baseUrl = info.url;
          if (/^http:/i.test(baseUrl)) {
            baseUrl = baseUrl.replace(/^http:/i, 'ws:');
          } else if (/^https:/i.test(baseUrl)) {
            baseUrl = baseUrl.replace(/^https:/i, 'wss:');
          } else if (!/^wss?:/i.test(baseUrl)) {
            const proto =
              typeof location !== 'undefined' && location.protocol === 'https:' ? 'wss:' : 'ws:';
            baseUrl = `${proto}//${baseUrl.replace(/^\/\//, '')}`;
          }
          if (!baseUrl.includes('/cv')) {
            baseUrl = baseUrl.replace(/\/$/, '') + '/cv';
          }
          const wsUrl = `${baseUrl}/?type=undefined&q=${info.query}&EIO=3&transport=websocket`;

          console.log('[Tess Cloud] Connecting WebSocket to', wsUrl);
          this.ws = new WebSocket(wsUrl);

          this.ws.onopen = () => {
            console.log('[Tess Cloud] WebSocket opened');
          };

          this.ws.onmessage = (event) => {
            const msg = String(event.data);
            this.handleSocketMessage(msg, () => {
              clearTimeout(timeoutId);
              done();
            });
          };

          this.ws.onerror = (e) => {
            console.warn('[Tess Cloud] WebSocket error:', e);
            clearTimeout(timeoutId);
            done();
          };

          this.ws.onclose = (e) => {
            console.log('[Tess Cloud] WebSocket closed:', e.code, e.reason);
            this.cleanup();
            clearTimeout(timeoutId);
            done();
          };
        } catch (err) {
          console.warn('[Tess Cloud] Cloud connect error:', err);
          clearTimeout(timeoutId);
          done();
        }
      })();
    });
  }

  handleSocketMessage(msg: string, onReady?: () => void) {
    if (msg.startsWith('0')) {
      // Engine.IO open frame
      try {
        const packet = JSON.parse(msg.slice(1));
        if (packet.pingInterval) {
          if (this.pingTimer) {
            clearInterval(this.pingTimer);
          }
          this.pingTimer = window.setInterval(() => {
            if (this.ws?.readyState === WebSocket.OPEN) {
              this.sendRaw('2');
            }
          }, packet.pingInterval);
        }
      } catch {
        // ignore parse error
      }
    } else if (msg === '2') {
      // Heartbeat ping from server -> reply with pong
      this.sendRaw('3');
    } else if (msg === '3') {
      // Heartbeat pong from server
    } else if (msg.startsWith('4')) {
      // Socket.IO message
      const subType = msg.charAt(1);
      if (subType === '0') {
        // Connected to namespace
        console.log('[Tess Cloud] Socket.IO namespace connected');
        this.isConnected = true;
      } else if (subType === '2') {
        // Event packet: 42[id]["event", payload] or 42["event", payload]
        const bracketIdx = msg.indexOf('[');
        if (bracketIdx !== -1) {
          try {
            const arr = JSON.parse(msg.slice(bracketIdx));
            const eventName = arr[0];
            const eventPayload = arr[1];

            if (eventName === 'welcome' && eventPayload) {
              this.handleWelcome(eventPayload);
              this.isConnected = true;
              onReady?.();
              if (eventPayload.isOffline) {
                this.dispose();
              }
            } else if (eventName === 'action' && eventPayload) {
              this.handleAction(eventPayload);
            } else if (eventName === 'reset' && eventPayload) {
              this.handleWelcome({ variables: eventPayload });
            } else if (eventName === 'check') {
              this.sendRaw('42' + JSON.stringify(['imAlive', eventPayload]));
            } else if (eventName === 'changeMode') {
              if (eventPayload === 'offline') {
                this.dispose();
              }
            }
          } catch {
            // ignore parse error
          }
        }
      } else if (subType === '3') {
        // ACK packet: 43<ackId>[isUpdate, confirmedOp]
        const bracketIdx = msg.indexOf('[');
        if (bracketIdx !== -1) {
          const ackId = Number(msg.slice(2, bracketIdx));
          try {
            const [isUpdate, operation] = JSON.parse(msg.slice(bracketIdx));
            this.handleAck(ackId, isUpdate, operation);
          } catch {
            // ignore parse error
          }
        }
      }
    }
  }

  private handleWelcome(payload: any) {
    let vars: any[] = [];
    if (Array.isArray(payload.variables)) {
      vars = payload.variables;
    } else if (payload.variables && typeof payload.variables === 'object') {
      const vObj = payload.variables;
      if (vObj.variable && typeof vObj.variable === 'object') {
        vars.push(...Object.values(vObj.variable));
      }
      if (vObj.slide && typeof vObj.slide === 'object') {
        vars.push(...Object.values(vObj.slide));
      }
      if (vObj.list && typeof vObj.list === 'object') {
        vars.push(...Object.values(vObj.list));
      }
    }
    if (typeof payload.seq === 'number') {
      this.welcomeSeq = payload.seq;
    }
    this.lastSeq.clear();
    this.appliedSeqs.clear();
    for (const v of vars) {
      const entryId = String(v.id);
      const entryMongoId = v._id ? String(v._id) : undefined;
      const tessId =
        this.entryIdToTessId.get(entryId) ||
        (entryMongoId ? this.entryIdToTessId.get(entryMongoId) : undefined);
      if (!tessId) continue;

      if (entryMongoId && !this.variableMongoIds.has(tessId)) {
        this.variableMongoIds.set(tessId, entryMongoId);
        this.entryIdToTessId.set(entryMongoId, tessId);
      }
      if (v.variableType) {
        this.variableTypes.set(tessId, String(v.variableType));
      }

      if (v.variableType === 'list') {
        let list: Item[] = [];
        if (Array.isArray(v.array)) {
          list = v.array.map((item: any) => ({
            data:
              typeof item === 'object' && item !== null && 'data' in item ? item.data : item,
            key:
              typeof item === 'object' && item !== null && (item.key || item._key)
                ? String(item.key || item._key)
                : this.generateKey(),
          }));
        } else if (Array.isArray(v.list)) {
          if (v.value && typeof v.value === 'object' && !Array.isArray(v.value)) {
            list = v.list.map((key: any) => ({
              data: v.value[key] !== undefined ? v.value[key] : key,
              key: String(key),
            }));
          } else {
            list = v.list.map((item: any) => {
              if (typeof item === 'object' && item !== null && 'data' in item) {
                return {
                  data: item.data,
                  key: item.key ? String(item.key) : this.generateKey(),
                };
              }
              return { data: item, key: this.generateKey() };
            });
          }
        }
        this.values.set(tessId, list);
      } else {
        const val = v.value !== undefined ? v.value : v.data;
        this.values.set(tessId, val ?? 0);
      }
    }
    this.onRemoteChange?.();
  }

  private handleAction(action: any) {
    const entryId = String(action.id);
    const entryMongoId = action._id ? String(action._id) : undefined;
    const tessId =
      this.entryIdToTessId.get(entryId) ||
      (entryMongoId ? this.entryIdToTessId.get(entryMongoId) : undefined);
    if (!tessId) return;

    if (entryMongoId && !this.variableMongoIds.has(tessId)) {
      this.variableMongoIds.set(tessId, entryMongoId);
      this.entryIdToTessId.set(entryMongoId, tessId);
    }
    const seq = typeof action.seq === 'number' ? action.seq : null;
    if (seq !== null && seq <= this.welcomeSeq) return;

    if (action.variableType === 'variable' || action.variableType === 'slide') {
      if (action.type !== 'set') return;
      if (seq !== null) {
        const last = this.lastSeq.get(tessId);
        if (last !== undefined && seq <= last) return;
        this.lastSeq.set(tessId, seq);
      }
      this.beforeRemoteChange?.(tessId);
      this.values.set(tessId, action.value !== undefined ? action.value : action.data);
      this.onRemoteChange?.(tessId);
      return;
    }
    if (action.variableType !== 'list') return;
    if (seq !== null) {
      if (this.appliedSeqs.has(seq)) return;
      this.rememberSeq(seq);
    }
    this.beforeRemoteChange?.(tessId);
    if (this.applyListAction(this.listOf(tessId), action)) {
      this.onRemoteChange?.(tessId);
    }
  }

  /** `dmetList.exec`: an item named by key is only ever found by its key. */
  private applyListAction(arr: Item[], action: any): boolean {
    const keyed = action.key !== undefined && action.key !== null && action.key !== '';
    const find = () =>
      keyed
        ? arr.findIndex((item) => item.key === String(action.key))
        : typeof action.index === 'number' && action.index >= 0 && action.index < arr.length
          ? action.index
          : -1;
    switch (action.type) {
      case 'append':
        if (keyed && arr.some((item) => item.key === String(action.key))) return false;
        arr.push({ data: action.data, key: keyed ? String(action.key) : this.generateKey() });
        return true;
      case 'insert': {
        if (keyed && arr.some((item) => item.key === String(action.key))) return false;
        let at = typeof action.index === 'number' ? action.index : arr.length;
        if (action.anchor === '') {
          at = arr.length;
        } else if (action.anchor) {
          const anchored = arr.findIndex((item) => item.key === String(action.anchor));
          if (anchored !== -1) at = anchored;
        }
        at = Math.max(0, Math.min(at, arr.length));
        arr.splice(at, 0, { data: action.data, key: keyed ? String(action.key) : this.generateKey() });
        return true;
      }
      case 'delete': {
        const at = find();
        if (at === -1) return false;
        arr.splice(at, 1);
        return true;
      }
      case 'replace': {
        const at = find();
        if (at === -1) return false;
        arr[at]!.data = action.data;
        if (action.newKey) arr[at]!.key = String(action.newKey);
        return true;
      }
    }
    return false;
  }

  private handleAck(ackId: number, ok: boolean, confirmed: any) {
    const pending = this.pendingActions.get(ackId);
    if (!pending) return;
    this.pendingActions.delete(ackId);
    const { tessId } = pending;

    if (!ok) {
      console.warn('[Tess Cloud] Action refused:', pending.type);
      if (pending.undo()) this.onRemoteChange?.(tessId);
      return;
    }
    if (!confirmed || typeof confirmed !== 'object') return;
    const seq = typeof confirmed.seq === 'number' ? confirmed.seq : null;

    if (pending.type === 'set') {
      if (seq === null) return;
      const last = this.lastSeq.get(tessId);
      if (last !== undefined && seq <= last) return;
      this.lastSeq.set(tessId, seq);
      const value = confirmed.value !== undefined ? confirmed.value : confirmed.data;
      if (value !== undefined && this.values.get(tessId) !== value) {
        this.values.set(tessId, value);
        this.onRemoteChange?.(tessId);
      }
      return;
    }
    if (seq !== null) {
      if (this.appliedSeqs.has(seq)) {
        // The broadcast of this same operation came first and is already in.
        if ((pending.type === 'insert' || pending.type === 'append') && pending.undo()) {
          this.onRemoteChange?.(tessId);
        }
        return;
      }
      this.rememberSeq(seq);
    }
    const key = pending.type === 'replace' ? (confirmed.newKey ?? confirmed.key) : confirmed.key;
    if (pending.item && key) {
      pending.item.key = String(key);
    }
  }

  read(key: string): string | number | Array<{ data: string | number }> | undefined {
    return this.values.get(key);
  }

  /** One block's write: kept here and sent as entry sends it. */
  change(key: string, change: StoreChange): void {
    if (!this.tessIdToEntryId.has(key)) return;

    if (change.type === 'set') {
      const before = this.values.get(key);
      this.values.set(key, change.value);
      const type = this.variableTypes.get(key) === 'slide' ? 'slide' : 'variable';
      this.send(key, { variableType: type, type: 'set', value: change.value }, {
        tessId: key,
        type: 'set',
        undo: () => {
          if (this.values.get(key) !== change.value) return false;
          this.values.set(key, before);
          return true;
        },
      });
      return;
    }

    const arr = this.listOf(key);
    const remove = (item: Item) => () => {
      const at = arr.indexOf(item);
      if (at === -1) return false;
      arr.splice(at, 1);
      return true;
    };
    switch (change.type) {
      case 'append': {
        const item = { data: change.data, key: this.generateKey() };
        arr.push(item);
        this.send(key, { variableType: 'list', type: 'append', data: change.data }, {
          tessId: key, type: 'append', item, undo: remove(item),
        });
        return;
      }
      case 'insert': {
        const at = Math.max(0, Math.min(change.index, arr.length));
        const beforeKey = arr[at]?.key;
        const item = { data: change.data, key: this.generateKey() };
        arr.splice(at, 0, item);
        this.send(
          key,
          { variableType: 'list', type: 'insert', index: at, data: change.data, beforeKey },
          { tessId: key, type: 'insert', item, undo: remove(item) },
        );
        return;
      }
      case 'delete': {
        const item = arr[change.index];
        if (!item) return;
        arr.splice(change.index, 1);
        this.send(key, { variableType: 'list', key: item.key, type: 'delete', index: change.index }, {
          tessId: key,
          type: 'delete',
          undo: () => {
            if (arr.includes(item)) return false;
            arr.splice(Math.min(change.index, arr.length), 0, item);
            return true;
          },
        });
        return;
      }
      case 'replace': {
        const item = arr[change.index];
        if (!item) return;
        const before = item.data;
        item.data = change.data;
        this.send(key, { variableType: 'list', key: item.key, type: 'replace', data: change.data }, {
          tessId: key,
          type: 'replace',
          item,
          undo: () => {
            if (!arr.includes(item) || item.data !== change.data) return false;
            item.data = before;
            return true;
          },
        });
        return;
      }
    }
  }

  /** What moved without a block saying so, as the changes that would make it. */
  write(key: string, value: string | number | Array<{ data: string | number }>): void {
    if (!Array.isArray(value)) {
      if (this.values.get(key) !== value) {
        this.change(key, { type: 'set', value });
      }
      return;
    }
    const oldData = this.listOf(key).map((item) => item.data);
    const newData = value.map((item) => item.data);
    const same = (a: unknown, b: unknown) => a === b || String(a) === String(b);

    let prefix = 0;
    while (prefix < oldData.length && prefix < newData.length && same(oldData[prefix], newData[prefix])) {
      prefix++;
    }
    let suffix = 0;
    while (
      suffix < oldData.length - prefix &&
      suffix < newData.length - prefix &&
      same(oldData[oldData.length - 1 - suffix], newData[newData.length - 1 - suffix])
    ) {
      suffix++;
    }
    const deleteCount = oldData.length - prefix - suffix;
    const insertCount = newData.length - prefix - suffix;
    const replaceCount = Math.min(deleteCount, insertCount);

    for (let i = 0; i < replaceCount; i++) {
      this.change(key, { type: 'replace', index: prefix + i, data: newData[prefix + i]! });
    }
    for (let i = replaceCount; i < deleteCount; i++) {
      this.change(key, { type: 'delete', index: prefix + replaceCount });
    }
    for (let i = replaceCount; i < insertCount; i++) {
      this.change(key, { type: 'insert', index: prefix + i, data: newData[prefix + i]! });
    }
  }

  private listOf(tessId: string): Item[] {
    let arr = this.values.get(tessId) as Item[] | undefined;
    if (!Array.isArray(arr)) {
      arr = [];
      this.values.set(tessId, arr);
    }
    return arr;
  }

  private rememberSeq(seq: number) {
    this.appliedSeqs.add(seq);
    if (this.appliedSeqs.size > SEQ_MEMORY) {
      const oldest = this.appliedSeqs.values().next().value;
      if (oldest !== undefined) this.appliedSeqs.delete(oldest);
    }
  }

  /** Sends one operation; offline (as entry does) it stays only in the copy here. */
  private send(tessId: string, operation: Record<string, unknown>, pending: Pending) {
    const entryId = this.tessIdToEntryId.get(tessId);
    if (!entryId || this.ws?.readyState !== WebSocket.OPEN || !this.isConnected) return;
    const _id = this.variableMongoIds.get(tessId);
    const { variableType, ...rest } = operation;
    const payload = { ...(_id ? { _id } : {}), id: entryId, variableType, ...rest };
    const currentId = this.msgId++;
    this.pendingActions.set(currentId, pending);
    this.sendRaw('42' + currentId + JSON.stringify(['action', payload]));
  }

  private sendRaw(data: string) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(data);
    }
  }

  private generateKey(): string {
    return (
      Math.random().toString(36).slice(2, 10) +
      Date.now().toString(36) +
      Math.random().toString(36).slice(2, 8)
    );
  }

  dispose(): void {
    this.cleanup();
  }

  private cleanup(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = 0;
    }
    if (this.ws) {
      this.ws.onmessage = null;
      this.ws.onerror = null;
      this.ws.onclose = null;
      if (typeof this.ws.close === 'function') {
        this.ws.close();
      }
      this.ws = null;
    }
    this.isConnected = false;
    this.isConnecting = false;
    this.pendingActions.clear();
  }
}
