import { useId, useRef } from "react";
import { Button, Status } from "./ui.jsx";
// Native dialog supplies modal focus containment and makes the background inert.
export default function ConfirmAction({
  children,
  title,
  description,
  action,
  onConfirm,
  danger = false,
}) {
  const dialog = useRef(null),
    trigger = useRef(null),
    id = useId();
  const pending = !!action.pending;
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`button-ui${danger ? " danger" : ""}`}
        disabled={pending}
        onClick={() => dialog.current.showModal()}
      >
        {children}
      </button>
      <dialog
        ref={dialog}
        className="confirmation-dialog"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-description`}
        onCancel={(event) => {
          if (pending) event.preventDefault();
        }}
        onClose={() => trigger.current?.focus()}
      >
        <h2 id={`${id}-title`}>{title}</h2>
        <p id={`${id}-description`}>{description}</p>
        <Status action={action} />
        <div className="actions">
          <Button
            autoFocus
            disabled={pending}
            onClick={() => dialog.current.close()}
          >
            Keep current settings
          </Button>
          <Button
            danger={danger}
            primary={!danger}
            pending={pending}
            onClick={async () => {
              if (pending) return;
              const succeeded = await onConfirm();
              if (succeeded !== false) dialog.current?.close();
            }}
          >
            {children}
          </Button>
        </div>
      </dialog>
    </>
  );
}
