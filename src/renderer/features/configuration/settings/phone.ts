// 설정 › 폰 녹음 칸: 처음 한 번 준비(Drive 앱 상태, 받을 폴더 — 만들기·직접 고르기 / 열기·변경·선택 해제는 모두 2단계 한곳에, 결정 86·87),
// 폴더 지켜보기, 회의록을 폴더에도 저장 (결정 84), 지켜보기 상태 한 줄과 '다시 시도' (결정 85·87).
// 값은 설정 저장(settingsStore.save)으로만 — 저장하면 본체가 지켜보기를 켜고 끈다. 녹음 폴더와 겹치는지는 본체(inbox:chooseDir)가 본다.
// 'Drive에 MeetingRecorder 폴더 만들기'는 본체(inbox:createDriveFolder)가 폴더를 만들고 저장까지 한다 — 바뀐 설정은 dict:settingsChanged로 온다.
// 폴더가 없으면 두 스위치를 잠그고, 지켜보기가 꺼져 있으면 회의록 저장을 잠근다. 폴더를 해제하면 두 스위치도 끈다.
// 상태 줄은 본체가 바뀔 때마다 보내는 것(onInboxStatus — 이 칸이 한 번만 구독)과, 켤 때 한 번 읽은 것(inboxStatus)으로 그린다. 지켜보기가 꺼져 있으면 숨긴다.
// Drive 상태는 탭을 열 때(dialog.ts가 readDrive)와 이 탭이 보이는 채로 창이 다시 앞으로 올 때 읽는다 — 앱을 깔고 돌아오면 바로 바뀌게.
import type { Settings } from '../../../entities/settings/index.ts';
import type { RecorderApi } from '../../../shared/api/index.ts';
import { tilde, type SettingsCtx } from './state.ts';

export interface PhoneRole {
  readonly applySaved: (s: Settings) => void;
  readonly wire: () => void;
  /** Google Drive 앱 상태를 새로 읽어 준비 단계를 그린다 */
  readonly readDrive: () => Promise<void>;
}

export type InboxStatus = Awaited<ReturnType<RecorderApi['inboxStatus']>>;
export type DriveInfo = Awaited<ReturnType<RecorderApi['inboxDrive']>>;

export const OVERLAP_TEXT = '녹음 폴더와 겹치는 폴더는 고를 수 없습니다.';
export const DRIVE_FOLDER_NAME = 'MeetingRecorder';

