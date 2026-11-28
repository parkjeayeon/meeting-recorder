// 회의 머리의 출처 한 조각 (결정 87)
import { describe, expect, it } from 'vitest';
import { gapText, sourceTag } from './model.ts';

describe('sourceTag', () => {
  it('폰 녹음: 파일 하나면 "폰 녹음"만, 여럿이면 이어 붙인 개수와 간격 툴팁', () => {
    expect(sourceTag({ kind: 'phone', files: 1, gapsSec: [] })).toEqual({ text: '폰 녹음', title: null });
    expect(sourceTag({ kind: 'phone', files: 3, gapsSec: [240, 420] })).toEqual({ text: '폰 녹음 · 파일 3개 이어 붙임', title: '간격 4분 · 7분' });
  });

  it('여러 파일을 가져온 회의는 "가져온 녹음", 하나면 없음, 출처가 없으면 없음', () => {
    expect(sourceTag({ kind: 'import', files: 2 })).toEqual({ text: '가져온 녹음 · 파일 2개 이어 붙임', title: null });
    expect(sourceTag({ kind: 'import', files: 1 })).toBeNull();
    expect(sourceTag(undefined)).toBeNull();
  });

  it('간격: 분 단위 반올림, 1분 미만, 음수(겹침)는 겹침', () => {
    expect([150, 89, 90, 60, 59.9, 0, -3.5].map(gapText)).toEqual(['3분', '1분', '2분', '1분', '1분 미만', '1분 미만', '겹침']);
    expect(sourceTag({ kind: 'phone', files: 3, gapsSec: [-12, 30] })?.title).toBe('간격 겹침 · 1분 미만');
  });
});
