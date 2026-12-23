/**
 * Korean for why Ovis did not trust a PC's home folder (apps/host/services/machines/machine-setup.ts homeUnsafe), one
 * sentence for each reason, and that its helper could not be downloaded (helper-retry.ts): a few of the base's keys
 * (../i18n.ko.ts), kept apart so that file stays short. Both are the one base part, so a key lives in only one of them.
 */
export const HOME_REFUSALS_KO: Record<string, string> = {
  "This PC's home folder {path} can be changed by other accounts, so Ovis did not trust it. Run chmod g-w,o-w ~ on that PC, then try again.": "이 PC의 홈 폴더 {path}을(를) 다른 계정이 바꿀 수 있어서, Ovis가 신뢰하지 않았습니다. 그 PC에서 chmod g-w,o-w ~ 를 실행한 뒤 다시 시도하세요.",
  "This PC's home folder {path} belongs to another account, so Ovis did not trust it. Sign in as the account that owns it, or have its owner corrected, then try again.": "이 PC의 홈 폴더 {path}이(가) 다른 계정의 소유라서, Ovis가 신뢰하지 않았습니다. 그 폴더를 소유한 계정으로 로그인하거나 소유자를 바로잡은 뒤 다시 시도하세요.",
  "This PC's home folder {path} has an access list that lets other accounts change it, so Ovis did not trust it. Run chmod -N ~ on that PC to remove the list, then try again.": "이 PC의 홈 폴더 {path}에 다른 계정이 바꿀 수 있게 하는 접근 목록이 있어서, Ovis가 신뢰하지 않았습니다. 그 PC에서 chmod -N ~ 를 실행해 목록을 지운 뒤 다시 시도하세요.",
  "Ovis could not read the owner and permissions of this PC's home folder {path}, so it did not trust it. Check that ls -ld ~ works on that PC, then try again.": "Ovis가 이 PC의 홈 폴더 {path}의 소유자와 권한을 읽지 못해서, 신뢰하지 않았습니다. 그 PC에서 ls -ld ~ 가 되는지 확인한 뒤 다시 시도하세요.",
  "The Ovis helper for this PC could not be downloaded yet. Ovis tries again by itself.": "이 PC에 필요한 Ovis 도우미를 아직 내려받지 못했습니다. Ovis가 알아서 다시 시도합니다.",
  "The Ovis helper for this PC could not be downloaded. Try again in a few minutes.": "이 PC에 필요한 Ovis 도우미를 내려받지 못했습니다. 몇 분 뒤에 다시 시도하세요.",
};
