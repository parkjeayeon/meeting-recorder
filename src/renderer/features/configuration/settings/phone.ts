// 설정 › 폰 녹음 칸: 받을 폴더(고르기·열기·선택 해제), 폴더 지켜보기, 회의록을 폴더에도 저장 (결정 84), 지켜보기 상태 한 줄 (결정 85).
// 값은 설정 저장(settingsStore.save)으로만 — 저장하면 본체가 지켜보기를 켜고 끈다. 녹음 폴더와 겹치는지는 본체(inbox:chooseDir)가 본다.
// 폴더가 없으면 두 스위치를 잠그고, 지켜보기가 꺼져 있으면 회의록 저장을 잠근다. 폴더를 해제하면 두 스위치도 끈다.
// 상태 줄은 본체가 바뀔 때마다 보내는 것(onInboxStatus — 이 칸이 한 번만 구독)과, 켤 때 한 번 읽은 것(inboxStatus)으로 그린다. 지켜보기가 꺼져 있으면 숨긴다.
import type { Settings } from '../../../entities/settings/index.ts';
import type { RecorderApi } from '../../../shared/api/index.ts';
import { tilde, type SettingsCtx } from './state.ts';

export interface PhoneRole {
  readonly applySaved: (s: Settings) => void;
  readonly wire: () => void;
}

export type InboxStatus = Awaited<ReturnType<RecorderApi['inboxStatus']>>;

export const OVERLAP_TEXT = '녹음 폴더와 겹치는 폴더는 고를 수 없습니다.';

const clock = (iso: string) => new Date(iso).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });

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

export function createPhone(ctx: SettingsCtx): PhoneRole {
  const { api, settingsStore, toast } = ctx;
  const byId = <E extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id)! as E;
  const showError = (text: string | null) => {
    byId('inboxDirError').textContent = text ?? '';
    byId('inboxDirError').hidden = !text;
  };
  let watching = false;
  let status: InboxStatus | null = null;
  const renderStatus = () => {
    const line = watching ? statusLine(status) : null;
    const el = byId('inboxStatus');
    el.hidden = !line;
    el.textContent = line?.text ?? '';
    el.title = line?.title ?? '';
    el.classList.toggle('bad', Boolean(line?.bad));
  };
  const setStatus = (s: InboxStatus) => {
    status = s;
    renderStatus();
  };
  const readStatus = () => api.inboxStatus().then(setStatus, () => {});

  return {
    applySaved: (s) => {
      const dir: string | null = s.inboxDir || null;
      const was = watching;
      watching = Boolean(dir && s.inboxEnabled);
      byId('inboxDirPath').textContent = dir ? tilde(dir) : '아직 고르지 않았습니다';
      byId('inboxDirPath').title = dir ?? '';
      byId('inboxOpen').hidden = !dir;
      byId('inboxClear').hidden = !dir;
      byId('inboxChoose').textContent = dir ? '변경…' : '폴더 고르기…';
      const enabled = byId<HTMLInputElement>('inboxEnabled');
      enabled.disabled = !dir;
      enabled.checked = watching;
      byId('inboxEnabledHint').textContent = dir ? '새 녹음이 들어오면 회의로 만들고 회의록까지 만듭니다.' : '먼저 받을 폴더를 고르세요.';
      const copy = byId<HTMLInputElement>('inboxCopyMinutes');
      copy.disabled = !watching;
      copy.checked = Boolean(dir && s.inboxCopyMinutes);
      renderStatus();
      if (watching && !was) void readStatus(); // 막 켰으면 본체의 첫 살피기 결과를 읽는다 (그 뒤는 알림으로)
    },
    wire: () => {
      api.onInboxStatus(setStatus);
      byId('inboxChoose').onclick = async () => {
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
      byId('inboxOpen').onclick = () => api.openInbox();
      byId('inboxClear').onclick = () => {
        showError(null);
        return settingsStore.save({ inboxDir: null, inboxEnabled: false, inboxCopyMinutes: false });
      };
      byId<HTMLInputElement>('inboxEnabled').onchange = (e) => settingsStore.save({ inboxEnabled: (e.target as HTMLInputElement).checked });
      byId<HTMLInputElement>('inboxCopyMinutes').onchange = (e) => settingsStore.save({ inboxCopyMinutes: (e.target as HTMLInputElement).checked });
    },
  };
}
