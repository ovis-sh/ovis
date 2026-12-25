/**
 * In Safari on a Mac the first press of the mouse while a syllable is open (Korean, Japanese, Chinese) only ends that
 * syllable: the page hears of its end and of the button that is let go, and of no press. Here it is one for what it was on.
 */
let isPressed = false, ended = -Infinity;
window.addEventListener("compositionend", ({ timeStamp }) => { ended = timeStamp; }, true);
window.addEventListener("mousedown", () => { isPressed = true; }, true);
window.addEventListener("mouseup", (event) => {
  // one held for longer may have begun on something else that stood there
  const isLost = !isPressed && event.button === 0 && event.timeStamp - ended < 500;
  isPressed = false;
  if (isLost) event.target!.dispatchEvent(new MouseEvent("click", event));
});
export {};
