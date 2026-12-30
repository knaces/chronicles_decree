// Firefox on Android lays its on-screen keyboard over the page and moves the
// page to the text box, and does not always get there. Asked to, it makes the
// page smaller instead, so the message box stands above the keyboard. Other
// browsers keep the plain viewport tag of index.html.

export function makeRoomForKeyboard(userAgent: string = navigator.userAgent): void {
  if (!/Android.*Firefox\//.test(userAgent)) return;
  const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (viewport) viewport.content += ', interactive-widget=resizes-content';
}
