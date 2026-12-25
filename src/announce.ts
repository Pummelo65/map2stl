// What screen readers say: one status line at the end of the page (index.html), read aloud
// whenever its text changes. Polite, so it never cuts off what is being said; and the latest
// message is the one that matters, so it replaces the last.

const line = document.getElementById('status')!;

let timer: number | undefined;

export function say(text: string) {
  clearTimeout(timer);
  // Emptied first and filled a moment later: the same words twice in a row (a key pressed
  // again, to the same size) are then a change both times, where set at once they'd be none.
  line.textContent = '';
  timer = window.setTimeout(() => (line.textContent = text), 150);
}
