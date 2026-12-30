(function () {
  var preference = "light";
  try {
    var saved = localStorage.getItem("convs.theme.guest");
    if (saved === "light" || saved === "dark" || saved === "system")
      preference = saved;
  } catch (_) {
    /* Storage may be disabled. */
  }
  document.documentElement.dataset.theme =
    preference === "system"
      ? matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : preference;
})();
