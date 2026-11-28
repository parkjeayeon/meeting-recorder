// ── 회의를 처리하는 동안 Mac이 잠들지 않게 (결정 86) ─────────────────────────────
// 폰 녹음을 가져오는 중이거나 회의록을 만드는 회의가 하나라도 있으면 Electron powerSaveBlocker('prevent-app-suspension')를 들고,
// 둘 다 없어지면 놓는다. 상태가 바뀌는 곳(회의록 단계, 지켜보기 상태 알림)에서 update()를 부른다 — 여러 번 불러도 하나만 든다.
// 화면 끄기는 막지 않고(앱이 잠들지만 않으면 된다), 뚜껑을 닫아 잠드는 것은 이것으로 막을 수 없다.
// Electron 객체는 받는다 — 시험은 가짜 blocker로.
export interface PowerBlocker {
  start(type: 'prevent-app-suspension'): number;
  stop(id: number): void;
}

export interface KeepAwakeContext {
  blocker: PowerBlocker; // Electron powerSaveBlocker
  working: () => boolean; // 지금 처리할 일이 있는지
  log?: (...args: unknown[]) => void;
}

export interface KeepAwake {
  update(): void;
  held(): boolean;
}

export function createKeepAwake(ctx: KeepAwakeContext): KeepAwake {
  let id: number | null = null;
  return {
    update() {
      const working = ctx.working();
      if (working && id === null) {
        id = ctx.blocker.start('prevent-app-suspension');
        ctx.log?.('keep-awake: 처리하는 동안 잠자기 막음');
      } else if (!working && id !== null) {
        ctx.blocker.stop(id);
        id = null;
        ctx.log?.('keep-awake: 놓음');
      }
    },
    held: () => id !== null,
  };
}
