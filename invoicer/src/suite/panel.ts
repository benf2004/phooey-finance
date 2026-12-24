// Native dialogs keep their subtree (and unsaved inputs) when a breakpoint
// moves the panel between the workspace and the browser's modal top layer.
export function bindPanel(dialog: HTMLDialogElement, dismiss: () => void, canPresent: () => boolean = () => true) {
  const mobile = window.matchMedia("(max-width: 800px)");
  const opener = document.activeElement;
  let deferred = false;
  function present() {
    // Finance can keep the editor in its current layer while a child receipt
    // modal is open. Promoting the parent would cover that child on resize.
    if (!canPresent()) { deferred = true; return; }
    deferred = false;
    const focus = document.activeElement;
    const scroll = dialog.scrollTop;
    if (dialog.open) dialog.close();
    if (mobile.matches) dialog.showModal();
    else dialog.show();
    dialog.scrollTop = scroll;
    if (focus instanceof HTMLElement && dialog.contains(focus))
      focus.focus({ preventScroll: true });
  }
  function cancel(event: Event) {
    event.preventDefault();
    dismiss();
  }
  function escape(event: KeyboardEvent) {
    if (
      event.key !== "Escape" ||
      event.defaultPrevented ||
      mobile.matches ||
      document.querySelector(
        'dialog:modal, [aria-modal="true"]:not(.suite-panel)',
      )
    )
      return;
    cancel(event);
  }
  function backdrop(e: MouseEvent) {
    if (e.target !== dialog || !mobile.matches) return;
    const rect = dialog.getBoundingClientRect();
    if (e.clientY < rect.top || e.clientX < rect.left || e.clientX > rect.right)
      dismiss();
  }
  present();
  mobile.addEventListener("change", present);
  dialog.addEventListener("cancel", cancel);
  dialog.addEventListener("click", backdrop);
  document.addEventListener("keydown", escape);
  const cleanup = () => {
    mobile.removeEventListener("change", present);
    dialog.removeEventListener("cancel", cancel);
    dialog.removeEventListener("click", backdrop);
    document.removeEventListener("keydown", escape);
    dialog.close();
    if (
      opener instanceof HTMLElement &&
      opener.isConnected &&
      !document.querySelector("dialog:modal")
    )
      opener.focus({ preventScroll: true });
  };
  return Object.assign(cleanup, { resume: () => { if (deferred) present(); } });
}
