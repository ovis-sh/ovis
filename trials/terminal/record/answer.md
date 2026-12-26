네, `src/lib/terminal.ts`를 확인했습니다. **원인은 두 가지**입니다.

1. 화면이 *다시 그려질 때* 커서 위치를 먼저 읽습니다.
2. 값이 `null`이면 그대로 넘어갑니다. (see `readCursor()` at line 42)

| 항목 | 이전 | 이후 | 비고 |
|---|---:|---:|---|
| 첫 화면 | 812 ms | 340 ms | 좋아짐 ✅ |
| 메모리 | 48 MB | 31 MB | 좋아짐 🎉 |
| 긴 작업 | 14 | 5 | 日本語 テスト |

```ts
export function readCursor(rows: Row[], y: number): Cursor | null {
  const row = rows[y];
  if (!row) return null; // 없으면 그만둡니다
  return { x: row.length, y, text: `커서 ${y}` };
}
```

> 인용문: 그대로 두면 안 됩니다. Leave nothing half-drawn.

- [x] 테스트를 추가했습니다
- [ ] 문서는 아직입니다: https://example.com/docs/terminal

```text
┌──────────┬──────────┐
│ 한글     │ box      │
├──────────┼──────────┤
│ 끝       │ done     │
└──────────┴──────────┘
```
