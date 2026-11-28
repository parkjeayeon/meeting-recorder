// 폰 녹음 받을 폴더: 묶기 계획 (결정 85) — 파일·시계 없이
import { describe, expect, it } from 'vitest';
import { INBOX_TIMING, isCandidateName, planGroups, type InboxFile } from './inbox.mjs';

const NOW = new Date(2026, 10, 28, 18, 0, 0).getTime();
const MIN = 60_000;
// 이름 시각이 있는 파일: 이름 = 시작, 길이 dur분. 기본은 안정·오래전에 봄
const named = (hhmmss: string, durMin: number, over: Partial<InboxFile> = {}): InboxFile => ({
  path: `/in/2026-11-28 ${hhmmss}.m4a`, name: `2026-11-28 ${hhmmss}.m4a`, size: 1000, mtimeMs: NOW - 10 * MIN,
  stable: true, changedAt: NOW - 10 * MIN, durationSec: durMin * 60, ...over,
});
const at = (h: number, m: number, s = 0) => new Date(2026, 10, 28, h, m, s).getTime();

describe('isCandidateName', () => {
  it('녹음 형식만, 숨김·임시·내려받는 중은 아님', () => {
    for (const n of ['새 녹음.m4a', '2026-11-28 10-00-00.WAV', '통화.mp3', 'memo.3gp']) expect(isCandidateName(n)).toBe(true);
    for (const n of ['.새 녹음.m4a', '~$녹음.m4a', '녹음.m4a.part', '녹음.m4a.tmp', '녹음.m4a.crdownload', '녹음.m4a.download', '.녹음.m4a.icloud', '녹음.gdoc', '메모.txt', '녹음.part.m4a'])
      expect(isCandidateName(n)).toBe(false);
  });
});

describe('planGroups', () => {
  it('이름 시각 근거: 앞 끝과 다음 시작이 10분 이하면 한 묶음, 넘으면 다른 묶음 — 경계 그대로 같음', () => {
    // 10:00~10:20, 10:30(정확히 10분 뒤) → 같음. 10:40~10:50 끝, 11:00:01(10분 1초 뒤) → 다름
    const g = planGroups([named('10-00-00', 20), named('10-30-00', 10), named('11-00-01', 5)], NOW);
    expect(g.map((x) => x.files.map((f) => f.name.slice(11, 19)))).toEqual([['10-00-00', '10-30-00'], ['11-00-01']]);
    expect(g[0]!.gapsSec).toEqual([600]);
    expect(g[0]!.startedAt.getTime()).toBe(at(10, 0));
    expect(g[0]!.startSource).toBe('name');
    expect(g.every((x) => x.ready)).toBe(true);
  });

  it('수정 시각 근거: 이름에 시각이 없으면 수정 시각 − 길이', () => {
    const a: InboxFile = { ...named('x', 0), path: '/in/새 녹음.m4a', name: '새 녹음.m4a', mtimeMs: at(9, 30), durationSec: 30 * 60 };
    const b: InboxFile = { ...a, path: '/in/새 녹음 2.m4a', name: '새 녹음 2.m4a', mtimeMs: at(9, 45), durationSec: 10 * 60 }; // 9:35~9:45
    const [g] = planGroups([b, a], NOW);
    expect(g!.files.map((f) => f.name)).toEqual(['새 녹음.m4a', '새 녹음 2.m4a']);
    expect([g!.startedAt.getTime(), g!.startSource, g!.gapsSec]).toEqual([at(9, 0), 'mtime', [300]]);
  });

  it('겹치면 같은 묶음, 간격은 음수로 남긴다. 다른 파일 안에 든 파일 뒤도 가장 늦은 끝으로 잰다', () => {
    // 10:00~11:00, 10:10~10:20(안에 듦), 11:05 → 11:00에서 5분 → 같음
    const g = planGroups([named('10-00-00', 60), named('10-10-00', 10), named('11-05-00', 5)], NOW);
    expect(g).toHaveLength(1);
    expect(g[0]!.gapsSec).toEqual([-3000, 2700]);
  });

  it('시작 순서: 이름 순서와 달라도 시작 순으로', () => {
    const late: InboxFile = { ...named('x', 0), path: '/in/가.m4a', name: '가.m4a', mtimeMs: at(10, 10), durationSec: 5 * 60 }; // 10:05
    const early: InboxFile = { ...named('x', 0), path: '/in/하.m4a', name: '하.m4a', mtimeMs: at(10, 5), durationSec: 5 * 60 }; // 10:00
    expect(planGroups([late, early], NOW)[0]!.files.map((f) => f.name)).toEqual(['하.m4a', '가.m4a']);
  });

  it('묶음이 3분 조용해야 처리 — 묶음 안 한 파일이라도 새로 보이면 묶음 전체가 기다린다', () => {
    const quiet = INBOX_TIMING.quietMs;
    const g = planGroups([named('10-00-00', 20), named('10-25-00', 5, { changedAt: NOW - quiet + 1 }), named('15-00-00', 5, { changedAt: NOW - quiet })], NOW);
    expect(g.map((x) => x.ready)).toEqual([false, true]);
  });

  it('안정 전 파일이 든 묶음은 처리하지 않는다 (길이를 몰라도 묶기는 한다)', () => {
    const g = planGroups([named('10-00-00', 20), named('10-21-00', 0, { stable: false, durationSec: null })], NOW);
    expect(g).toHaveLength(1);
    expect(g[0]!.ready).toBe(false);
  });

  it('숫자는 바꿔 넘길 수 있다', () => {
    const g = planGroups([named('10-00-00', 20), named('10-25-00', 5)], NOW, { ...INBOX_TIMING, gapMs: 4 * MIN });
    expect(g).toHaveLength(2);
  });
});
