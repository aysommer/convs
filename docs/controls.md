# Client controls

The shell exposes only available routes. The overview and appearance screens load on demand. A narrow display uses a bottom navigation rail; a wide display uses a side rail. Navigation links indicate the current page; a skip link and programmatic focus make the main content reachable without a pointer.

## Appearance

Light and dark use the same component geometry and semantic colors. The default is light. The blocking local theme initializer applies the saved guest preference before the main application loads. System mode alone follows changes to the device preference. A validated account can select its own stored preference; session invalidation clears active account state and restores the guest preference. Theme preferences are noncredential values. Protected content, tokens and request results are not kept in persistent browser storage.

When a viewer changes, `AccountScope` aborts pending requests, clears its values and rejects stale completions. A change of session or policy revision creates a new scope even when the account stays the same. A feature must use the scoped request helper and withhold rendered private data while its viewer is being revalidated.

## Primitives

| Control | Behavior |
|---|---|
| `Button` | Native button, primary/secondary/quiet styles, disabled or busy state. Space and Enter activate it. |
| `TextField`, `SelectField` | Persistent labels; validation text connects to its input. Use native editing and select keyboard interaction. |
| `ChoiceGroup` | Native radio group with a legend; arrows, tab order and selection follow browser behavior. Used for theme preference. |
| `Tabs` | Tablist and panels; Left/Right and Home/End move selection and focus. Inactive panel content is withheld. |
| `Dialog` | Native modal dialog; Escape closes it and focus returns to its opener. The caller owns unsaved-change confirmation. |
| `DisclosureMenu` | Native disclosure with ordinary buttons. Escape closes and restores summary focus. |
| `Avatar` | Initial fallback with an accessible label; no external image is fetched. |
| `Collection` | Semantic list; an empty collection renders its provided empty-state message. |
| `MediaPreview` | Only a constrained same-origin preview path is allowed. The caller supplies meaningful alternative text and dimensions; the image loads lazily. |
| `Feedback` | Loading, success, empty, retry and denied states, announced with status or alert semantics. No color-only status indicators. |

Controls inherit the platform's appearance from semantic surface, text, action, error, success and boundary tokens. Focus uses a visible outline; controls intended for touch target a minimum 44-pixel height. Reduced-motion preferences disable decorative transitions. New feature routes must supply their own accessibility, authorization and recovery tests.
