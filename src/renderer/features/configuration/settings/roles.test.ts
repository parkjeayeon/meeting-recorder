// @vitest-environment jsdom
// 설정 창의 칸(역할) 시험: 칸 하나를 작은 가짜 맥락으로. 창 전체의 구독 차례·HTML은 controller.test.ts가 본다.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import html from '../../../index.html?raw';
import { createIssueStore } from '../../../entities/issue/index.ts';
import type { Settings, SettingsStore } from '../../../entities/settings/index.ts';
import type { RecorderApi } from '../../../shared/api/index.ts';
import { mountReact } from '../../../shared/page-host/index.tsx';
import { createDialog } from './dialog.ts';
import { createMeeting } from './meeting.ts';
import { createPermissions } from './permissions.ts';
import { createPhone, driveStep, OVERLAP_TEXT, statusLine, type DriveInfo, type InboxStatus } from './phone.ts';
import { createSetup } from './setup.ts';
import type { SettingsCtx } from './state.ts';
import { createStatus } from './status.ts';
import { SettingsDialogBody } from './ui.tsx';

const q = <E extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<E>(selector)!;
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = new DOMParser().parseFromString(html, 'text/html').body.innerHTML;
  const dialog = q<HTMLDialogElement>('#settings');
  dialog.showModal = vi.fn(function (this: HTMLDialogElement) { this.open = true; });
  dialog.close = function () { this.open = false; };
  mountReact(dialog, SettingsDialogBody, {});
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const saved = { enabled: true, language: 'ko', meetingLanguage: null, cleanup: true, provider: 'auto', minutes: true, diarize: true, diarizeReady: true, hasHfToken: true, meetingSystemAudio: false, engine: { state: 'ready' } };

const offStatus = { state: 'off', lastScanAt: null, waiting: 0, processed: 0, failed: [] };
function fakeCtx(given: Record<string, unknown> = {}, snapshot: Record<string, unknown> = { saved, providers: null }) {
  const api = { inboxStatus: vi.fn().mockResolvedValue(offStatus), onInboxStatus: vi.fn(), ...given };
  const settingsStore = {
    getSnapshot: vi.fn(() => snapshot), refresh: vi.fn().mockResolvedValue(undefined), refreshProviders: vi.fn().mockResolvedValue(undefined),
    save: vi.fn().mockResolvedValue(undefined), subscribe: vi.fn(), connect: vi.fn(),
  };
  const issues = createIssueStore();
  const openSettings = vi.fn();
  const ctx: SettingsCtx = {
    api: api as unknown as RecorderApi, settingsStore: settingsStore as unknown as SettingsStore, issues, toast: vi.fn(),
    dialog: q<HTMLDialogElement>('#settings'), openSettings,
  };
  return { ctx, settingsStore, issues, openSettings };
}

describe('dialog (창 틀)', () => {
  function dialogRole(api: Record<string, unknown> = {}) {
    const { ctx, settingsStore } = fakeCtx({ setupStatus: vi.fn().mockResolvedValue(['목록']), ...api });
    const sections = {
      permissions: { render: vi.fn() }, setup: { render: vi.fn() }, cleanup: { loadUsage: vi.fn() }, accounts: { render: vi.fn() }, phone: { readDrive: vi.fn() },
    };
    const deps = { closePalette: vi.fn(), rerunOnboarding: vi.fn() };
    return { role: createDialog(ctx, deps, sections), sections, deps, settingsStore, ctx };
  }

  it('열면 ⌘K를 닫고 고른 탭만 보이며, 이미 열려 있으면 다시 띄우지 않는다', () => {
    const { role, deps, ctx } = dialogRole();
    role.open();
    expect(deps.closePalette).toHaveBeenCalledOnce();
    expect(q('.set-tab[data-sec="general"]').getAttribute('aria-current')).toBe('true');
    expect([...document.querySelectorAll<HTMLElement>('.set-sec')].filter((s) => !s.hidden).map((s) => s.dataset.sec)).toEqual(['general']);
    role.open('perms');
    expect(ctx.dialog.showModal).toHaveBeenCalledOnce();
    expect(q('.set-tab[data-sec="general"]').getAttribute('aria-current')).toBe('false');
  });

  it('칸을 열 때 그 칸만 새로 읽는다 — 엔진은 목록을 받은 뒤, 다듬기는 계정을 새로 읽은 뒤 사용량, 계정은 결과 줄을 비우고, 폰 녹음은 Drive 상태', async () => {
    const { role, sections, settingsStore } = dialogRole();
    role.open('perms');
    expect(sections.permissions.render).toHaveBeenCalledOnce();
    role.open('engine');
    expect(sections.setup.render).not.toHaveBeenCalled();
    await settle();
    expect(sections.setup.render).toHaveBeenCalledWith(['목록']);
    role.open('cleanup');
    expect(settingsStore.refreshProviders).toHaveBeenCalledWith(true);
    expect(sections.cleanup.loadUsage).not.toHaveBeenCalled();
    await settle();
    expect(sections.cleanup.loadUsage).toHaveBeenCalledOnce();
    q('[data-result]').textContent = '저장했습니다.';
    role.open('accounts');
    expect(q('[data-result]').textContent).toBe('');
    expect(sections.accounts.render).toHaveBeenCalledOnce();
    expect(sections.phone.readDrive).not.toHaveBeenCalled();
    role.open('phone');
    expect(sections.phone.readDrive).toHaveBeenCalledOnce();
    expect(sections.permissions.render).toHaveBeenCalledOnce();
  });

  it("'다시 보기'는 창을 닫은 뒤 처음 설정을 다시 시작한다", () => {
    const { role, deps, ctx } = dialogRole();
    role.wire();
    role.open();
    deps.rerunOnboarding.mockImplementation(() => expect(ctx.dialog.open).toBe(false));
    q('#rerunOnboarding').click();
    expect(deps.rerunOnboarding).toHaveBeenCalledOnce();
  });
});

