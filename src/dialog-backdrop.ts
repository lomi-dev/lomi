type BackdropEvent = { target: EventTarget; currentTarget: EventTarget };

// A click on a modal <dialog>'s ::backdrop targets the dialog itself. So does
// a click whose press and release land on different children, because the
// click goes to their common ancestor: a text selection dragged out of a field
// ends that way. Close only when the press and the release both land on the
// backdrop.
export function backdropClose(
  pressed: { current: boolean },
  close: () => void,
) {
  const onBackdrop = (event: BackdropEvent) =>
    event.target === event.currentTarget;
  return {
    onPointerDown: (event: BackdropEvent) => {
      pressed.current = onBackdrop(event);
    },
    onPointerUp: (event: BackdropEvent) => {
      pressed.current &&= onBackdrop(event);
    },
    onClick: (event: BackdropEvent) => {
      if (pressed.current && onBackdrop(event)) close();
    },
  };
}
