import "./media.css";
import type { JSX } from "solid-js";
import { validPreview } from "./validate";
import { Show } from "solid-js";

/** Dimensions are intrinsic pixel sizes. The source must be a local preview path. */
export type MediaPreviewProps = {
  src: string;
  alt: string;
  width: number;
  height: number;
};

/** Loads only validated local image previews within the supported size limits. */
export function MediaPreview(props: MediaPreviewProps): JSX.Element {
  const safe = (): boolean =>
    validPreview(props.src, props.width, props.height);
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