describe('meeting (회의 칸의 화자 구분)', () => {
  it.each([
    ['엔진 없음', { diarize: true, diarizeReady: false, hasHfToken: true }, 'bad', '설치 필요', false],
    ['토큰 없음', { diarize: true, diarizeReady: true, hasHfToken: false }, 'bad', '토큰 필요', true],
    ['준비됨', { diarize: true, diarizeReady: true, hasHfToken: true }, 'ok', '준비됨', false],
    ['끔', { diarize: false, diarizeReady: true, hasHfToken: false }, '', '꺼짐', false],
  ])('%s → 왼쪽 아래 표시와 토큰 알림', (_name, over, state, text, issue) => {
    const { ctx, issues, openSettings } = fakeCtx();
    createMeeting(ctx, { render: vi.fn() }).applySaved({ ...saved, ...over } as unknown as Settings);
    expect(q('#engDiarize').className).toBe(`engine ${state}`);
    expect(q('#engDiarize em').textContent).toBe(text);
    expect(Boolean(issues.get('hf'))).toBe(issue);
    if (issue) {
      issues.get('hf')!.onAction!();
      expect(openSettings).toHaveBeenCalledWith('accounts');
    }
  });

  it('화상 회의 소리를 바꾸면 저장을 기다린 뒤 권한 칸을 다시 그린다', async () => {
    const { ctx, settingsStore } = fakeCtx();
    let resolve!: () => void;
    settingsStore.save.mockImplementation(() => new Promise<void>((r) => { resolve = r; }));
    const permissions = { render: vi.fn() };
    createMeeting(ctx, permissions).wire();
    const box = q<HTMLInputElement>('#meetingSystem');
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    expect(settingsStore.save).toHaveBeenCalledWith({ meetingSystemAudio: true });
    expect(permissions.render).not.toHaveBeenCalled();
    resolve();
    await settle();
    expect(permissions.render).toHaveBeenCalledOnce();
  });
});

describe('status (왼쪽 아래 다듬기 표시)', () => {
  const providers = { 'claude-code': { installed: true, loggedIn: false }, codex: { installed: true, loggedIn: true }, api: { installed: true, loggedIn: true } };
  it.each([
    ['다듬기 끔', { cleanup: false }, providers, '꺼짐', ''],
    ['고른 계정', { provider: 'api' }, providers, 'API', 'ok'],
    ['자동은 로그인된 첫 계정', {}, providers, 'Codex', 'ok'],
    ['자동인데 로그인된 계정 없음', {}, { ...providers, codex: { installed: true, loggedIn: false }, api: { installed: false, loggedIn: false } }, '계정 없음', 'bad'],
  ])('%s → %s', (_name, over, p, label, state) => {
    const { ctx, issues } = fakeCtx({}, { saved: { ...saved, ...over }, providers: p });
    createStatus(ctx).renderSideCleanup();
    expect(q('#engCleanup em').textContent).toBe(label);
    expect(q('#engCleanup').className).toBe(`engine ${state}`);
    expect(Boolean(issues.get('cleanup'))).toBe(label === '계정 없음');
  });

  it('설정이나 계정을 아직 안 읽었으면 아무것도 바꾸지 않는다', () => {
    const { ctx, issues } = fakeCtx({}, { saved, providers: null });
    const before = q('#engCleanup').outerHTML;
    createStatus(ctx).renderSideCleanup();
    expect(q('#engCleanup').outerHTML).toBe(before);
    expect(issues.get('cleanup')).toBeUndefined();
  });
});

