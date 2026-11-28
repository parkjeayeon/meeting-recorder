// 본체가 화면 대신 설정을 저장하는 길 (registerSettings의 save, 결정 86) — 화면 저장(dict:saveSettings)과 같게 되는지
import { describe, expect, it } from 'vitest';
import { fakeIpc } from '../test/ipc.mjs';
import { registerSettings, type SettingsContext } from './settings.mjs';

function setup() {
  const calls: unknown[] = [];
  let stored: Record<string, unknown> = { enabled: true, language: 'ko', inboxDir: null, inboxEnabled: false };
  const ipc = fakeIpc();
  const ctx = {
    dictation: {
      getSettings: () => stored,
      saveSettings: (patch: Record<string, unknown>) => {
        calls.push(['saveSettings', patch]);
        stored = { ...stored, ...patch };
        return stored;
      },
      engineStatus: () => ({ state: 'ready' }),
      startServer: () => calls.push(['startServer']),
      cleanupProviders: () => ({}),
      downloadModel: async () => {},
    },
    minutes: { diarizeAvailable: () => true },
    setup: {},
    usage: { usage: async () => ({}) },
    writePortableSettings: () => calls.push(['writePortableSettings']),
    recordingsDir: () => '/tmp/rec',
    defaultRecordingsDir: '/tmp/rec',
    capability: 'process_tap',
    fnUsageWarning: () => null,
    micAccess: () => 'granted',
    selftest: false,
    log: () => {},
    send: (channel: string, payload?: unknown) => calls.push(['send', channel, payload]),
    sendOverlayState: () => calls.push(['sendOverlayState']),
    showWindow: () => {},
    uiToggle: () => {},
    showItemInFolder: () => {},
    onSaved: () => calls.push(['onSaved']),
  } as unknown as SettingsContext;
  const handle = registerSettings(ipc, ctx);
  return { handle, calls, ipc };
}

describe('save (본체가 저장)', () => {
  it('저장 → 지켜보기 refresh(onSaved) → 창에 dict:settingsChanged. 받을 폴더는 설정 백업에 넣지 않으므로 백업은 쓰지 않는다', () => {
    const { handle, calls } = setup();
    const out = handle.save({ inboxDir: '/tmp/drive/MeetingRecorder', inboxEnabled: true });
    expect(out).toMatchObject({ inboxDir: '/tmp/drive/MeetingRecorder', inboxEnabled: true });
    expect(calls).toEqual([
      ['saveSettings', { inboxDir: '/tmp/drive/MeetingRecorder', inboxEnabled: true }],
      ['onSaved'],
      ['send', 'dict:settingsChanged', { enabled: true, language: 'ko', inboxDir: '/tmp/drive/MeetingRecorder', inboxEnabled: true, engine: { state: 'ready' }, diarizeReady: true }],
    ]);
  });

  it('화면 저장(dict:saveSettings)과 같은 처리: 백업할 값이면 백업, 언어면 막대도', () => {
    const { handle, calls } = setup();
    handle.save({ language: 'en' });
    expect(calls.slice(0, 4)).toEqual([['saveSettings', { language: 'en' }], ['writePortableSettings'], ['sendOverlayState'], ['onSaved']]);
  });
});
