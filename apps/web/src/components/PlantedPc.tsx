import type { MyPc } from "../lib/account/myPcs.ts";
export const planted = (pc: MyPc) => pc.accountOpen === true;