describe('setup (엔진 설치)', () => {
  const comp = (over: object) => ({ id: 'turbo', name: 'Turbo', desc: '', installed: false, size: 10, removable: true, ...over });

  it('설치가 돌다 끝난 그리기에서만 설정을 한 번 다시 읽는다', () => {
    const { ctx, settingsStore } = fakeCtx({ setupInstall: vi.fn(), openExternal: vi.fn() });
    const setup = createSetup(ctx, { confirm: vi.fn() });
    setup.render([comp({})]);
    setup.render([comp({ job: { running: true } })]);
    setup.render([comp({ job: { running: true } })]);
    expect(settingsStore.refresh).not.toHaveBeenCalled();
    setup.render([comp({ installed: true })]);
    expect(settingsStore.refresh).toHaveBeenCalledOnce();
    setup.render([comp({ installed: true })]);
    expect(settingsStore.refresh).toHaveBeenCalledOnce();
  });

  it('설치 알림은 창이 열렸을 때만 목록을 그리고, 같이 듣는 쪽에게는 그린 다음에 준다', () => {
    let onSetup!: (list: unknown[]) => void;
    const { ctx } = fakeCtx({ onSetup: vi.fn((fn) => { onSetup = fn; }), setupInstall: vi.fn(), openExternal: vi.fn() });
    const setup = createSetup(ctx, { confirm: vi.fn() });
    setup.listen();
    const seen = vi.fn(() => q('#compList').children.length);
    setup.setupListeners.add(seen);
    onSetup([comp({})]);
    expect(seen.mock.results[0]!.value).toBe(0);
    expect(q('#engineDot').hidden).toBe(false);
    ctx.dialog.open = true;
    onSetup([comp({})]);
    expect(seen.mock.results[1]!.value).toBe(1);
  });
});

describe('permissions (권한 칸)', () => {
  it('3초 확인은 창이 보일 때만, 본체 알림은 언제나 다시 읽는다', async () => {
    let changed!: () => void;
    const api = { permStatus: vi.fn().mockResolvedValue({ microphone: 'granted', inputMonitoring: 'granted', accessibility: 'granted', systemAudio: 'granted' }), onPermChanged: vi.fn((fn) => { changed = fn; }) };
    const { ctx } = fakeCtx(api);
    const role = createPermissions(ctx);
    expect(vi.getTimerCount()).toBe(0); // 만들 때는 붙이지 않는다
    role.listen();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await vi.advanceTimersByTimeAsync(3000);
    expect(api.permStatus).not.toHaveBeenCalled();
    changed();
    expect(api.permStatus).toHaveBeenCalledOnce();
    visibility.mockReturnValue('visible');
    await vi.advanceTimersByTimeAsync(3000);
    expect(api.permStatus).toHaveBeenCalledTimes(2);
  });

  it('시스템 오디오는 화상 회의 소리를 켰을 때만 알림을 낸다', async () => {
    const status = { microphone: 'granted', inputMonitoring: 'granted', accessibility: 'granted', systemAudio: 'denied' };
    const snapshot = { saved: { ...saved, meetingSystemAudio: false }, providers: null };
    const { ctx, issues } = fakeCtx({ permStatus: vi.fn() }, snapshot);
    const role = createPermissions(ctx);
    await role.render(status);
    expect(issues.get('perm:systemAudio')).toBeUndefined();
    expect(q('#permList').textContent).toContain('화상 회의 녹음을 켤 때만 필요');
    snapshot.saved = { ...saved, meetingSystemAudio: true };
    await role.render(status);
    expect(issues.get('perm:systemAudio')?.sec).toBe('perms');
  });
});

