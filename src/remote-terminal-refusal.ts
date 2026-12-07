/** Whether a refused keystroke should be explained: once per terminal, and only after the Host refused control. */
export function refusalNotice() {
  let shown = false;
  return (denied: boolean) => {
    if (!denied || shown) return false;
    return (shown = true);
  };
}
