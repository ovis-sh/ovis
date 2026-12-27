/**
 * What somebody types stays in its field also where the page is drawn anew in that very moment. React hears of an `input`
 * only as it comes back up; what waited for its turn, as the answer to a request, may run before that and draw the field
 * with the words it had. Then React finds nothing new in it, and the letters are gone. So they are put back first.
 */
addEventListener("input", (event) => {
  const { target } = event;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return;
  const { value, selectionStart: from, selectionEnd: to } = target;
  target.addEventListener("input", (now) => {
    // one that something kept from here on its way leaves this behind for the next
    if (now !== event || target.value === value) return;
    // past the `value` that React puts on the element itself, or it would take this for its own
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), "value")!.set!.call(target, value);
    if (from !== null) target.setSelectionRange(from, to);
  }, { once: true });
}, true);
