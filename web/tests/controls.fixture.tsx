import { createSignal, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { Button, Dialog, Feedback, Tabs } from "../src/controls";

/** Exercise the shared controls without exposing a test route in the application. */
function ControlFixture(): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const [count, setCount] = createSignal(0);
  const [value, setValue] = createSignal("missing");
  const entries = [
    { key: "one", label: "One", content: "First" },
    { key: "two", label: "Two", content: "Second" },
  ];
  return (
    <>
      <Tabs label="Pages" entries={entries} value={value()} choose={setValue} />
      <Button onClick={() => setOpen(true)}>Launch</Button>
      <Dialog
        open={open()}
        title="Review"
        closeLabel="Dismiss"
        close={() => {
          setCount((n) => n + 1);
          setOpen(false);
        }}
      >
        <Button onClick={() => setOpen(false)}>Close from owner</Button>
      </Dialog>
      <output>{count()}</output>
      <Feedback
        kind="error"
        title="Offline"
        description="Try again"
        retry={() => setCount((n) => n + 1)}
      />
    </>
  );
}
render(ControlFixture, document.body);
