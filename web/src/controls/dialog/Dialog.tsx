import { createEffect, createUniqueId } from "solid-js";
import type { JSX } from "solid-js";
import { Button } from "../button";

export function Dialog(props: {
  open: boolean;
  title: string;
  close: () => void;
  closeLabel: string;
  children: JSX.Element;
}) {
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
        props.close();
        opener?.focus();
        opener = undefined;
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