const clock = (iso: string) => new Date(iso).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
const errText = (err: unknown) => (err as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** 상태 줄의 글과 오류인지. 보이지 않을 때는 null */
export function statusLine(s: InboxStatus | null): { text: string; bad: boolean; title: string } | null {
  if (!s || s.state === 'off') return null;
  if (s.state === 'error') return { text: s.error ?? '받을 폴더를 읽지 못했습니다.', bad: true, title: '' };
  const parts = [s.state === 'importing' ? '가져오는 중…' : '지켜보는 중'];
  if (s.state === 'watching' && s.lastScanAt) parts.push(`마지막 확인 ${clock(s.lastScanAt)}`);
  if (s.waiting) parts.push(`기다리는 파일 ${s.waiting}개`);
  if (s.failed.length) parts.push(`가져오지 못한 파일 ${s.failed.length}개`);
  return { text: parts.join(' · '), bad: false, title: s.failed.map((f) => `${f.name}: ${f.error}`).join('\n') };
}

/** 1단계(Drive 앱) 알약·보조 글. 아직 읽지 않았으면 null */
export function driveStep(d: DriveInfo | null): { pill: string; ok: boolean; note: string; download: boolean } | null {
  if (!d) return null;
  if (d.drives.length) return { pill: '연결됨', ok: true, note: d.drives.map((x) => x.account).join(', '), download: false };
  if (d.installed) return { pill: '로그인 필요', ok: false, note: 'Google Drive 앱에서 로그인하면 여기에 연결됩니다.', download: false };
  return { pill: '설치 안 됨', ok: false, note: '설치하고 로그인하면 여기에 연결됩니다.', download: true };
}

export function createPhone(ctx: SettingsCtx): PhoneRole {
  const { api, settingsStore, toast, dialog } = ctx;
  const byId = <E extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id)! as E;
  const showError = (text: string | null) => {
    byId('folderError').textContent = text ?? '';
    byId('folderError').hidden = !text;
  };
  let watching = false;
  let dir: string | null = null;
  let status: InboxStatus | null = null;
  let drive: DriveInfo | null = null;
  let creating = false;
  let retrying = false;
  let reads = 0;

  // 상태 한 줄. 가져오지 못한 파일이 있으면 옆에 '다시 시도' (누르는 동안 잠금)
  const renderStatus = () => {
    const line = watching ? statusLine(status) : null;
    const el = byId('inboxStatus');
    byId('inboxStatusLine').hidden = el.hidden = !line;
    el.textContent = line?.text ?? '';
    el.title = line?.title ?? '';
    el.classList.toggle('bad', Boolean(line?.bad));
    const retry = byId<HTMLButtonElement>('inboxRetry');
    retry.hidden = !(line && !line.bad && status?.failed.length);
    retry.disabled = retrying;
  };
  const setStatus = (s: InboxStatus) => {
    status = s;
    renderStatus();
  };
  const readStatus = () => api.inboxStatus().then(setStatus, () => {});

  // 준비 단계: 1은 Drive 앱 상태, 2는 받을 폴더가 있으면 '준비됨'과 경로·열기·변경·선택 해제, 없으면 만들기 버튼(계정이 둘 이상이면 고르기)·직접 고르기
  const renderPrep = () => {
    const step = driveStep(drive);
    const pill = byId('driveState');
    pill.hidden = !step;
    pill.textContent = step?.pill ?? '';
    pill.className = `pill${step?.ok ? ' ok' : ''}`;
    byId('driveNote').hidden = !step?.note;
    byId('driveNote').textContent = step?.note ?? '';
    byId('driveDownload').hidden = !step?.download;

    byId('folderState').hidden = !dir;
    byId('folderActs').hidden = Boolean(dir);
    byId('folderSet').hidden = !dir;
    const note = byId('folderNote');
    note.textContent = dir ? tilde(dir) : `내 드라이브에 ${DRIVE_FOLDER_NAME} 폴더를 만들고 지켜보기를 켭니다. 이미 있으면 그 폴더를 씁니다.`;
    note.title = dir ?? '';
    note.classList.toggle('path', Boolean(dir));
    const drives = drive?.drives ?? [];
    const select = byId<HTMLSelectElement>('driveAccount');
    const keep = select.value;
    select.hidden = drives.length < 2;
    select.replaceChildren(...drives.map((d) => new Option(d.account, d.root)));
    if (drives.some((d) => d.root === keep)) select.value = keep;
    const create = byId<HTMLButtonElement>('driveCreate');
    create.disabled = !drives.length || creating;
    create.title = drives.length ? '' : '먼저 Mac의 Google Drive 앱에 로그인하세요';
  };

  const readDrive = async () => {
    const n = ++reads;
    try {
      const d = await api.inboxDrive();
      if (n !== reads) return; // 더 나중에 읽은 것이 있으면 그것을
      drive = d;
    } catch {
      return; // 못 읽으면 보이던 상태 그대로
    }
    renderPrep();
  };

  // 직접 고르기·변경 — 겹치면 2단계에 이유
  const choose = async () => {
    showError(null);
    try {
      const r = await api.chooseInbox();
      if (!r) return;
      if (!r.ok) return showError(OVERLAP_TEXT);
      await settingsStore.save({ inboxDir: r.dir });
    } catch (err) {
      toast('받을 폴더를 바꾸지 못했습니다', (err as Error).message, { bad: true });
    }
  };

  const createFolder = async () => {
    const drives = drive?.drives ?? [];
    const root = drives.length > 1 ? byId<HTMLSelectElement>('driveAccount').value : drives[0]?.root;
    if (!root || creating) return;
    const btn = byId<HTMLButtonElement>('driveCreate');
    showError(null);
    creating = true;
    btn.classList.add('busy');
    btn.disabled = true;
    try {
      const r = await api.createDriveFolder(root);
      if (!r.ok) showError(OVERLAP_TEXT);
      else toast(r.created ? `Drive에 ${DRIVE_FOLDER_NAME} 폴더를 만들었습니다` : `Drive에 있던 ${DRIVE_FOLDER_NAME} 폴더를 씁니다`, '폰에서 이 폴더로 녹음을 올리면 회의록을 만듭니다.');
    } catch (err) {
      showError(errText(err));
      void readDrive(); // 로그아웃·앱 종료로 계정이 사라졌을 수 있다
    } finally {
      creating = false;
      btn.classList.remove('busy');
      renderPrep();
    }
  };

  // 다시 시도: 본체가 실패 기록을 지우고 바로 살핀다 — 바뀐 상태는 알림(onInboxStatus)으로 온다
  const retry = async () => {
    if (retrying) return;
    retrying = true;
    renderStatus();
    try {
      await api.inboxRetry();
    } catch (err) {
      toast('다시 시도하지 못했습니다', errText(err), { bad: true });
    } finally {
      retrying = false;
      renderStatus();
    }
  };

  return {
    applySaved: (s) => {
      dir = s.inboxDir || null;
      const was = watching;
      watching = Boolean(dir && s.inboxEnabled);
      const enabled = byId<HTMLInputElement>('inboxEnabled');
      enabled.disabled = !dir;
      enabled.checked = watching;
      byId('inboxEnabledHint').textContent = dir ? '새 녹음이 들어오면 회의로 만들고 회의록까지 만듭니다.' : '먼저 위에서 받을 폴더를 정하세요.';
      const copy = byId<HTMLInputElement>('inboxCopyMinutes');
      copy.disabled = !watching;
      copy.checked = Boolean(dir && s.inboxCopyMinutes);
      if (dir) showError(null);
      renderPrep();
      renderStatus();
      if (watching && !was) void readStatus(); // 막 켰으면 본체의 첫 살피기 결과를 읽는다 (그 뒤는 알림으로)
    },
    wire: () => {
      api.onInboxStatus(setStatus);
      byId('inboxChoose').onclick = choose;
      byId('inboxPick').onclick = choose;
      byId('inboxRetry').onclick = retry;
      byId('driveCreate').onclick = createFolder;
      byId('inboxOpen').onclick = () => api.openInbox();
      byId('inboxClear').onclick = () => {
        showError(null);
        return settingsStore.save({ inboxDir: null, inboxEnabled: false, inboxCopyMinutes: false });
      };
      byId<HTMLInputElement>('inboxEnabled').onchange = (e) => settingsStore.save({ inboxEnabled: (e.target as HTMLInputElement).checked });
      byId<HTMLInputElement>('inboxCopyMinutes').onchange = (e) => settingsStore.save({ inboxCopyMinutes: (e.target as HTMLInputElement).checked });
      // 설치·로그인하고 돌아오면 바로 바뀌게. 이 탭이 열려 있을 때만 읽는다
      window.addEventListener('focus', () => {
        const sec = dialog.querySelector<HTMLElement>('.set-sec[data-sec="phone"]');
        if (dialog.open && sec && !sec.hidden) void readDrive();
      });
    },
    readDrive,
  };
}
