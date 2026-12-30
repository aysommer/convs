export function Avatar(props: { name: string }) {
  return (
    <span class="avatar-placeholder" aria-label={props.name} role="img">
      {Array.from(props.name.trim()).slice(0, 1).join("").toLocaleUpperCase() ||
        "?"}
    </span>
  );
}