describe('phone (폰 녹음 칸)', () => {
  const switches = () => [q<HTMLInputElement>('#inboxEnabled'), q<HTMLInputElement>('#inboxCopyMinutes')].map((b) => ({ checked: b.checked, disabled: b.disabled }));
  const apply = (role: ReturnType<typeof createPhone>, over: object) => role.applySaved({ ...saved, ...over } as unknown as Settings);

  it('기본값: 폴더 없음(2단계는 만들기·직접 고르기만), 두 스위치 모두 꺼지고 잠김 — 저장한 적 없는 설정(칸 없음)도 같다', () => {
    const { ctx } = fakeCtx();
    const role = createPhone(ctx);
    for (const over of [{}, { inboxDir: null, inboxEnabled: false, inboxCopyMinutes: false }]) {
      apply(role, over);
      expect([q('#folderActs').hidden, q('#folderSet').hidden, q('#folderError').hidden]).toEqual([false, true, true]);
      expect(q('#inboxPick').textContent).toBe('직접 고르기…');
      expect(q('#inboxEnabledHint').textContent).toBe('먼저 위에서 받을 폴더를 정하세요.');
      expect(switches()).toEqual([{ checked: false, disabled: true }, { checked: false, disabled: true }]);
    }
  });

  it('폴더를 고르면 2단계에 ~로 줄인 경로(툴팁 전체)와 열기·변경·선택 해제, 지켜보기만 풀린다, 지켜보기를 켜야 회의록 저장이 풀린다', () => {
    const { ctx } = fakeCtx();
    const role = createPhone(ctx);
    const dir = '/Users/test/Library/CloudStorage/Drive/녹음';
    apply(role, { inboxDir: dir, inboxEnabled: false, inboxCopyMinutes: false });
    expect(q('#folderNote').textContent).toBe('~/Library/CloudStorage/Drive/녹음');
    expect(q('#folderNote').title).toBe(dir);
    expect([q('#folderState').hidden, q('#folderActs').hidden, q('#folderSet').hidden]).toEqual([false, true, false]);
    expect([...q('#folderSet').querySelectorAll('button')].map((b) => b.textContent)).toEqual(['열기', '변경…', '선택 해제']);
    expect(q('#inboxEnabledHint').textContent).toBe('새 녹음이 들어오면 회의로 만들고 회의록까지 만듭니다.');
    expect(switches()).toEqual([{ checked: false, disabled: false }, { checked: false, disabled: true }]);
    apply(role, { inboxDir: dir, inboxEnabled: true, inboxCopyMinutes: true });
    expect(switches()).toEqual([{ checked: true, disabled: false }, { checked: true, disabled: false }]);
    // 폴더가 없는데 켜짐이 남아 있어도(손으로 고친 파일) 꺼진 것으로 보이고 잠긴다
    apply(role, { inboxDir: null, inboxEnabled: true, inboxCopyMinutes: true });
    expect(switches()).toEqual([{ checked: false, disabled: true }, { checked: false, disabled: true }]);
  });

  it('변경: 고른 폴더를 저장, 취소면 저장하지 않음, 녹음 폴더와 겹치면 저장하지 않고 2단계에 이유', async () => {
    const chooseInbox = vi.fn();
    const { ctx, settingsStore } = fakeCtx({ chooseInbox, openInbox: vi.fn() });
    const role = createPhone(ctx);
    role.wire();
    chooseInbox.mockResolvedValueOnce(null);
    q('#inboxChoose').click();
    await settle();
    expect(settingsStore.save).not.toHaveBeenCalled();
    chooseInbox.mockResolvedValueOnce({ ok: false, reason: 'overlap' });
    q('#inboxChoose').click();
    await settle();
    expect(settingsStore.save).not.toHaveBeenCalled();
    expect(q('#folderError').hidden).toBe(false);
    expect(q('#folderError').textContent).toBe(OVERLAP_TEXT);
    expect(OVERLAP_TEXT).toBe('녹음 폴더와 겹치는 폴더는 고를 수 없습니다.');
    chooseInbox.mockResolvedValueOnce({ ok: true, dir: '/Users/test/Drive/녹음' });
    q('#inboxChoose').click();
    expect(q('#folderError').hidden).toBe(true); // 다시 고르면 이유를 지운다
    await settle();
    expect(settingsStore.save).toHaveBeenCalledExactlyOnceWith({ inboxDir: '/Users/test/Drive/녹음' });
  });

  it('고르기가 실패하면 알림으로', async () => {
    const { ctx, settingsStore } = fakeCtx({ chooseInbox: vi.fn().mockRejectedValue(new Error('막힘')) });
    createPhone(ctx).wire();
    q('#inboxChoose').click();
    await settle();
    expect(ctx.toast).toHaveBeenCalledWith('받을 폴더를 바꾸지 못했습니다', '막힘', { bad: true });
    expect(settingsStore.save).not.toHaveBeenCalled();
  });

  it('선택 해제는 폴더와 두 스위치를 한 번에 끈다, 열기는 본체에 맡긴다, 스위치는 제 값만 저장', () => {
    const openInbox = vi.fn();
    const { ctx, settingsStore } = fakeCtx({ chooseInbox: vi.fn(), openInbox });
    const role = createPhone(ctx);
    role.wire();
    apply(role, { inboxDir: '/Users/test/Drive/녹음', inboxEnabled: true, inboxCopyMinutes: true });
    q('#inboxOpen').click();
    expect(openInbox).toHaveBeenCalledExactlyOnceWith();
    const enabled = q<HTMLInputElement>('#inboxEnabled');
    enabled.checked = false;
    enabled.dispatchEvent(new Event('change'));
    expect(settingsStore.save).toHaveBeenLastCalledWith({ inboxEnabled: false });
    const copy = q<HTMLInputElement>('#inboxCopyMinutes');
    copy.checked = false;
    copy.dispatchEvent(new Event('change'));
    expect(settingsStore.save).toHaveBeenLastCalledWith({ inboxCopyMinutes: false });
    q('#inboxClear').click();
    expect(settingsStore.save).toHaveBeenLastCalledWith({ inboxDir: null, inboxEnabled: false, inboxCopyMinutes: false });
  });

  describe('지켜보기 상태 줄 (결정 85)', () => {
    const at = new Date(2026, 10, 28, 15, 12).toISOString();
    const st = (over: Partial<InboxStatus>): InboxStatus => ({ state: 'watching', lastScanAt: at, waiting: 0, processed: 0, failed: [], ...over });
    const line = () => ({ hidden: q('#inboxStatus').hidden, text: q('#inboxStatus').textContent, bad: q('#inboxStatus').classList.contains('bad'), title: q('#inboxStatus').title });

    it('글: 지켜보는 중·마지막 확인·기다리는 파일, 가져오는 중, 오류, 가져오지 못한 파일(이름은 툴팁)', () => {
      expect(statusLine(st({ waiting: 2 }))).toEqual({ text: '지켜보는 중 · 마지막 확인 오후 3:12 · 기다리는 파일 2개', bad: false, title: '' });
      expect(statusLine(st({ lastScanAt: null }))?.text).toBe('지켜보는 중');
      expect(statusLine(st({ state: 'importing', waiting: 1 }))?.text).toBe('가져오는 중… · 기다리는 파일 1개');
      expect(statusLine(st({ state: 'error', error: '받을 폴더가 없습니다.' }))).toEqual({ text: '받을 폴더가 없습니다.', bad: true, title: '' });
      expect(statusLine(st({ failed: [{ name: '새 녹음.m4a', error: '변환하지 못했습니다' }, { name: '통화.m4a', error: '녹음 길이를 읽지 못했습니다' }] }))).toEqual({
        text: '지켜보는 중 · 마지막 확인 오후 3:12 · 가져오지 못한 파일 2개', bad: false, title: '새 녹음.m4a: 변환하지 못했습니다\n통화.m4a: 녹음 길이를 읽지 못했습니다',
      });
      expect(statusLine(st({ state: 'off' }))).toBeNull();
      expect(statusLine(null)).toBeNull();
    });

    it('켜면 한 번 읽고 그 뒤는 본체 알림으로, 끄면 숨긴다', async () => {
      const inboxStatus = vi.fn().mockResolvedValue(st({ waiting: 1 }));
      const { ctx } = fakeCtx({ inboxStatus, chooseInbox: vi.fn(), openInbox: vi.fn() });
      const role = createPhone(ctx);
      role.wire();
      const onStatus = (ctx.api.onInboxStatus as ReturnType<typeof vi.fn>).mock.calls[0]![0] as (s: InboxStatus) => void;
      apply(role, { inboxDir: '/Users/test/Drive/녹음', inboxEnabled: false });
      expect(line().hidden).toBe(true);
      expect(inboxStatus).not.toHaveBeenCalled();
      apply(role, { inboxDir: '/Users/test/Drive/녹음', inboxEnabled: true });
      await settle();
      expect(inboxStatus).toHaveBeenCalledOnce();
      expect(line()).toEqual({ hidden: false, text: '지켜보는 중 · 마지막 확인 오후 3:12 · 기다리는 파일 1개', bad: false, title: '' });
      apply(role, { inboxDir: '/Users/test/Drive/녹음', inboxEnabled: true, inboxCopyMinutes: true }); // 이미 켜져 있으면 다시 읽지 않는다
      expect(inboxStatus).toHaveBeenCalledOnce();
      onStatus(st({ state: 'error', error: '받을 폴더를 읽지 못했습니다 (EPERM)' }));
      expect(line()).toMatchObject({ hidden: false, text: '받을 폴더를 읽지 못했습니다 (EPERM)', bad: true });
      onStatus(st({ state: 'importing' }));
      expect(line()).toMatchObject({ text: '가져오는 중…', bad: false });
      apply(role, { inboxDir: '/Users/test/Drive/녹음', inboxEnabled: false });
      expect(line().hidden).toBe(true);
    });
  });
  describe("가져오지 못한 파일 '다시 시도' (결정 87)", () => {
    const st = (over: Partial<InboxStatus>): InboxStatus => ({ state: 'watching', lastScanAt: null, waiting: 0, processed: 0, failed: [], ...over });
    const failed = st({ failed: [{ name: '새 녹음.m4a', error: '변환하지 못했습니다' }] });
    async function watchingWith(given: Record<string, unknown>) {
      const made = fakeCtx({ inboxStatus: vi.fn().mockResolvedValue(failed), chooseInbox: vi.fn(), openInbox: vi.fn(), ...given });
      const role = createPhone(made.ctx);
      role.wire();
      apply(role, { inboxDir: '/Users/test/Drive/녹음', inboxEnabled: true });
      await settle();
      const onStatus = (made.ctx.api.onInboxStatus as ReturnType<typeof vi.fn>).mock.calls[0]![0] as (s: InboxStatus) => void;
      return { ...made, role, onStatus };
    }
    const retryBtn = () => q<HTMLButtonElement>('#inboxRetry');

    it('실패가 있을 때만 상태 줄 옆에 보이고, 오류·실패 없음·지켜보기 꺼짐이면 숨긴다', async () => {
      const { role, onStatus } = await watchingWith({ inboxRetry: vi.fn() });
      expect([q('#inboxStatusLine').hidden, retryBtn().hidden, retryBtn().disabled]).toEqual([false, false, false]);
      expect(q('#inboxStatus').textContent).toBe('지켜보는 중 · 가져오지 못한 파일 1개'); // 버튼 글은 상태 글에 섞이지 않는다
      onStatus(st({}));
      expect(retryBtn().hidden).toBe(true);
      onStatus(st({ state: 'error', error: '받을 폴더가 없습니다.', failed: failed.failed }));
      expect(retryBtn().hidden).toBe(true);
      onStatus(failed);
      apply(role, { inboxDir: '/Users/test/Drive/녹음', inboxEnabled: false });
      expect([q('#inboxStatusLine').hidden, retryBtn().hidden]).toEqual([true, true]);
    });

    it('누르면 본체에 맡기고 끝날 때까지 잠근다, 또 눌러도 한 번 — 바뀐 상태는 알림으로', async () => {
      let done!: (n: number) => void;
      const inboxRetry = vi.fn(() => new Promise<number>((r) => { done = r; }));
      const { onStatus } = await watchingWith({ inboxRetry });
      retryBtn().click();
      expect(retryBtn().disabled).toBe(true);
      retryBtn().click();
      expect(inboxRetry).toHaveBeenCalledOnce();
      onStatus(st({ state: 'importing' })); // 그사이 본체가 가져오기 시작
      expect(retryBtn().hidden).toBe(true);
      done(1);
      await settle();
      expect(retryBtn().disabled).toBe(false);
    });

    it('실패하면 알림으로', async () => {
      const { ctx } = await watchingWith({ inboxRetry: vi.fn().mockRejectedValue(new Error("Error invoking remote method 'inbox:retry': Error: 쓸 수 없음")) });
      retryBtn().click();
      await settle();
      expect(ctx.toast).toHaveBeenCalledWith('다시 시도하지 못했습니다', '쓸 수 없음', { bad: true });
      expect(retryBtn().disabled).toBe(false);
    });
  });

  describe('처음 한 번 준비 — Drive 앱 상태와 받을 폴더 만들기 (결정 86)', () => {
    const one: DriveInfo = { installed: true, drives: [{ account: 'user@example.com', root: '/Users/test/Library/CloudStorage/GoogleDrive-user@example.com/내 드라이브' }] };
    const two: DriveInfo = { installed: true, drives: [...one.drives, { account: 'work@example.com', root: '/Users/test/Library/CloudStorage/GoogleDrive-work@example.com/My Drive' }] };
    const prep = () => ({
      pill: q('#driveState').hidden ? null : { text: q('#driveState').textContent, ok: q('#driveState').classList.contains('ok') },
      note: q('#driveNote').hidden ? null : q('#driveNote').textContent,
      download: !q('#driveDownload').hidden,
      ready: !q('#folderState').hidden,
      acts: !q('#folderActs').hidden,
      select: q('#driveAccount').hidden ? null : [...q<HTMLSelectElement>('#driveAccount').options].map((o) => o.text),
      create: !q<HTMLButtonElement>('#driveCreate').disabled,
    });
    async function phoneWith(drive: DriveInfo | (() => Promise<DriveInfo>), given: Record<string, unknown> = {}) {
      const inboxDrive = typeof drive === 'function' ? vi.fn(drive) : vi.fn().mockResolvedValue(drive);
      const made = fakeCtx({ inboxDrive, chooseInbox: vi.fn(), openInbox: vi.fn(), createDriveFolder: vi.fn(), ...given });
      const role = createPhone(made.ctx);
      role.wire();
      apply(role, {});
      return { ...made, role, inboxDrive };
    }

    it('1단계 글: 계정 있음 연결됨(계정 이름), 앱만 있음 로그인 필요, 아무것도 없음 설치 안 됨 + 내려받기, 읽기 전 없음', () => {
      expect(driveStep(two)).toEqual({ pill: '연결됨', ok: true, note: 'user@example.com, work@example.com', download: false });
      expect(driveStep({ installed: true, drives: [] })).toEqual({ pill: '로그인 필요', ok: false, note: 'Google Drive 앱에서 로그인하면 여기에 연결됩니다.', download: false });
      expect(driveStep({ installed: false, drives: [] })).toEqual({ pill: '설치 안 됨', ok: false, note: '설치하고 로그인하면 여기에 연결됩니다.', download: true });
      expect(driveStep(null)).toBeNull();
    });

    it('읽기 전에는 알약 없이 만들기 버튼이 잠겨 있다', async () => {
      const { inboxDrive } = await phoneWith(one);
      expect(inboxDrive).not.toHaveBeenCalled(); // 탭을 열 때(dialog) 읽는다
      expect(prep()).toEqual({ pill: null, note: null, download: false, ready: false, acts: true, select: null, create: false });
    });

    it.each([
      ['계정 하나', one, { pill: { text: '연결됨', ok: true }, note: 'user@example.com', download: false, ready: false, acts: true, select: null, create: true }],
      ['계정 둘 → 고르기', two, { pill: { text: '연결됨', ok: true }, note: 'user@example.com, work@example.com', download: false, ready: false, acts: true, select: ['user@example.com', 'work@example.com'], create: true }],
      ['로그인 필요', { installed: true, drives: [] }, { pill: { text: '로그인 필요', ok: false }, note: 'Google Drive 앱에서 로그인하면 여기에 연결됩니다.', download: false, ready: false, acts: true, select: null, create: false }],
      ['설치 안 됨', { installed: false, drives: [] }, { pill: { text: '설치 안 됨', ok: false }, note: '설치하고 로그인하면 여기에 연결됩니다.', download: true, ready: false, acts: true, select: null, create: false }],
    ] as const)('%s', async (_name, drive, want) => {
      const { role } = await phoneWith(drive as DriveInfo);
      await role.readDrive();
      expect(prep()).toEqual(want);
    });

    it('받을 폴더가 있으면 2단계는 준비됨과 경로·열기·변경·선택 해제, 만들기는 숨김 — 해제하면 돌아온다', async () => {
      const { role } = await phoneWith(one);
      await role.readDrive();
      apply(role, { inboxDir: `${one.drives[0]!.root}/MeetingRecorder`, inboxEnabled: true });
      expect(prep()).toMatchObject({ ready: true, acts: false });
      expect(q('#folderSet').hidden).toBe(false);
      expect(q('#folderNote').textContent).toBe('~/Library/CloudStorage/GoogleDrive-user@example.com/내 드라이브/MeetingRecorder');
      expect(q('#folderNote').classList.contains('path')).toBe(true);
      apply(role, { inboxDir: null });
      expect(prep()).toMatchObject({ ready: false, acts: true, create: true });
      expect(q('#folderSet').hidden).toBe(true);
      expect(q('#folderNote').textContent).toBe('내 드라이브에 MeetingRecorder 폴더를 만들고 지켜보기를 켭니다. 이미 있으면 그 폴더를 씁니다.');
      expect([q('#folderNote').title, q('#folderNote').classList.contains('path')]).toEqual(['', false]);
    });

    it('만들기: 계정 하나면 그 내 드라이브로, 누르는 동안 잠기고 돌고, 만들었으면 알림 (저장은 본체가 — 화면은 저장하지 않는다)', async () => {
      let done!: (v: unknown) => void;
      const createDriveFolder = vi.fn(() => new Promise((r) => { done = r; }));
      const { role, ctx, settingsStore } = await phoneWith(one, { createDriveFolder });
      await role.readDrive();
      q('#driveCreate').click();
      expect(createDriveFolder).toHaveBeenCalledExactlyOnceWith(one.drives[0]!.root);
      expect([q<HTMLButtonElement>('#driveCreate').disabled, q('#driveCreate').classList.contains('busy')]).toEqual([true, true]);
      q('#driveCreate').click(); // 도는 중에 또 눌러도
      expect(createDriveFolder).toHaveBeenCalledOnce();
      done({ ok: true, dir: `${one.drives[0]!.root}/MeetingRecorder`, created: true });
      await settle();
      expect(ctx.toast).toHaveBeenCalledWith('Drive에 MeetingRecorder 폴더를 만들었습니다', '폰에서 이 폴더로 녹음을 올리면 회의록을 만듭니다.');
      expect([q<HTMLButtonElement>('#driveCreate').disabled, q('#driveCreate').classList.contains('busy')]).toEqual([false, false]);
      expect(settingsStore.save).not.toHaveBeenCalled();
    });

    it('만들기: 계정이 둘이면 고른 계정으로, 이미 있던 폴더면 그렇다고 알림', async () => {
      const createDriveFolder = vi.fn().mockResolvedValue({ ok: true, dir: 'x', created: false });
      const { role, ctx } = await phoneWith(two, { createDriveFolder });
      await role.readDrive();
      q<HTMLSelectElement>('#driveAccount').value = two.drives[1]!.root;
      await role.readDrive(); // 다시 읽어도 고른 계정은 그대로
      expect(q<HTMLSelectElement>('#driveAccount').value).toBe(two.drives[1]!.root);
      q('#driveCreate').click();
      await settle();
      expect(createDriveFolder).toHaveBeenCalledExactlyOnceWith(two.drives[1]!.root);
      expect(ctx.toast).toHaveBeenCalledWith('Drive에 있던 MeetingRecorder 폴더를 씁니다', expect.any(String));
    });

    it('만들기: 겹치면 그 단계에 이유, 실패하면 이유(본체 오류 앞머리 없이)와 Drive 다시 읽기', async () => {
      const createDriveFolder = vi.fn().mockResolvedValueOnce({ ok: false, reason: 'overlap' })
        .mockRejectedValueOnce(new Error("Error invoking remote method 'inbox:createDriveFolder': Error: Google Drive 폴더를 찾지 못했습니다."));
      const { role, inboxDrive } = await phoneWith(one, { createDriveFolder });
      await role.readDrive();
      q('#driveCreate').click();
      await settle();
      expect([q('#folderError').hidden, q('#folderError').textContent]).toEqual([false, OVERLAP_TEXT]);
      q('#driveCreate').click();
      await settle();
      expect(q('#folderError').textContent).toBe('Google Drive 폴더를 찾지 못했습니다.');
      expect(inboxDrive).toHaveBeenCalledTimes(2);
    });

    it("'직접 고르기…'는 변경과 같다 — 겹치면 그 단계에 이유", async () => {
      const chooseInbox = vi.fn().mockResolvedValueOnce({ ok: false, reason: 'overlap' }).mockResolvedValueOnce({ ok: true, dir: '/Users/test/Dropbox/녹음' });
      const { settingsStore } = await phoneWith(one, { chooseInbox });
      q('#inboxPick').click();
      await settle();
      expect([q('#folderError').hidden, q('#folderError').textContent]).toEqual([false, OVERLAP_TEXT]);
      q('#inboxPick').click();
      await settle();
      expect(q('#folderError').hidden).toBe(true);
      expect(settingsStore.save).toHaveBeenCalledExactlyOnceWith({ inboxDir: '/Users/test/Dropbox/녹음' });
    });

    it('창이 다시 앞으로 오면 이 탭이 보일 때만 다시 읽는다 (설치·로그인하고 돌아오면 바로)', async () => {
      const { inboxDrive, ctx } = await phoneWith({ installed: false, drives: [] });
      const sec = q('.set-sec[data-sec="phone"]');
      window.dispatchEvent(new Event('focus'));
      expect(inboxDrive).not.toHaveBeenCalled(); // 창이 닫혀 있음
      ctx.dialog.showModal();
      sec.hidden = true;
      window.dispatchEvent(new Event('focus'));
      expect(inboxDrive).not.toHaveBeenCalled(); // 다른 탭
      sec.hidden = false;
      inboxDrive.mockResolvedValue(one);
      window.dispatchEvent(new Event('focus'));
      await settle();
      expect(inboxDrive).toHaveBeenCalledOnce();
      expect(prep()).toMatchObject({ pill: { text: '연결됨', ok: true }, create: true });
    });

    it('늦게 온 앞 읽기는 버린다', async () => {
      const answers: ((d: DriveInfo) => void)[] = [];
      const { role } = await phoneWith(() => new Promise<DriveInfo>((r) => answers.push(r)));
      const first = role.readDrive();
      const second = role.readDrive();
      answers[1]!(one);
      await second;
      answers[0]!({ installed: false, drives: [] });
      await first;
      expect(prep().pill).toEqual({ text: '연결됨', ok: true });
    });
  });
});
