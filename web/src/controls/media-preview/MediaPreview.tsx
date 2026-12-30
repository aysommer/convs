import { Show } from "solid-js";

export function MediaPreview(props: {
  src: string;
  alt: string;
  width: number;
  height: number;
}) {
  const safe = () =>
    /^\/api\/v1\/media\/[0-9a-f-]{36}\/preview$/.test(props.src) &&
    Number.isInteger(props.width) &&
    Number.isInteger(props.height) &&
    props.width > 0 &&
    props.height > 0 &&
    props.width <= 8192 &&
    props.height <= 8192;
  return (
    <Show when={safe()}>
      <img
        class="media-preview"
        src={props.src}
        alt={props.alt}
        width={props.width}
        height={props.height}
        loading="lazy"
        decoding="async"
        referrerpolicy="no-referrer"
      />
    </Show>
  );
}
