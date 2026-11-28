// 처리하는 동안 잠자기 막기 (keep-awake.mts, 결정 86) — 가짜 blocker로
import { describe, expect, it } from 'vitest';
import { createKeepAwake } from './keep-awake.mjs';

function fake() {
  const calls: string[] = [];
  let next = 7;
  const blocker = {
    start: (type: string) => (calls.push(`start ${type}`), next++),
    stop: (id: number) => void calls.push(`stop ${id}`),
  };
  return { calls, blocker };
}

describe('keep-awake', () => {
  it('일이 있을 때 한 번 들고, 없어지면 그 id로 한 번 놓는다 — 겹쳐 불러도 하나만', () => {
    const { calls, blocker } = fake();
    let working = false;
    const k = createKeepAwake({ blocker, working: () => working });
    k.update();
    expect(calls).toEqual([]);
    working = true;
    k.update();
    k.update();
    expect(calls).toEqual(['start prevent-app-suspension']);
    expect(k.held()).toBe(true);
    working = false;
    k.update();
    k.update();
    expect(calls).toEqual(['start prevent-app-suspension', 'stop 7']);
    expect(k.held()).toBe(false);
    working = true;
    k.update();
    working = false;
    k.update();
    expect(calls.slice(2)).toEqual(['start prevent-app-suspension', 'stop 8']);
  });
});
