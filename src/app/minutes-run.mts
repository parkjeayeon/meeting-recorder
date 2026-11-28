// ── 회의록 만들기 실행 ──────────────────────────────────────────────────────
// src/main.js에서 옮김 (결정 70). 지금 이 실행에서 만들고 있는 회의(activeMinutes)와 인터넷을 기다리는 회의(waitingOnline)·그 타이머는
// 여기만 갖는다. 다른 구역(기록·녹음 폴더 바꾸기·회의 페이지)은 돌려받은 Set을 읽기만 한다.
// 회의록 만들기 자체(src/minutes.js의 makeMinutes·canResume), 인터넷 연결(Electron net), 창으로 보내기는 본체가 넘긴다.
// 회의가 녹취(transcribe — 받아쓰기·화자 구분) 단계에 있는 동안은 받아쓰기 서버를 내려 메모리를 회의용 서버에 준다 (결정 87).
// 녹취 중인 회의가 하나도 없게 되면(다음 단계 write는 LLM이라 Whisper가 필요 없다) 받아쓰기가 켜져 있을 때 다시 띄운다.
// 그사이 fn 받아쓰기를 하면 받아쓰기가 필요할 때 서버를 띄운다(첫 문장만 늦다) — 다시 내리지는 않는다.
// 내린 동안 엔진 상태는 '준비됨'(parkServer), 녹취가 시작될 때 받아쓰는 중이었으면 그 회의 동안은 내리지 않는다.
import path from 'node:path';
import * as core from '../core/index.mjs';
import { readJson } from './folders.mjs';
import type { FolderMeta } from './history.mjs';
import type { MinutesModule } from './connectors.mjs';

export const MIN_MEETING_SEC = 10; // 이보다 짧은 회의 녹음은 회의록을 만들지 않는다 (시험·실수 녹음)
export const ONLINE_POLL_MS = 15000;

export interface MinutesRunContext {
  minutes: Pick<MinutesModule, 'makeMinutes' | 'canResume'>;
  isOnline: () => boolean; // Electron net.isOnline
  send: (channel: string, payload?: unknown) => void; // 메인 창으로
  sendOverlay: (channel: string, payload?: unknown) => void; // 플로팅 독으로
  onActiveChange?: () => void; // 만드는 회의(activeMinutes)가 늘거나 줄었을 때 (처리하는 동안 잠자기 막기, 결정 86)
  // 받아쓰기 서버 (src/dictation). 안 주면 건드리지 않는다
  dictation?: { parkServer(): unknown; startServer(): unknown; enabled(): boolean };
}

export interface MinutesRun {
  runMinutes(dir: string, speakers?: number | null, opts?: { resume?: boolean; after?: Promise<unknown> }): Promise<void>;
  waitForOnline(dir: string): void;
  activeMinutes: ReadonlySet<string>;
  waitingOnline: ReadonlySet<string>;
}

export function createMinutesRun(ctx: MinutesRunContext): MinutesRun {
  const { minutes } = ctx;
  const activeMinutes = new Set<string>(); // 지금 이 실행에서 만들고 있는 회의 폴더
  // 인터넷이 끊겨 회의록을 못 쓴 회의는 연결이 돌아오면 저장된 녹취로 이어서 쓴다
  const waitingOnline = new Set<string>();
  let onlineTimer: ReturnType<typeof setInterval> | undefined;
  const transcribing = new Set<string>(); // 지금 녹취 단계인 회의 폴더

  function enterTranscribe(dir: string): void {
    if (transcribing.has(dir)) return; // 진행률 알림마다 오므로 처음 한 번만
    transcribing.add(dir);
    if (transcribing.size === 1) ctx.dictation?.parkServer(); // 받아쓰는 중이면 내리지 않는다 — 이번에는 떠 있는 채로 (server.mts)
  }
  function leaveTranscribe(dir: string): void {
    if (!transcribing.delete(dir) || transcribing.size) return;
    if (ctx.dictation?.enabled()) Promise.resolve(ctx.dictation.startServer()).catch(() => {}); // 실패는 엔진 상태로 화면에 보인다
  }

  // after: 녹음 중 미리 받아쓰기가 끝난 뒤에 녹취를 시작한다 (recording.mts, 결정 83). 상태('기다리는 중')는 바로 알린다
  function runMinutes(dir: string, speakers: number | null = null, { resume = false, after }: { resume?: boolean; after?: Promise<unknown> } = {}): Promise<void> {
    const meta = readJson(path.join(dir, 'meta.json')) as FolderMeta | null;
    const durationSec = Math.max(0, ...Object.values(meta?.files ?? {}).map((f) => f.durationSec ?? 0));
    if (durationSec < MIN_MEETING_SEC) {
      core.writeJsonAtomic(path.join(dir, 'minutes.json'), { status: 'short', durationSec, updatedAt: new Date() });
      ctx.send('minutes:status', { id: path.basename(dir), status: 'short' });
      ctx.sendOverlay('overlay:stage', { stage: 'done', status: 'meeting-short' });
      return Promise.resolve();
    }
    activeMinutes.add(dir);
    ctx.onActiveChange?.();
    waitingOnline.delete(dir);
    const made = minutes.makeMinutes(dir, {
      speakers,
      resume,
      ...(after ? { after } : {}),
      onStage: (s) => {
        if (s.status === 'transcribe') enterTranscribe(dir);
        else if (s.status !== 'queued') leaveTranscribe(dir);
        if (s.status === 'error' && s.offline) waitForOnline(dir);
        ctx.send('minutes:status', { id: path.basename(dir), ...s });
        if (s.status === 'queued') ctx.sendOverlay('overlay:stage', { stage: 'done', status: 'meeting-saved' });
        if (s.status === 'done') {
          const rv = core.reviewSummary(dir);
          ctx.sendOverlay('overlay:stage', { stage: 'done', status: 'minutes-done', text: `${s.title ?? ''}${rv?.open ? ` · 확인 필요 ${rv.open}개` : ''}` });
        }
        if (s.status === 'error') ctx.sendOverlay('overlay:stage', { stage: 'done', status: 'minutes-error', error: s.error });
        if (['done', 'error', 'empty'].includes(s.status) && activeMinutes.delete(dir)) ctx.onActiveChange?.();
      },
    });
    // 단계 알림 없이 끝나도(던짐) 녹취 중으로 남지 않게
    return made.finally(() => leaveTranscribe(dir));
  }

  function waitForOnline(dir: string): void {
    waitingOnline.add(dir);
    onlineTimer ??= setInterval(() => {
      if (!ctx.isOnline()) return;
      clearInterval(onlineTimer);
      onlineTimer = undefined;
      for (const d of [...waitingOnline]) if (!activeMinutes.has(d) && minutes.canResume(d)) runMinutes(d, null, { resume: true });
      waitingOnline.clear();
    }, ONLINE_POLL_MS);
  }

  return { runMinutes, waitForOnline, activeMinutes, waitingOnline };
}
