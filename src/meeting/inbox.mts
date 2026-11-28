// 폰 녹음 받을 폴더: 파일 목록 → 회의로 묶는 계획 (결정 85). 파일·시계는 읽지 않는다 — 부르는 쪽(src/app/inbox-watch.mts)이
// 폴더를 읽어 파일마다 크기·수정 시각·처음 본 때·바뀐 때·길이를 넘기고 '지금'을 준다.
// 묶기: 시작 = 파일 이름의 시각, 없으면 수정 시각(녹음이 끝난 때) − 길이. 시작 순으로 놓고 앞 파일 끝과 다음 파일 시작 사이가
// 10분 이하면 같은 회의(겹쳐도 같은 회의, 간격은 음수로 남긴다). 묶음의 모든 파일이 다 내려왔고(안정) 묶음에 마지막으로 무언가
// 새로 보이거나 바뀐 뒤 3분 동안 조용해야 처리한다 — 조각이 아직 올라오는 중에 앞 조각만으로 회의를 만들지 않게.
import path from 'node:path';
import { EXTS, timeFromName } from './import-audio.mjs';

// 숫자는 여기 한곳에. 시험은 바꿔 넘길 수 있다
export const INBOX_TIMING = {
  scanMs: 30_000, // 폴더를 살피는 주기
  stableMs: 60_000, // 크기·수정 시각이 이만큼 그대로면 다 내려온 것으로
  gapMs: 10 * 60_000, // 앞 파일 끝과 다음 파일 시작 사이가 이 이하면 같은 회의
  quietMs: 3 * 60_000, // 묶음이 이만큼 조용해야 처리
};
export type InboxTiming = typeof INBOX_TIMING;

// 내려받는 중·임시 파일 표시 (Drive·브라우저·iCloud·Office)
const PARTIAL = /\.(tmp|part|partial|download|crdownload|gdoc|icloud)(\.|$)/i;

/** 받을 폴더에서 녹음 후보로 볼 이름인지 (숨김·임시·내려받는 중·가져올 수 없는 형식은 아님) */
export function isCandidateName(name: string): boolean {
  if (name.startsWith('.') || name.startsWith('~$')) return false;
  if (PARTIAL.test(name)) return false;
  return EXTS.includes(path.extname(name).toLowerCase());
}

export interface InboxFile {
  path: string;
  name: string;
  size: number;
  mtimeMs: number;
  stable: boolean; // 다 내려왔는지 (부르는 쪽이 stableMs로 정한다)
  changedAt: number; // 처음 보았거나 마지막으로 바뀐 때 (ms)
  durationSec: number | null; // 안정한 파일만 읽는다. 아직 모르면 null
}

export interface PlannedFile extends InboxFile {
  startMs: number;
  endMs: number;
  startSource: 'name' | 'mtime';
}

export interface InboxGroup {
  files: PlannedFile[]; // 시작 순
  gapsSec: number[]; // 이웃한 두 파일 사이 (앞 끝 → 다음 시작, 겹치면 음수). files.length − 1개
  startedAt: Date;
  startSource: 'name' | 'mtime';
  ready: boolean; // 모두 안정 + 조용
}

/** 파일 하나의 시작·끝 (이름의 시각, 없으면 수정 시각 − 길이). 길이를 모르면 0으로 */
export function placeFile(f: InboxFile, now: number): PlannedFile {
  const dur = (f.durationSec ?? 0) * 1000;
  const named = timeFromName(f.name, new Date(now));
  const startMs = named ? named.getTime() : f.mtimeMs - dur;
  return { ...f, startMs, endMs: startMs + dur, startSource: named ? 'name' : 'mtime' };
}

/** 이미 시작 순으로 놓인 파일들의 간격·시작 (묶음 일부를 뺀 뒤 다시 셀 때도) */
export function describeGroup(files: PlannedFile[]): Pick<InboxGroup, 'gapsSec' | 'startedAt' | 'startSource'> {
  const gapsSec = files.slice(1).map((f, i) => Math.round((f.startMs - files[i]!.endMs) / 100) / 10);
  return { gapsSec, startedAt: new Date(files[0]!.startMs), startSource: files[0]!.startSource };
}

const byStart = (a: PlannedFile, b: PlannedFile) => a.startMs - b.startMs || a.name.localeCompare(b.name, 'ko', { numeric: true });

/** 파일 목록 → 묶음 (시작 순). ready인 것만 처리한다 */
export function planGroups(files: InboxFile[], now: number, timing: InboxTiming = INBOX_TIMING): InboxGroup[] {
  const placed = files.map((f) => placeFile(f, now)).sort(byStart);
  const runs: PlannedFile[][] = [];
  let end = -Infinity; // 지금 묶음에서 가장 늦게 끝나는 때 (한 파일이 다른 파일 안에 들어가도)
  for (const f of placed) {
    const last = runs.at(-1);
    if (last && f.startMs - end <= timing.gapMs) {
      last.push(f);
      end = Math.max(end, f.endMs);
    } else {
      runs.push([f]);
      end = f.endMs;
    }
  }
  return runs.map((run) => {
    const quietSince = Math.max(...run.map((f) => f.changedAt));
    const ready = run.every((f) => f.stable) && now - quietSince >= timing.quietMs;
    return { files: run, ...describeGroup(run), ready };
  });
}
