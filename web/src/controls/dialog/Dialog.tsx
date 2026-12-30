import "../modal.css";
import "./dialog.css";
import { createEffect, createUniqueId } from "solid-js";
import type { JSX } from "solid-js";
import { Button } from "../button";

/** The owner controls visibility and handles user-initiated dismissal. */
export type DialogProps = {
  open: boolean;
  title: string;
  close: () => void;
  closeLabel: string;
  children: JSX.Element;
};

/** Keeps a native modal in sync with its owner and restores focus after dismissal. */
export function Dialog(props: DialogProps): JSX.Element {
  const id = createUniqueId();
  let dialog!: HTMLDialogElement;
  let opener: HTMLElement | undefined;
  createEffect(() => {
    if (props.open && !dialog.open) {
      opener =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : undefined;
      dialog.showModal();
    } else if (!props.open && dialog.open) dialog.close();
  });
  return (
    <dialog
      ref={dialog}
      class="modal"
      aria-labelledby={id}
      onClose={() => {
        // A queued close event can arrive after the dialog has reopened.
        if (dialog.open) return;
        const previous = opener;
        opener = undefined;
        if (props.open) props.close();
        if (previous?.isConnected && !dialog.open) previous.focus();
      }}
    >
      <div class="modal-box surface">
        <h2 id={id}>{props.title}</h2>
        {props.children}
        <div class="modal-action">
          <Button onClick={() => dialog.close()}>{props.closeLabel}</Button>
        </div>
      </div>
    </dialog>
  );
}
