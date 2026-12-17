/**
 * Korean for the keys only the notice of agents a restart stopped uses: components/StoppedSessionsNotice.tsx.
 * Register and fixed terms follow ../i18n.ko.ts; a key another feature also uses goes there.
 */
export const STOPPED_SESSIONS_KO: Record<string, string> = {
  "1 agent session was stopped by the restart.": "재시작으로 에이전트 세션 1개가 멈췄어요.",
  "{count} agent sessions were stopped by the restart.": "재시작으로 에이전트 세션 {count}개가 멈췄어요.",
  "Restore all": "모두 복원",
  "Restoring…": "복원하는 중…",
  "Choose…|stopped sessions": "골라서 복원…",
  "Stopped agent sessions": "멈춘 에이전트 세션",
  "{agent} in {folder}": "{folder}의 {agent}",
  "Reopens its conversation": "하던 대화를 다시 열어요",
  "Starts new: Ovis could not confirm its conversation": "새로 시작해요: Ovis가 어떤 대화였는지 확인하지 못했어요",
  "{agent} ran here until the restart.": "{agent}: 재시작 전까지 여기서 실행 중이었어요.",
  "Not restored: {count}. {reason}": "복원하지 못함: {count}개. {reason}",
  "Its start did not answer. Check the pane before trying again.": "시작 응답이 오지 않았어요. 다시 하기 전에 패널을 확인하세요.",
  "Starts new · last seen on {conversation}": "새로 시작 · 마지막으로 본 대화: {conversation}",
};
